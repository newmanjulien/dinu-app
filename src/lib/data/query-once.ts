import type { FunctionArgs, FunctionReference, FunctionReturnType } from 'convex/server';
import { hasCachedQueryError, waitForQueryEviction } from '$lib/data/convex-read-retry';

export interface SnapshotClient {
	onUpdate<Query extends FunctionReference<'query'>>(
		query: Query,
		args: FunctionArgs<Query>,
		onUpdate: (value: FunctionReturnType<Query>) => void,
		onError?: (error: Error) => unknown
	): (() => void) & { getCurrentValue?: () => FunctionReturnType<Query> | undefined };
}

/** Own the first settlement; report SDK/local delivery before releasing its handle. */
export function queryOnce<Query extends FunctionReference<'query'>>(
	client: SnapshotClient,
	query: Query,
	args: FunctionArgs<Query>,
	signal: AbortSignal,
	onDelivery?: (
		outcome:
			| { kind: 'value'; value: FunctionReturnType<Query> }
			| { kind: 'error'; error: unknown; delivered: boolean }
	) => void
): Promise<FunctionReturnType<Query>> {
	return new Promise((resolve, reject) => {
		let unsubscribe: ReturnType<SnapshotClient['onUpdate']> | undefined;
		let settled = false;
		const release = () => {
			const subscription = unsubscribe;
			unsubscribe = undefined;
			subscription?.();
		};
		const finish = (complete: () => void, deliver?: () => void) => {
			if (settled) return;
			settled = true;
			signal.removeEventListener('abort', abort);
			try {
				deliver?.();
			} finally {
				try {
					release();
				} finally {
					complete();
				}
			}
		};
		const accept = (value: FunctionReturnType<Query>) => {
			if (value === undefined) return;
			finish(
				() => resolve(value),
				() => onDelivery?.({ kind: 'value', value })
			);
		};
		const rejectDelivered = (error: unknown) =>
			finish(
				() => reject(error),
				() => onDelivery?.({ kind: 'error', error, delivered: true })
			);
		const rejectLocal = (error: unknown) =>
			finish(
				() => reject(error),
				() => onDelivery?.({ kind: 'error', error, delivered: false })
			);
		const abort = () => finish(() => reject(signal.reason));
		if (signal.aborted) return abort();
		signal.addEventListener('abort', abort, { once: true });
		const start = () => {
			if (settled) return;
			try {
				unsubscribe = client.onUpdate(query, args, accept, rejectDelivered);
				// A synchronous delivery can settle before its cleanup handle is returned.
				if (settled) {
					release();
					return;
				}
				try {
					const cached = unsubscribe.getCurrentValue?.();
					if (cached !== undefined) accept(cached);
				} catch (error) {
					rejectDelivered(error);
				}
			} catch (error) {
				rejectLocal(error);
			}
		};
		const argsObject = args as Record<string, unknown>;
		if (hasCachedQueryError(client, query, argsObject)) {
			try {
				void waitForQueryEviction(client, query, argsObject, signal).then(start, rejectLocal);
			} catch (error) {
				rejectLocal(error);
			}
		} else {
			start();
		}
	});
}
