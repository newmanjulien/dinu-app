import { env } from '../../_generated/server';

const REQUEST_TIMEOUT = 25_000;

export class ClerkRequestError extends Error {
	constructor(readonly status: number) {
		super('Clerk request was refused.');
	}
}

/** Bound the actual HTTP request and response read, rather than racing an uncancelled SDK call. */
export async function requestClerk(
	method: 'GET' | 'DELETE',
	path: string,
	query?: URLSearchParams
): Promise<unknown> {
	if (!env.CLERK_SECRET_KEY) throw new Error('Clerk credentials are unavailable.');
	const url = new URL(`https://api.clerk.com/v1/${path}`);
	if (query) url.search = query.toString();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
	try {
		const response = await fetch(url, {
			method,
			signal: controller.signal,
			headers: { Authorization: `Bearer ${env.CLERK_SECRET_KEY}` }
		});
		if (!response.ok || method === 'DELETE') {
			// The status is conclusive even if cancelling the unused body fails.
			await response.body?.cancel().catch(() => {});
			if (!response.ok) throw new ClerkRequestError(response.status);
			return null;
		}
		return await response.json();
	} finally {
		clearTimeout(timer);
	}
}
