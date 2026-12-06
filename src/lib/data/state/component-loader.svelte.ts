import { ReadAttempt, waitForRead } from '../attempt';
import { holdRetryFeedback, logReadError } from '../convex-read-retry';
import { untrack } from 'svelte';

/**
 * Load code independently of admission. Unlike data reads, module imports cannot be
 * cancelled, so a stale attempt is simply ignored when it eventually settles.
 */
export function loadModule<T>(
	load: () => Promise<T> | T,
	enabled: () => boolean,
	generation: () => unknown = () => undefined
) {
	let module = $state.raw<T>();
	let failed = $state(false);
	let retrying = $state(false);
	let reloadRecommended = $state(false);
	let retry = $state(0);
	let lastRetry = 0;
	let lastGeneration: unknown;
	let retryStartedAt: number | undefined;
	$effect(() => {
		const nextGeneration = generation();
		const nextRetry = retry;
		if (!enabled() || module) {
			untrack(() => {
				retrying = false;
			});
			return;
		}
		let active = true;
		let cancelHold: (() => void) | undefined;
		const attempt = new ReadAttempt(15_000);
		const isRetry = nextGeneration === lastGeneration && nextRetry > lastRetry;
		lastGeneration = nextGeneration;
		lastRetry = nextRetry;
		const startedAt = isRetry ? retryStartedAt : undefined;
		retryStartedAt = undefined;
		untrack(() => {
			failed = false;
			retrying = isRetry;
			if (!isRetry) reloadRecommended = false;
		});
		void waitForRead(Promise.resolve().then(load), attempt.signal)
			.then((loaded) => {
				attempt.complete();
				if (!active) return;
				cancelHold?.();
				module = loaded;
				failed = false;
				retrying = false;
				reloadRecommended = false;
			})
			.catch((cause: unknown) => {
				attempt.complete();
				if (!active) return;
				logReadError('Unable to load lazy code.', cause);
				cancelHold = holdRetryFeedback(startedAt, () => {
					if (!active) return;
					failed = true;
					retrying = false;
					if (isRetry) reloadRecommended = true;
				});
			});
		return () => {
			active = false;
			cancelHold?.();
			attempt.abort();
		};
	});
	return {
		get module() {
			return module;
		},
		get failed() {
			return failed;
		},
		get retrying() {
			return retrying;
		},
		get reloadRecommended() {
			return reloadRecommended;
		},
		retry: () => {
			if (retrying) return;
			retryStartedAt = Date.now();
			retry++;
		}
	};
}

/** Load component code independently of the caller's decision to mount it. */
export function loadComponent<T>(
	load: () => Promise<{ default: T }> | { default: T },
	enabled: () => boolean,
	generation: () => unknown = () => undefined
) {
	const lazy = loadModule<{ default: T }>(
		async () => ({ default: (await load()).default }),
		enabled,
		generation
	);
	return {
		get component() {
			return lazy.module?.default;
		},
		get failed() {
			return lazy.failed;
		},
		get retrying() {
			return lazy.retrying;
		},
		get reloadRecommended() {
			return lazy.reloadRecommended;
		},
		retry: lazy.retry
	};
}
