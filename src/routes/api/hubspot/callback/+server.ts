import { env } from '$env/dynamic/public';
import { matchHubSpotOAuthCookie } from '$lib/server/cookies';
import { ServerReadOwner } from '$lib/server/data/request-reads';
import { api } from '$convex/_generated/api';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, request, url, cookies }) => {
	const state = url.searchParams.get('state');
	const code = url.searchParams.get('code');
	const purpose = matchHubSpotOAuthCookie(cookies, state);
	// Leave the cookie to expire: an older response must never delete a newer attempt.
	let installed = false;
	if (purpose && state && code && env.PUBLIC_CONVEX_URL && !url.searchParams.has('error')) {
		const token = await locals.auth?.().getToken();
		if (token) {
			const reads = new ServerReadOwner(env.PUBLIC_CONVEX_URL, request.signal, 15_000);
			try {
				const completed = await reads.action(
					(client) =>
						client.action(
							api.hubspot.oAuth.finish,
							purpose === 'quotes' ? { state, code, purpose } : { state, code }
						),
					async () => token
				);
				installed = purpose === 'quotes' ? completed : true;
			} catch (error) {
				/* Never log or reflect provider codes, state values, or token-bearing exceptions. */
				console.error('HubSpot OAuth callback failed', {
					purpose,
					errorType: error instanceof Error ? error.name : 'unknown'
				});
			}
		}
	}
	return new Response(null, {
		status: 303,
		headers: {
			location: `/integrations/${purpose === 'quotes' ? 'hubspot-quote' : 'hubspot'}?installation=${installed ? 'connected' : 'failed'}`,
			'cache-control': 'no-store',
			'referrer-policy': 'no-referrer'
		}
	});
};
