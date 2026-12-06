import { env as privateEnv } from '$env/dynamic/private';
import type { Cookies } from '@sveltejs/kit';
import { convexSiteUrl } from '$lib/data/convex-site';
import { buyerCredential } from './token';
import { ensureBuyerCookie, readBuyerCookie } from '../cookies';

type DiscussionForwardInput = {
	request: Request;
	url: URL;
	cookies: Cookies;
	fetch: typeof globalThis.fetch;
	mintCookie: boolean;
	readBody: (request: Request) => Promise<unknown | null>;
};

const responseHeaders = { 'Cache-Control': 'private, no-store' };

function failure(message: string, status: number) {
	return Response.json({ message }, { status, headers: responseHeaders });
}

export async function forwardBuyerDiscussion({
	request,
	url,
	cookies,
	fetch,
	mintCookie,
	readBody
}: DiscussionForwardInput): Promise<Response> {
	if (request.headers.get('origin') !== url.origin)
		return failure('This request is unavailable.', 403);
	const site = convexSiteUrl();
	if (!privateEnv.BUYER_LINK_INGEST_SECRET || !site)
		return failure('Comments are temporarily unavailable.', 503);
	const body = await readBody(request);
	if (!body) return failure('Invalid message request.', 400);
	const credential = await buyerCredential(request, cookies, url.origin);
	if (credential.kind === 'unknown')
		return failure('We couldn’t verify your account. Try again.', 503);
	const browserToken = mintCookie
		? ensureBuyerCookie(cookies, url.protocol === 'https:')
		: readBuyerCookie(cookies);
	if (!browserToken) return failure('Enable cookies to comment, then refresh and try again.', 409);
	try {
		const response = await fetch(`${site}/buyer/discussions`, {
			method: 'POST',
			signal: AbortSignal.timeout(12_000),
			headers: {
				'Content-Type': 'application/json',
				'X-Buyer-Ingest-Secret': privateEnv.BUYER_LINK_INGEST_SECRET,
				'X-Buyer-Browser': browserToken,
				...(credential.kind === 'account' ? { Authorization: `Bearer ${credential.token}` } : {})
			},
			body: JSON.stringify(body)
		});
		const text = await response.text();
		return new Response(text, {
			status: response.status,
			headers: { 'Content-Type': 'application/json', ...responseHeaders }
		});
	} catch {
		return failure('We couldn’t reach this discussion. Try again.', 503);
	}
}
