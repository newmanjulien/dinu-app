export type ReadAbortOutcome = Readonly<{
	kind: 'timeout' | 'cancelled' | 'replaced' | 'retired';
	reason: unknown;
}>;

/** A replaceable read attempt. Aborting settles waiters even when a dependency ignores its signal. */
export class ReadAttempt {
	private readonly controller = new AbortController();
	readonly signal = this.controller.signal;
	private outcome: ReadAbortOutcome | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private releases: (() => void)[] = [];
	constructor(timeoutMs: number, ...parents: (AbortSignal | undefined)[]) {
		this.timer = setTimeout(
			() => this.abortWith('timeout', new Error('The request timed out.')),
			timeoutMs
		);
		for (const parent of parents) {
			if (!parent) continue;
			if (parent.aborted) {
				this.abortWith('cancelled', parent.reason);
				break;
			}
			const abort = () => this.abortWith('cancelled', parent.reason);
			parent.addEventListener('abort', abort, { once: true });
			this.releases.push(() => parent.removeEventListener('abort', abort));
		}
	}
	/** This owner's local event; delivered errors retain their original identity. */
	get abortOutcome(): ReadAbortOutcome | undefined {
		return this.outcome;
	}
	/** Stop the acquisition deadline without retiring a useful live subscription. */
	complete() {
		clearTimeout(this.timer);
		this.timer = undefined;
		const releases = this.releases;
		this.releases = [];
		for (const release of releases) release();
	}
	abort(
		reason: unknown = new Error('The request was replaced.'),
		kind: 'replaced' | 'retired' = 'replaced'
	) {
		this.abortWith(kind, reason);
	}
	private abortWith(kind: ReadAbortOutcome['kind'], reason: unknown) {
		if (this.signal.aborted) return;
		// Abort listeners can run synchronously, so publish classification first.
		this.outcome = { kind, reason };
		this.complete();
		this.controller.abort(reason);
	}
}

export function waitForRead<T>(
	work: PromiseLike<T>,
	...signals: (AbortSignal | undefined)[]
): Promise<T> {
	return new Promise((resolve, reject) => {
		const active = signals.filter((signal) => signal !== undefined);
		let settled = false;
		const finish = (complete: () => void) => {
			if (settled) return;
			settled = true;
			for (const signal of active) signal.removeEventListener('abort', abort);
			complete();
		};
		const abort = () => finish(() => reject(active.find((signal) => signal.aborted)?.reason));
		if (active.some((signal) => signal.aborted)) abort();
		else for (const signal of active) signal.addEventListener('abort', abort, { once: true });
		// Observe work even after cancellation so a late rejection stays handled.
		Promise.resolve(work).then(
			(value) => finish(() => resolve(value)),
			(error) => finish(() => reject(error))
		);
	});
}
