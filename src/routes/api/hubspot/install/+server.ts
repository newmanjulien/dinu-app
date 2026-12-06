import { env } from '$env/dynamic/public';
import { setHubSpotOAuthCookie } from '$lib/server/cookies';
import { ServerReadOwner } from '$lib/server/data/request-reads';
import { api } from '$convex/_generated/api';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ locals, request, url, cookies }) => {
	if (request.headers.get('origin') !== url.origin)
		return new Response('Invalid origin.', { status: 403 });
	const token = await locals.auth?.().getToken();
	if (!token) return new Response('Log in required.', { status: 401 });
	if (!env.PUBLIC_CONVEX_URL)
		return new Response('Missing backend configuration.', { status: 503 });
	const purpose = url.searchParams.get('purpose') === 'quotes' ? 'quotes' : 'base';
	const destination = purpose === 'quotes' ? 'hubspot-quote' : 'hubspot';
	const reads = new ServerReadOwner(env.PUBLIC_CONVEX_URL, request.signal);
	try {
		const result = await reads.mutation(
			(client) => client.mutation(api.hubspot.oAuth.start, purpose === 'quotes' ? { purpose } : {}),
			async () => token
		);
		setHubSpotOAuthCookie(cookies, purpose, result.state, url.protocol === 'https:');
		return new Response(null, {
			status: 303,
			headers: { location: result.url, 'cache-control': 'no-store' }
		});
	} catch {
		return new Response(null, {
			status: 303,
			headers: {
				location: `/integrations/${destination}?installation=failed`,
				'cache-control': 'no-store'
			}
		});
	}
};
