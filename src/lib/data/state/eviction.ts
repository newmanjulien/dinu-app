import { getFunctionName, type FunctionReference } from 'convex/server';
import { isWorkspaceScopeError } from '../convex-error';
import { releaseStartupRouteReads } from '../startup/route-reads';

export const DEFAULT_READ_TIMEOUT_MS = 15_000;
export const MIN_RETRY_FEEDBACK_MS = 350;
const EVICTION_FALLBACK_MS = 1_500;

interface BaseConvexSyncClient {
	localQueryResult(udfPath: string, args: Record<string, unknown>): unknown;
	addOnTransitionHandler(fn: () => void): () => void;
}

/** The connection proxy binds methods on every read; its underlying base client is the stable witness. */
export function transportOf(client: unknown): unknown {
	if (!client || typeof client !== 'object') return undefined;
	try {
		return 'client' in client ? (client as { client?: unknown }).client : client;
	} catch {
		return undefined;
	}
}

function baseClientOf(client: unknown): BaseConvexSyncClient | undefined {
	if (!client || typeof client !== 'object') return undefined;
	const candidate = client as { disabled?: boolean; closed?: boolean; client?: unknown };
	if (candidate.disabled || candidate.closed) return undefined;
	try {
		const base = candidate.client as Partial<BaseConvexSyncClient> | undefined;
		if (
			base &&
			typeof base.localQueryResult === 'function' &&
			typeof base.addOnTransitionHandler === 'function'
		)
			return base as BaseConvexSyncClient;
	} catch {
		return undefined;
	}
	return undefined;
}

export function hasCachedQueryError(
	client: unknown,
	query: FunctionReference<'query'>,
	args: Record<string, unknown>
): boolean {
	const base = baseClientOf(client);
	if (!base) return false;
	try {
		base.localQueryResult(getFunctionName(query), args);
		return false;
	} catch {
		return true;
	}
}

/**
 * Convex removes a query asynchronously on unsubscribe without clearing its local
 * error cache until the server's QueryRemoved transition arrives. Give explicit retry
 * a bounded opportunity for that eviction before subscribing again.
 */
export function waitForQueryEviction(
	client: unknown,
	query: FunctionReference<'query'>,
	args: Record<string, unknown>,
	signal?: AbortSignal,
	timeoutMs = EVICTION_FALLBACK_MS
): Promise<void> {
	releaseStartupRouteReads();
	if (signal?.aborted || !hasCachedQueryError(client, query, args)) return Promise.resolve();
	const base = baseClientOf(client);
	if (!base) return Promise.resolve();
	return new Promise<void>((resolve, reject) => {
		let settled = false;
		let unsubscribe: (() => void) | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const release = (cleanup: (() => void) | undefined) => {
			try {
				cleanup?.();
			} catch (cause) {
				logReadError('Query eviction cleanup failed.', cause);
			}
		};
		const finish = (failure?: { cause: unknown }) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			timer = undefined;
			signal?.removeEventListener('abort', abort);
			const cleanup = unsubscribe;
			unsubscribe = undefined;
			try {
				release(cleanup);
			} finally {
				if (failure) reject(failure.cause);
				else resolve();
			}
		};
		const abort = () => finish();
		signal?.addEventListener('abort', abort, { once: true });
		if (signal?.aborted) {
			finish();
			return;
		}
		try {
			const cleanup = base.addOnTransitionHandler(() => {
				if (!hasCachedQueryError(client, query, args)) finish();
			});
			if (settled) {
				release(cleanup);
				return;
			}
			unsubscribe = cleanup;
			const stillCached = hasCachedQueryError(client, query, args);
			if (settled) return;
			if (!stillCached) {
				finish();
				return;
			}
			timer = setTimeout(() => finish(), timeoutMs);
		} catch (cause) {
			finish({ cause });
		}
	});
}

export function waitForPaginatedEviction(
	client: unknown,
	query: FunctionReference<'query'>,
	args: Record<string, unknown>,
	initialNumItems: number,
	signal?: AbortSignal,
	timeoutMs = EVICTION_FALLBACK_MS
): Promise<void> {
	return waitForQueryEviction(
		client,
		query,
		{
			...args,
			paginationOpts: {
				cursor: null,
				numItems: initialNumItems,
				id: -1
			}
		},
		signal,
		timeoutMs
	);
}

/** Hold fast-failing retries briefly so users always see their click took effect. */
export function holdRetryFeedback(startedAt: number | undefined, commit: () => void): () => void {
	if (startedAt === undefined) {
		commit();
		return () => {};
	}
	const remaining = MIN_RETRY_FEEDBACK_MS - (Date.now() - startedAt);
	if (remaining <= 0) {
		commit();
		return () => {};
	}
	const timer = setTimeout(commit, remaining);
	return () => clearTimeout(timer);
}

export function logReadError(label: string, cause: unknown) {
	if (import.meta.env.DEV && !isWorkspaceScopeError(cause)) console.error(label, cause);
}
