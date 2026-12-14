import { browser } from '$app/environment';
import { useConvexClient } from 'convex-svelte';
import {
	getFunctionName,
	type FunctionArgs,
	type FunctionReference,
	type FunctionReturnType
} from 'convex/server';
import { untrack } from 'svelte';
import { ReadAttempt } from '../attempt';
import type { SnapshotClient } from '../query-once';
import { releaseStartupRouteReads } from '../startup/route-reads';
import {
	DEFAULT_READ_TIMEOUT_MS,
	hasCachedQueryError,
	holdRetryFeedback,
	logReadError,
	transportOf,
	waitForQueryEviction
} from './eviction';

export type LiveQueryOptions<Q extends FunctionReference<'query'>> = {
	/** Optional initial SSR/startup seed retired on live delivery, error, retry, or generation change. */
	seed?: () => FunctionReturnType<Q> | undefined;
	/** Logical scope/transport generation; changes retire seeds and restart the subscription. */
	generation?: () => unknown;
	/** Initial and retry acquisition deadline (default 15 s). */
	timeoutMs?: number;
	/** Withdraw data and invoke immediate rejection callback on acquisition timeout too (e.g. D01). */
	withdrawOnTimeout?: boolean;
	/** Always check cached error eviction on start/retry, even on first start after external unsubscribe. */
	evictOnStart?: boolean;
	/** Optional external fence evaluated before admitting values or errors. */
	isCurrent?: () => boolean;
	/** Optional custom subscription wrapper (e.g. authority-fenced client). */
	subscribe?: SnapshotClient['onUpdate'];
	/** Called synchronously on each live delivered value (after reactive state updates). */
	onValue?: (value: FunctionReturnType<Q>) => void;
	/**
	 * Called synchronously BEFORE the 350 ms presentation retry hold on failure so access/side effects
	 * can withdraw immediately (D01). `rejected` is true for delivered errors (or timeout when `withdrawOnTimeout`).
	 */
	onFailure?: (error: Error, rejected: boolean) => void;
	/** Called after any retry feedback hold commits the visible error state. */
	onErrorCommitted?: (error: Error, rejected: boolean) => void;
};

type AttemptVersion = {
	revision: number;
	generation: unknown;
	transport: unknown;
};

function normalizeError(cause: unknown, fallback = 'The request failed. Please try again.'): Error {
	return cause instanceof Error ? cause : new Error(fallback);
}

/**
 * Unified SSR-safe reactive/imperative Convex live query primitive preserving F01–F14 and D01:
 * - `!browser` creates zero effects, timers, or subscriptions and serves optional seed safely.
 * - Built directly on `ReadAttempt` / `ReadAttempt.abortOutcome` (15 s acquisition deadline).
 * - Delivered rejections withdraw data immediately and latch `rejected` until positive delivery.
 * - Retries release startup route reads, wait for Convex QueryRemoved eviction, and hold fast failures for 350 ms.
 */
export class LiveQuery<Q extends FunctionReference<'query'>> {
	private revision = $state(0);
	private liveData = $state.raw<FunctionReturnType<Q>>();
	private liveError = $state.raw<Error>();
	private pending = $state(false);
	private retryingState = $state(false);
	private rejectedState = $state(false);
	private currentAccepted = $state(false);
	private acceptedKey = $state<string>();
	private activeKey = $state<string>();
	private attemptVersion = $state.raw<AttemptVersion>();
	private seedRetired = $state(false);
	private retryStartedAt: number | undefined;

	private currentArgs: FunctionArgs<Q> | 'skip' = 'skip';
	private attempt: ReadAttempt | undefined;
	private subscription: ReturnType<SnapshotClient['onUpdate']> | undefined;
	private cancelHold: (() => void) | undefined;
	private activeToken = 0;
	private disposed = false;
	private initialGeneration: unknown;

	constructor(
		private readonly client: SnapshotClient,
		private readonly query: Q,
		private readonly options: LiveQueryOptions<Q> = {}
	) {
		this.initialGeneration = options.generation ? untrack(() => options.generation!()) : undefined;
	}

	private currentGeneration(): unknown {
		return this.options.generation ? this.options.generation() : undefined;
	}

	private clearHold() {
		const cancel = this.cancelHold;
		this.cancelHold = undefined;
		cancel?.();
	}

	private releaseSubscription() {
		const sub = this.subscription;
		this.subscription = undefined;
		if (!sub) return;
		try {
			sub();
		} catch (cause) {
			logReadError('Query subscription cleanup failed.', cause);
		}
	}

	private teardown(kind: 'replaced' | 'retired' = 'replaced') {
		this.activeToken++;
		const attempt = this.attempt;
		this.attempt = undefined;
		this.clearHold();
		this.releaseSubscription();
		attempt?.abort(new Error('The request was replaced.'), kind);
	}

	/** Synchronize subscription state for reactive or imperative owners. Subscribes synchronously in browser. */
	sync(
		args: FunctionArgs<Q> | 'skip',
		options?: {
			forceRetry?: boolean;
			generation?: unknown;
			transport?: unknown;
			subscribe?: SnapshotClient['onUpdate'];
		}
	) {
		if (this.disposed) return;
		const key = args === 'skip' ? undefined : JSON.stringify(args);
		this.currentArgs = args;
		this.activeKey = key;
		if (!browser) return;

		const generation =
			options && 'generation' in options ? options.generation : this.currentGeneration();
		const transport =
			options && 'transport' in options ? options.transport : transportOf(this.client);

		if (generation !== this.initialGeneration) this.seedRetired = true;

		const previousKey = this.acceptedKey;
		const previousVersion = this.attemptVersion;
		const nextRevision = options?.forceRetry ? this.revision + 1 : this.revision;
		if (options?.forceRetry) this.revision = nextRevision;

		const version: AttemptVersion = { revision: nextRevision, generation, transport };
		const isRetry =
			Boolean(options?.forceRetry) ||
			(key !== undefined &&
				key === previousKey &&
				previousVersion !== undefined &&
				previousVersion.generation === version.generation &&
				previousVersion.transport === version.transport &&
				version.revision > previousVersion.revision);

		this.teardown('replaced');
		this.attemptVersion = version;
		if (key !== previousKey) {
			this.liveData = undefined;
			this.rejectedState = false;
			if (previousKey !== undefined) this.seedRetired = true;
		}
		if (isRetry) this.seedRetired = true;
		this.acceptedKey = key;
		this.currentAccepted = false;
		this.liveError = undefined;
		this.pending = key !== undefined;
		this.retryingState = isRetry;
		const startedAt = isRetry ? this.retryStartedAt : undefined;
		this.retryStartedAt = undefined;
		if (args === 'skip' || key === undefined) return;

		const token = this.activeToken;
		const timeoutMs = this.options.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
		const attempt = (this.attempt = new ReadAttempt(timeoutMs));
		const subscribeFn = options?.subscribe ?? this.options.subscribe ?? this.client.onUpdate;
		let delivered = false;
		let resultSerial = 0;

		const owns = () =>
			!this.disposed &&
			this.activeToken === token &&
			this.attempt === attempt &&
			this.attemptVersion === version &&
			this.revision === version.revision &&
			this.currentGeneration() === version.generation &&
			transportOf(this.client) === version.transport &&
			this.activeKey === key &&
			(this.options.isCurrent ? this.options.isCurrent() : true);

		const accept = (value: FunctionReturnType<Q>) => {
			if (!owns() || value === undefined) return;
			resultSerial++;
			delivered = true;
			attempt.complete();
			this.clearHold();
			this.seedRetired = true;
			this.liveData = value;
			this.currentAccepted = true;
			this.liveError = undefined;
			this.pending = false;
			this.retryingState = false;
			this.rejectedState = false;
			this.options.onValue?.(value);
		};

		const commitFailure = (nextError: Error, markRejected: boolean, serial: number) => {
			if (!owns() || resultSerial !== serial) return;
			this.liveError = nextError;
			this.pending = false;
			this.retryingState = false;
			this.options.onErrorCommitted?.(nextError, markRejected);
		};

		const fail = (cause: unknown, markRejected = true) => {
			if (!owns()) return;
			const serial = ++resultSerial;
			this.currentAccepted = false;
			this.seedRetired = true;
			const withdraw = markRejected || Boolean(this.options.withdrawOnTimeout);
			if (withdraw) {
				delivered = true;
				this.liveData = undefined;
				this.rejectedState = true;
			}
			attempt.complete();
			this.clearHold();
			const nextError = normalizeError(cause);
			logReadError(
				`${markRejected ? 'Query failed' : 'Query acquisition failed'} (${getFunctionName(this.query)}).`,
				cause
			);
			this.options.onFailure?.(nextError, markRejected);
			if (!owns() || resultSerial !== serial) return;
			const cancel = holdRetryFeedback(startedAt, () =>
				commitFailure(nextError, markRejected, serial)
			);
			if (owns() && resultSerial === serial) this.cancelHold = cancel;
			else cancel();
		};

		attempt.signal.addEventListener(
			'abort',
			() => {
				if (attempt.abortOutcome?.kind !== 'timeout') return;
				fail(new Error('The request timed out. Please try again.'), false);
			},
			{ once: true }
		);

		const startSubscription = () => {
			if (!owns()) return;
			try {
				const subscription = subscribeFn.call(this.client, this.query, args, accept, (cause) =>
					fail(cause, true)
				);
				if (!owns()) {
					try {
						subscription();
					} catch (cause) {
						logReadError('Query subscription cleanup failed.', cause);
					}
					return;
				}
				this.subscription = subscription;
				if (!delivered) {
					const cached = subscription.getCurrentValue?.();
					if (cached !== undefined) accept(cached);
				}
			} catch (cause) {
				fail(cause, true);
			}
		};

		const argsObject = args as Record<string, unknown>;
		if (isRetry) {
			try {
				releaseStartupRouteReads();
			} catch (cause) {
				fail(cause, false);
				startSubscription();
				return;
			}
		}
		if (
			(isRetry || this.options.evictOnStart) &&
			hasCachedQueryError(this.client, this.query, argsObject)
		) {
			try {
				void waitForQueryEviction(this.client, this.query, argsObject, attempt.signal).then(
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
	}

	/** Imperative convenience: start or restart subscription for concrete args. */
	start(args: FunctionArgs<Q>, isRetry = false) {
		if (isRetry) this.retryStartedAt = Date.now();
		this.sync(args, { forceRetry: isRetry });
	}

	/** Read the SDK's current cached value synchronously without restarting the subscription. */
	getCurrentValue(): FunctionReturnType<Q> | undefined {
		if (this.disposed || !this.subscription) return undefined;
		try {
			return this.subscription.getCurrentValue?.();
		} catch {
			return undefined;
		}
	}

	stop() {
		this.currentArgs = 'skip';
		this.activeKey = undefined;
		this.acceptedKey = undefined;
		this.teardown('retired');
		this.currentAccepted = false;
		this.pending = false;
		this.retryingState = false;
	}

	/** Explicit retry: releases startup route reads, awaits eviction if cached error, and holds fast failures 350 ms. */
	retry = () => {
		if (this.disposed || this.retryingState) return;
		this.seedRetired = true;
		this.retryStartedAt = Date.now();
		if (this.reactive) {
			this.revision++;
		} else if (this.currentArgs !== 'skip') {
			this.sync(this.currentArgs, { forceRetry: true });
		}
	};

	/** Retires any SSR/startup seed without stopping the live subscription. */
	retireSeed() {
		this.seedRetired = true;
	}

	dispose() {
		if (this.disposed) return;
		this.disposed = true;
		this.teardown('retired');
		this.currentAccepted = false;
		this.pending = false;
		this.retryingState = false;
	}

	private reactive = false;

	/** Bind this LiveQuery to reactive Svelte tracking inside the current component/effect scope. */
	bindReactive(args: FunctionArgs<Q> | (() => FunctionArgs<Q> | 'skip')): this {
		this.reactive = true;
		const readCurrent = () =>
			typeof args === 'function' ? (args as () => FunctionArgs<Q> | 'skip')() : args;
		// Derive the serialized primitive key so unrelated reactive reads inside `args()`
		// (e.g. `viewer()` updates) never tear down and re-subscribe identical query keys.
		const derivedKey = $derived.by(() => {
			const current = readCurrent();
			return current === 'skip' ? undefined : JSON.stringify(current);
		});
		this.keyGetter = () => derivedKey;
		if (!browser) return this;
		$effect(() => {
			const rev = this.revision;
			const generation = this.currentGeneration();
			const transport = transportOf(this.client);
			const activeKey = derivedKey;
			// Read onUpdate from client proxy so replacing ConvexConnection's transport retriggers this effect.
			const subscribe = this.options.subscribe ?? this.client.onUpdate;
			untrack(() => {
				void rev;
				const current = activeKey === undefined ? ('skip' as const) : readCurrent();
				this.sync(current, { generation, transport, subscribe });
			});
			return () => {
				untrack(() => this.teardown('replaced'));
			};
		});
		return this;
	}

	private keyGetter?: () => string | undefined;

	private expectedKey(): string | undefined {
		return this.keyGetter ? this.keyGetter() : this.activeKey;
	}

	private seedValue(): FunctionReturnType<Q> | undefined {
		if (
			this.seedRetired ||
			!this.options.seed ||
			this.rejectedState ||
			this.liveError ||
			this.currentGeneration() !== this.initialGeneration
		)
			return undefined;
		return this.options.seed();
	}

	/** Settled live data under the current attempt/generation/transport; never returns SSR seed or stale retries. */
	get currentData(): FunctionReturnType<Q> | undefined {
		const key = this.expectedKey();
		return key !== undefined &&
			key === this.acceptedKey &&
			this.attemptVersion?.revision === this.revision &&
			this.attemptVersion.generation === this.currentGeneration() &&
			this.attemptVersion.transport === transportOf(this.client) &&
			this.currentAccepted &&
			!this.pending &&
			!this.liveError &&
			!this.rejectedState
			? this.liveData
			: undefined;
	}

	/** Live data if present, otherwise active SSR seed until live delivery, rejection, retry, or generation change. */
	get data(): FunctionReturnType<Q> | undefined {
		const key = this.expectedKey();
		if (key === undefined) return undefined;
		if (key === this.acceptedKey && this.liveData !== undefined) return this.liveData;
		return this.seedValue();
	}

	get error(): Error | undefined {
		const key = this.expectedKey();
		return key === this.acceptedKey ? this.liveError : undefined;
	}

	get rejected(): boolean {
		const key = this.expectedKey();
		return key === this.acceptedKey && this.rejectedState;
	}

	/** Same-input withdrawal stays latched until positive delivery under the current owner. */
	get currentRejected(): boolean {
		const key = this.expectedKey();
		return (
			key !== undefined &&
			key === this.acceptedKey &&
			this.attemptVersion?.revision === this.revision &&
			this.attemptVersion.generation === this.currentGeneration() &&
			this.attemptVersion.transport === transportOf(this.client) &&
			this.rejectedState
		);
	}

	get isLoading(): boolean {
		const key = this.expectedKey();
		if (!browser) return false;
		return key !== undefined && (key !== this.acceptedKey || this.pending);
	}

	get retrying(): boolean {
		const key = this.expectedKey();
		return key !== undefined && key === this.acceptedKey && this.retryingState;
	}

	get isStale(): boolean {
		const key = this.expectedKey();
		return key === this.acceptedKey && this.pending && this.liveData !== undefined;
	}

	get hasLive(): boolean {
		return this.currentAccepted && !this.rejectedState;
	}
}

export interface LiveQueryHandle<T> {
	readonly currentData: T | undefined;
	readonly data: T | undefined;
	readonly error: Error | undefined;
	readonly rejected: boolean;
	readonly currentRejected: boolean;
	readonly isLoading: boolean;
	readonly retrying: boolean;
	readonly isStale: boolean;
	retry(): void;
}

/** Reactive live query bound to an explicit client (usable in components and `$effect.root` stores). */
export function createLiveQuery<Q extends FunctionReference<'query'>>(
	client: SnapshotClient,
	query: Q,
	args: FunctionArgs<Q> | (() => FunctionArgs<Q> | 'skip'),
	optionsOrGeneration?: LiveQueryOptions<Q> | (() => unknown)
): LiveQueryHandle<FunctionReturnType<Q>> {
	const options: LiveQueryOptions<Q> =
		typeof optionsOrGeneration === 'function'
			? { generation: optionsOrGeneration }
			: (optionsOrGeneration ?? {});
	return new LiveQuery(client, query, options).bindReactive(args);
}

/** Reactive live query using the current Convex client context; SSR-safe (`!browser` creates no subscriptions). */
export function useLiveQuery<Q extends FunctionReference<'query'>>(
	query: Q,
	args: FunctionArgs<Q> | (() => FunctionArgs<Q> | 'skip'),
	optionsOrGeneration?: LiveQueryOptions<Q> | (() => unknown)
): LiveQueryHandle<FunctionReturnType<Q>> {
	const client = browser ? useConvexClient() : ({} as SnapshotClient);
	return createLiveQuery(client, query, args, optionsOrGeneration);
}
