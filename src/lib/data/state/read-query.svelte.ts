import { useConvexClient } from 'convex-svelte';
import {
	getFunctionName,
	type FunctionArgs,
	type FunctionReference,
	type FunctionReturnType
} from 'convex/server';
import { untrack } from 'svelte';
import type { SnapshotClient } from '$lib/data/query-once';
import {
	hasCachedQueryError,
	holdRetryFeedback,
	logReadError,
	waitForQueryEviction
} from '../convex-read-retry';
import { releaseStartupRouteReads } from '../startup/route-reads';

/** The connection proxy binds methods on every read; its base client is the stable witness. */
function transportOf(client: SnapshotClient): unknown {
	try {
		return 'client' in client ? client.client : client;
	} catch {
		return undefined;
	}
}

/** A region bounds first settlement; its live recovery and accepted display outlive retries. */
export function useReadQuery<Q extends FunctionReference<'query'>>(
	query: Q,
	args: FunctionArgs<Q> | (() => FunctionArgs<Q> | 'skip'),
	generation: () => unknown = () => undefined
) {
	return createReadQuery(useConvexClient(), query, args, generation);
}

/** Also usable by explicit lifecycle owners outside component initialization. */
export function createReadQuery<Q extends FunctionReference<'query'>>(
	client: SnapshotClient,
	query: Q,
	args: FunctionArgs<Q> | (() => FunctionArgs<Q> | 'skip'),
	generation: () => unknown = () => undefined
) {
	let revision = $state(0);
	let data = $state.raw<FunctionReturnType<Q>>();
	let error = $state.raw<Error>();
	let pending = $state(false);
	let retrying = $state(false);
	let rejected = $state(false);
	let currentAccepted = $state(false);
	let acceptedKey = $state<string>();
	let attemptVersion = $state.raw<{
		revision: number;
		generation: unknown;
		transport: unknown;
	}>();
	let retryStartedAt: number | undefined;
	const input = $derived.by(() => {
		const current = typeof args === 'function' ? (args as () => FunctionArgs<Q> | 'skip')() : args;
		return { current, key: current === 'skip' ? undefined : JSON.stringify(current) };
	});
	$effect(() => {
		const version = { revision, generation: generation(), transport: transportOf(client) };
		const { current, key } = input;
		// Read the proxy here so replacing its transport also replaces this subscription.
		const subscribe = client.onUpdate;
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
		const release = (subscription: (() => void) | undefined) => {
			try {
				subscription?.();
			} catch (cause) {
				logReadError('Query subscription cleanup failed.', cause);
			}
		};
		untrack(() => {
			const previousKey = acceptedKey;
			const previousVersion = attemptVersion;
			const isRetry =
				key !== undefined &&
				key === previousKey &&
				previousVersion !== undefined &&
				previousVersion.generation === version.generation &&
				previousVersion.transport === version.transport &&
				version.revision > previousVersion.revision;
			attemptVersion = version;
			if (key !== previousKey) {
				data = undefined;
				rejected = false;
			}
			acceptedKey = key;
			currentAccepted = false;
			error = undefined;
			pending = key !== undefined;
			retrying = isRetry;
			const startedAt = isRetry ? retryStartedAt : undefined;
			retryStartedAt = undefined;
			if (current === 'skip') return;
			const owns = () =>
				active &&
				attemptVersion === version &&
				revision === version.revision &&
				generation() === version.generation &&
				transportOf(client) === version.transport &&
				input.key === key;
			let delivered = false;
			const accept = (value: FunctionReturnType<Q>) => {
				if (!owns() || value === undefined) return;
				delivered = true;
				clearTimer();
				clearHold();
				data = value;
				currentAccepted = true;
				error = undefined;
				pending = false;
				retrying = false;
				rejected = false;
			};
			const commitFailure = (nextError: Error) => {
				if (!owns()) return;
				error = nextError;
				pending = false;
				retrying = false;
			};
			const fail = (cause: unknown, markRejected = true) => {
				if (!owns()) return;
				currentAccepted = false;
				if (markRejected) {
					delivered = true;
					data = undefined;
					rejected = true;
				}
				clearTimer();
				clearHold();
				const nextError =
					cause instanceof Error ? cause : new Error('The request failed. Please try again.');
				logReadError(
					`${markRejected ? 'Query failed' : 'Query acquisition failed'} (${getFunctionName(query)}).`,
					cause
				);
				const cancel = holdRetryFeedback(startedAt, () => commitFailure(nextError));
				if (owns()) cancelHold = cancel;
				else cancel();
			};
			const startSubscription = () => {
				if (!owns()) return;
				try {
					const subscription = subscribe.call(client, query, current, accept, fail);
					if (!owns()) {
						release(subscription);
						return;
					}
					releaseSubscription = subscription;
					if (!delivered) {
						const cached = subscription.getCurrentValue?.();
						if (cached !== undefined) accept(cached);
					}
				} catch (cause) {
					fail(cause);
				}
			};
			// Eviction and startup cleanup are inside this one first-settlement budget.
			// A subscription admitted after local failure is useful recovery, not a new attempt.
			if (!owns()) return;
			timer = setTimeout(() => {
				fail(new Error('The request timed out. Please try again.'), false);
			}, 15_000);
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
			if (isRetry && hasCachedQueryError(client, query, argsObject)) {
				evictionAbort = new AbortController();
				try {
					void waitForQueryEviction(client, query, argsObject, evictionAbort.signal).then(
						startSubscription,
						(cause) => {
							fail(cause, false);
							startSubscription();
						}
					);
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
		/** Settled preflight data; retained display from an earlier attempt is not eligible. */
		get currentData() {
			return input.key !== undefined &&
				input.key === acceptedKey &&
				attemptVersion?.revision === revision &&
				attemptVersion.generation === generation() &&
				attemptVersion.transport === transportOf(client) &&
				currentAccepted &&
				!pending &&
				!error &&
				!rejected
				? data
				: undefined;
		},
		get data() {
			return input.key !== undefined && input.key === acceptedKey ? data : undefined;
		},
		get error() {
			return input.key === acceptedKey ? error : undefined;
		},
		get rejected() {
			return input.key === acceptedKey && rejected;
		},
		/** Same-input withdrawal stays latched until positive delivery under the current owner. */
		get currentRejected() {
			return (
				input.key !== undefined &&
				input.key === acceptedKey &&
				attemptVersion?.revision === revision &&
				attemptVersion.generation === generation() &&
				attemptVersion.transport === transportOf(client) &&
				rejected
			);
		},
		get isLoading() {
			return input.key !== undefined && (input.key !== acceptedKey || pending);
		},
		get retrying() {
			return input.key !== undefined && input.key === acceptedKey && retrying;
		},
		get isStale() {
			return input.key === acceptedKey && pending && data !== undefined;
		},
		retry: () => {
			if (retrying) return;
			retryStartedAt = Date.now();
			revision++;
		}
	};
}
