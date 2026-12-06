import { env as privateEnv } from '$env/dynamic/private';
import { readActivity } from '$lib/buyer/activity-transport';
import { convexSiteUrl } from '$lib/data/convex-site';
import { buyerCredential } from '$lib/server/buyer/token';
import { readBuyerCookie } from '$lib/server/cookies';
import type { RequestHandler } from './$types';

function deviceCategory(headers: Headers) {
	const agent = headers.get('user-agent') ?? '';
	if (/bot|crawler|spider/iu.test(agent)) return undefined;
	if (/ipad|tablet|playbook|silk/iu.test(agent)) return 'tablet';
	if (/mobi|iphone|ipod/iu.test(agent) || headers.get('sec-ch-ua-mobile') === '?1') return 'phone';
	if (/android/iu.test(agent)) return 'tablet';
	if (/windows|macintosh|x11|cros|linux/iu.test(agent)) return 'computer';
}
export const POST: RequestHandler = async ({ request, url, cookies, fetch }) => {
	const headers = { 'Cache-Control': 'private, no-store' };
	if (request.headers.get('origin') !== url.origin)
		return new Response(null, { status: 403, headers });
	const body = await readActivity(request);
	if (!body) return new Response(null, { status: 400, headers });
	const site = convexSiteUrl();
	if (!privateEnv.BUYER_LINK_INGEST_SECRET || !site)
		return new Response(null, { status: 503, headers });
	try {
		const credential = await buyerCredential(request, cookies, url.origin);
		// Retry uncertain accounts rather than recording them as anonymous.
		if (credential.kind === 'unknown') return new Response(null, { status: 503, headers });
		const browserToken = readBuyerCookie(cookies);
		const device = deviceCategory(request.headers);
		const city = body.kind === 'open' ? request.headers.get('x-vercel-ip-city') : null;
		const response = await fetch(`${site}/buyer/activity`, {
			method: 'POST',
			signal: AbortSignal.timeout(6000),
			headers: {
				'Content-Type': 'application/json',
				'X-Buyer-Ingest-Secret': privateEnv.BUYER_LINK_INGEST_SECRET,
				...(browserToken ? { 'X-Buyer-Browser': browserToken } : {}),
				...(credential.kind === 'account' ? { Authorization: `Bearer ${credential.token}` } : {}),
				...(device ? { 'X-Buyer-Device': device } : {}),
				...(city && city.length <= 768 ? { 'X-Buyer-City': city } : {})
			},
			body: JSON.stringify(body)
		});
		if (response.ok && body.kind === 'clauses') {
			const result: unknown = await response.json();
			if (!result || typeof result !== 'object' || !('results' in result))
				return new Response(null, { status: 503, headers });
			return Response.json(result, { headers });
		}
		await response.body?.cancel().catch(() => {});
		return new Response(null, {
			status: response.status,
			headers: {
				...headers,
				...(response.status === 429
					? { 'Retry-After': response.headers.get('retry-after') ?? '5' }
					: {})
			}
		});
	} catch {
		return new Response(null, { status: 503, headers });
	}
};
