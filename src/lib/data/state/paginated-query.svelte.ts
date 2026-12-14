import { browser } from '$app/environment';
import { useConvexClient } from 'convex-svelte';
import type { ConvexClient } from 'convex/browser';
import {
	getFunctionName,
	type FunctionArgs,
	type FunctionReference,
	type FunctionReturnType,
	type PaginationResult
} from 'convex/server';
import { untrack } from 'svelte';
import { ReadAttempt } from '../attempt';
import { releaseStartupRouteReads } from '../startup/route-reads';
import {
	DEFAULT_READ_TIMEOUT_MS,
	hasCachedQueryError,
	holdRetryFeedback,
	logReadError,
	transportOf,
	waitForPaginatedEviction
} from './eviction';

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

export type PaginatedQueryClient = Pick<
	ConvexClient,
	'onPaginatedUpdate_experimental' | 'disabled' | 'closed'
>;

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

export type PaginatedQueryOptions = {
	initialNumItems: number;
	generation?: () => unknown;
	timeoutMs?: number;
};

/**
 * SSR-safe paginated Convex query built on `ReadAttempt`:
 * - `!browser` creates zero effects, timers, or subscriptions.
 * - Startup/eviction and `InvalidCursor` cursor resets share one 15 s acquisition deadline.
 * - `loadMore` opens a fresh 15 s `ReadAttempt`.
 * - Delivered rejections immediately clear `results` and latch `rejected`; timeouts retain `results`.
 */
export function createPaginatedQuery<Query extends FunctionReference<'query'>>(
	client: PaginatedQueryClient,
	query: Query,
	args:
		| WithoutPaginationOpts<FunctionArgs<Query>>
		| 'skip'
		| (() => WithoutPaginationOpts<FunctionArgs<Query>> | 'skip'),
	options: PaginatedQueryOptions
) {
	const generation = options.generation ?? (() => undefined);
	const timeoutMs = options.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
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
		deadline: Date.now() + timeoutMs,
		startedAt,
		outcome: 'pending'
	});

	const readCurrent = () => (typeof args === 'function' ? args() : args);
	// Derive the serialized primitive key so unrelated reactive reads inside `args()`
	// (e.g. `viewer()` updates) never tear down and re-subscribe identical paginated queries.
	const inputKey = $derived.by(() => {
		const current = readCurrent();
		return current === 'skip' ? undefined : JSON.stringify(current);
	});

	if (browser) {
		$effect(() => {
			const version = {
				revision,
				generation: generation(),
				transport: transportOf(client),
				cursorReset
			};
			const key = inputKey;
			// Track transport replacement on the proxy.
			const subscribe = client.onPaginatedUpdate_experimental;
			const disabled = client.disabled;
			const closed = client.closed;
			let active = true;
			let attempt: ReadAttempt | undefined;
			let releaseSubscription: (() => void) | undefined;
			let cancelHold: (() => void) | undefined;

			const clearAttempt = (kind: 'replaced' | 'retired' = 'replaced') => {
				const currentAttempt = attempt;
				attempt = undefined;
				currentAttempt?.abort(new Error('The request was replaced.'), kind);
			};
			const completeAttempt = () => {
				attempt?.complete();
				attempt = undefined;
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
				const current = key === undefined ? ('skip' as const) : readCurrent();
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
					isReset && acquisition
						? acquisition
						: newAcquisition(isRetry ? retryStartedAt : undefined);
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
					inputKey === key;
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
						completeAttempt();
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
					completeAttempt();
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

				const armDeadline = (): ReadAttempt | undefined => {
					clearAttempt('replaced');
					if (!owns() || budget.outcome !== 'pending') return undefined;
					const remaining = budget.deadline - Date.now();
					if (remaining <= 0) {
						fail(timeoutError(), false);
						return undefined;
					}
					const timedBudget = budget;
					const next = new ReadAttempt(remaining);
					attempt = next;
					next.signal.addEventListener(
						'abort',
						() => {
							if (
								next.abortOutcome?.kind === 'timeout' &&
								budget === timedBudget &&
								budget.outcome === 'pending'
							)
								fail(timeoutError(), false);
						},
						{ once: true }
					);
					return next;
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
					completeAttempt();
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
								completeAttempt();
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
				const activeAttempt = armDeadline();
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
					try {
						void waitForPaginatedEviction(
							client,
							query,
							argsObject,
							options.initialNumItems,
							activeAttempt?.signal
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
				const subscription = releaseSubscription;
				releaseSubscription = undefined;
				clearAttempt('retired');
				clearHold();
				release(subscription);
			};
		});
	}

	return {
		/** Authoritative search delivery belongs to the current input/retry/transport attempt. */
		get current() {
			return (
				inputKey !== undefined &&
				inputKey === acceptedKey &&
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
			return inputKey !== undefined && inputKey === acceptedKey && !rejected ? results : [];
		},
		get status(): PaginatedReadStatus {
			return inputKey !== undefined && inputKey === acceptedKey ? status : 'LoadingFirstPage';
		},
		get isLoading() {
			if (!browser) return false;
			return inputKey !== undefined && (inputKey !== acceptedKey || pending);
		},
		get error() {
			return inputKey === acceptedKey ? error : undefined;
		},
		get retrying() {
			return inputKey !== undefined && inputKey === acceptedKey && retrying;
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

export type PaginatedQuery<Query extends FunctionReference<'query'>> = ReturnType<
	typeof createPaginatedQuery<Query>
>;

/** SSR-safe paginated query bound to the current Convex client context. */
export function usePaginatedQuery<Query extends FunctionReference<'query'>>(
	query: Query,
	args:
		| WithoutPaginationOpts<FunctionArgs<Query>>
		| 'skip'
		| (() => WithoutPaginationOpts<FunctionArgs<Query>> | 'skip'),
	options: { initialNumItems: number },
	generation: () => unknown = () => undefined
): PaginatedQuery<Query> {
	const client = browser ? useConvexClient() : ({} as PaginatedQueryClient);
	return createPaginatedQuery(client, query, args, { ...options, generation });
}
