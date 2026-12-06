import { ReadAttempt, waitForRead } from './attempt';

/** One optional opportunity, including storage setup, contention and the read itself. */
const LOOKUP_MS = 250;

export async function lookupStorage<T>(
	lookup: ((signal: AbortSignal) => PromiseLike<T | undefined>) | undefined,
	signal: AbortSignal
): Promise<T | undefined> {
	signal.throwIfAborted();
	if (!lookup) return;
	const attempt = new ReadAttempt(LOOKUP_MS, signal);
	try {
		const value = await waitForRead(
			Promise.resolve().then(() => {
				attempt.signal.throwIfAborted();
				return lookup(attempt.signal);
			}),
			attempt.signal
		);
		signal.throwIfAborted();
		return value;
	} catch {
		// A storage failure is a miss; owner cancellation must never start recovery.
		signal.throwIfAborted();
		return undefined;
	} finally {
		// Fence late callbacks and stop this lookup's native transaction, not shared opening.
		attempt.abort();
	}
}
