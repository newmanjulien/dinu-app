import { useConvexClient } from 'convex-svelte';
import {
	getFunctionName,
	type FunctionArgs,
	type FunctionReference,
	type FunctionReturnType,
	type PaginationResult
} from 'convex/server';
import { untrack } from 'svelte';
import {
	hasCachedQueryError,
	holdRetryFeedback,
	logReadError,
	waitForPaginatedEviction
} from '../convex-read-retry';
import { releaseStartupRouteReads } from '../startup/route-reads';

type WithoutPaginationOpts<Args> = Omit<Args, 'paginationOpts'>;
type PageItem<Query extends FunctionReference<'query'>> =
	FunctionReturnType<Query> extends PaginationResult<infer Item> ? Item : never;
export type PaginatedReadStatus = 'LoadingFirstPage' | 'CanLoadMore' | 'LoadingMore' | 'Exhausted';

type Acquisition = {
	deadline: number;
	startedAt: number | undefined;
	outcome: 'pending' | 'accepted' | 'failed';
};
type PaginatedSnapshot = {
	results: unknown[];
	status: PaginatedReadStatus;
	loadMore(numItems: number): boolean;
};
type PaginatedSubscription = {
	unsubscribe(): void;
	getCurrentValue?: () => PaginatedSnapshot | undefined;
};

/** The connection proxy binds methods on every read; compare its underlying client. */
function transportOf(client: object): unknown {
	try {
		return 'client' in client ? client.client : client;
	} catch {
		return undefined;
	}
}

function isInvalidCursorError(error: Error): boolean {
	if (error.message.includes('InvalidCursor')) return true;
	const data = (error as { data?: unknown }).data;
	return (
		typeof data === 'object' &&
		data !== null &&
		'isConvexSystemError' in data &&
		'paginationError' in data &&
		(data as { isConvexSystemError?: unknown; paginationError?: unknown }).isConvexSystemError ===
			true &&
		(data as { paginationError?: unknown }).paginationError === 'InvalidCursor'
	);
}

/** Each acquisition is bounded; retained rows and useful live recovery have separate ownership. */
export function useReadPaginatedQuery<Query extends FunctionReference<'query'>>(
	query: Query,
	args:
		| WithoutPaginationOpts<FunctionArgs<Query>>
		| 'skip'
		| (() => WithoutPaginationOpts<FunctionArgs<Query>> | 'skip'),
	options: { initialNumItems: number },
	generation: () => unknown = () => undefined
) {
	const client = useConvexClient();
	let revision = $state(0);
	let cursorReset = $state(0);
	let results = $state.raw<PageItem<Query>[]>([]);
	let status = $state<PaginatedReadStatus>('LoadingFirstPage');
	let error = $state.raw<Error>();
	let pending = $state(false);
	let retrying = $state(false);
	let rejected = $state(false);
	let currentAccepted = $state(false);
	let loadMoreFn: (numItems: number) => boolean = () => false;
	let acceptedKey = $state<string>();
	let attemptVersion = $state.raw<{
		revision: number;
		generation: unknown;
		transport: unknown;
		cursorReset: number;
	}>();
	let retryStartedAt: number | undefined;
	// Cursor replacement keeps this exact acquisition, including an exhausted outcome.
	let acquisition: Acquisition | undefined;
	const newAcquisition = (startedAt?: number): Acquisition => ({
		deadline: Date.now() + 15_000,
		startedAt,
		outcome: 'pending'
	});

	const input = $derived.by(() => {
		const current = typeof args === 'function' ? args() : args;
		return { current, key: current === 'skip' ? undefined : JSON.stringify(current) };
	});

	$effect(() => {
		const version = {
			revision,
			generation: generation(),
			transport: transportOf(client),
			cursorReset
		};
		const { current, key } = input;
		// Track transport replacement on the proxy.
		const subscribe = client.onPaginatedUpdate_experimental;
		const disabled = client.disabled;
		const closed = client.closed;
		let active = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let releaseSubscription: (() => void) | undefined;
		let cancelHold: (() => void) | undefined;
		let evictionAbort: AbortController | undefined;

		const clearTimer = () => {
			clearTimeout(timer);
			timer = undefined;
		};
		const clearHold = () => {
			const cancel = cancelHold;
			cancelHold = undefined;
			cancel?.();
		};
		const release = (cleanup: (() => void) | undefined) => {
			try {
				cleanup?.();
			} catch (cause) {
				logReadError('Paginated query subscription cleanup failed.', cause);
			}
		};

		untrack(() => {
			const previousKey = acceptedKey;
			const previousVersion = attemptVersion;
			const sameOwner =
				key !== undefined &&
				key === previousKey &&
				previousVersion !== undefined &&
				previousVersion.generation === version.generation &&
				previousVersion.transport === version.transport;
			const isRetry = sameOwner && version.revision > previousVersion.revision;
			const isReset =
				sameOwner &&
				version.revision === previousVersion.revision &&
				version.cursorReset > previousVersion.cursorReset;
			attemptVersion = version;
			acceptedKey = key;
			let budget =
				isReset && acquisition ? acquisition : newAcquisition(isRetry ? retryStartedAt : undefined);
			acquisition = budget;
			retryStartedAt = undefined;

			if (key !== previousKey) rejected = false;
			if (!isReset) error = undefined;
			currentAccepted = false;
			loadMoreFn = () => false;
			if (!isRetry && !isReset) results = [];
			status = 'LoadingFirstPage';
			pending = key !== undefined && budget.outcome === 'pending';
			if (!isReset) retrying = isRetry;
			if (current === 'skip') {
				acquisition = undefined;
				retrying = false;
				return;
			}
			const owns = () =>
				active &&
				attemptVersion === version &&
				revision === version.revision &&
				cursorReset === version.cursorReset &&
				generation() === version.generation &&
				transportOf(client) === version.transport &&
				input.key === key;
			let baseAccepted = false;
			let updateSerial = 0;
			const timeoutError = () => new Error('The request timed out. Please try again.');

			const fail = (cause: unknown, markRejected = true) => {
				if (!owns()) return;
				currentAccepted = false;
				baseAccepted = false;
				loadMoreFn = () => false;
				const nextError =
					cause instanceof Error ? cause : new Error('The request failed. Please try again.');
				if (markRejected && isInvalidCursorError(nextError)) {
					status = 'LoadingFirstPage';
					if (budget.outcome === 'accepted') {
						budget = newAcquisition();
						acquisition = budget;
						pending = true;
					}
					if (budget.outcome === 'failed') return;
					if (Date.now() >= budget.deadline) {
						fail(timeoutError(), false);
						return;
					}
					clearTimer();
					clearHold();
					// Revokes old callbacks/load-more immediately, before reactive cleanup.
					cursorReset++;
					return;
				}
				if (markRejected) {
					results = [];
					rejected = true;
				}
				budget.outcome = 'failed';
				clearTimer();
				clearHold();
				logReadError(
					`${markRejected ? 'Paginated query failed' : 'Paginated query acquisition failed'} (${getFunctionName(query)}).`,
					cause
				);
				const failedBudget = budget;
				const cancel = holdRetryFeedback(budget.startedAt, () => {
					if (!owns() || budget !== failedBudget) return;
					error = nextError;
					pending = false;
					retrying = false;
				});
				if (owns() && budget === failedBudget) cancelHold = cancel;
				else cancel();
			};
			const armDeadline = () => {
				clearTimer();
				if (!owns() || budget.outcome !== 'pending') return;
				const remaining = budget.deadline - Date.now();
				if (remaining <= 0) {
					fail(timeoutError(), false);
					return;
				}
				const timedBudget = budget;
				timer = setTimeout(() => {
					if (budget === timedBudget && budget.outcome === 'pending') fail(timeoutError(), false);
				}, remaining);
			};
			const applyUpdate = (update: PaginatedSnapshot) => {
				if (!owns()) return;
				updateSerial++;
				status = update.status;
				loadMoreFn = () => false;
				if (update.status === 'LoadingFirstPage') {
					baseAccepted = false;
					currentAccepted = false;
					return;
				}
				if (update.status === 'LoadingMore') {
					currentAccepted = baseAccepted && !rejected && budget.outcome !== 'failed';
					if (currentAccepted) results = update.results as PageItem<Query>[];
					return;
				}
				clearTimer();
				clearHold();
				budget.outcome = 'accepted';
				baseAccepted = true;
				currentAccepted = true;
				results = update.results as PageItem<Query>[];
				rejected = false;
				error = undefined;
				pending = false;
				retrying = false;
				const loadMore = (numItems: number) => {
					if (
						!owns() ||
						loadMoreFn !== loadMore ||
						!currentAccepted ||
						rejected ||
						error ||
						retrying ||
						status !== 'CanLoadMore' ||
						budget.outcome !== 'accepted'
					)
						return false;
					const previousBudget = budget;
					const serial = updateSerial;
					budget = newAcquisition();
					acquisition = budget;
					pending = true;
					status = 'LoadingMore';
					// SDK load-more can deliver synchronously, so install ownership before dispatch.
					armDeadline();
					try {
						const started = update.loadMore(numItems);
						if (!started && owns() && serial === updateSerial && budget.outcome === 'pending') {
							clearTimer();
							budget = previousBudget;
							acquisition = budget;
							pending = false;
							status = 'CanLoadMore';
						}
						return started;
					} catch (cause) {
						fail(cause);
						return false;
					}
				};
				loadMoreFn = loadMore;
			};

			const startSubscription = () => {
				if (!owns()) return;
				let subscription: PaginatedSubscription | undefined;
				let lastEvent: 'update' | 'error' | undefined;
				const readSnapshot = () => {
					if (!owns() || !subscription) return;
					try {
						const snapshot = subscription.getCurrentValue?.();
						if (snapshot) applyUpdate(snapshot);
					} catch (cause) {
						fail(cause);
					}
				};
				try {
					const acquired = subscribe.call(
						client,
						query,
						current as FunctionArgs<Query>,
						{ initialNumItems: options.initialNumItems },
						() => {
							lastEvent = 'update';
							readSnapshot();
						},
						(cause) => {
							lastEvent = 'error';
							fail(cause);
						}
					);
					if (!owns()) {
						release(() => acquired.unsubscribe());
						return;
					}
					subscription = acquired;
					releaseSubscription = () => acquired.unsubscribe();
					if (lastEvent !== 'error') readSnapshot();
				} catch (cause) {
					fail(cause);
				}
			};

			// Startup/eviction and cursor replacements share the original deadline.
			armDeadline();
			if (disabled || closed) return;
			const argsObject = current as Record<string, unknown>;
			if (isRetry) {
				try {
					releaseStartupRouteReads();
				} catch (cause) {
					fail(cause, false);
					startSubscription();
					return;
				}
			}
			const page0Args = {
				...argsObject,
				paginationOpts: {
					cursor: null,
					numItems: options.initialNumItems,
					id: -1
				}
			};
			if ((isRetry || isReset) && hasCachedQueryError(client, query, page0Args)) {
				evictionAbort = new AbortController();
				try {
					void waitForPaginatedEviction(
						client,
						query,
						argsObject,
						options.initialNumItems,
						evictionAbort.signal
					).then(startSubscription, (cause) => {
						fail(cause, false);
						startSubscription();
					});
				} catch (cause) {
					fail(cause, false);
					startSubscription();
				}
			} else {
				startSubscription();
			}
		});

		return () => {
			active = false;
			const abort = evictionAbort;
			evictionAbort = undefined;
			const subscription = releaseSubscription;
			releaseSubscription = undefined;
			clearTimer();
			clearHold();
			abort?.abort();
			release(subscription);
		};
	});

	return {
		/** Authoritative search delivery belongs to the current input/retry/transport attempt. */
		get current() {
			return (
				input.key !== undefined &&
				input.key === acceptedKey &&
				attemptVersion?.revision === revision &&
				attemptVersion.cursorReset === cursorReset &&
				attemptVersion.generation === generation() &&
				attemptVersion.transport === transportOf(client) &&
				currentAccepted &&
				!rejected &&
				status !== 'LoadingFirstPage' &&
				!error &&
				!retrying
			);
		},
		get results() {
			return input.key !== undefined && input.key === acceptedKey && !rejected ? results : [];
		},
		get status(): PaginatedReadStatus {
			return input.key !== undefined && input.key === acceptedKey ? status : 'LoadingFirstPage';
		},
		get isLoading() {
			return input.key !== undefined && (input.key !== acceptedKey || pending);
		},
		get error() {
			return input.key === acceptedKey ? error : undefined;
		},
		get retrying() {
			return input.key !== undefined && input.key === acceptedKey && retrying;
		},
		loadMore(numItems: number) {
			return loadMoreFn(numItems);
		},
		retry() {
			if (retrying) return;
			retryStartedAt = Date.now();
			revision++;
		}
	};
}
