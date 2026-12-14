import { env as privateEnv } from '$env/dynamic/private';
import { env } from '$env/dynamic/public';
import { withClerkHandler } from 'svelte-clerk/server';
import { redirect, type Handle } from '@sveltejs/kit';
import { sequence } from '@sveltejs/kit/hooks';
import { hasClerkAuthCookie } from '$lib/auth/clerk-cookies';
import { clearSessionHintCookie, setSessionHintCookie } from '$lib/auth/session-hint-cookie';
import { CLERK_AUTH_URLS, isAccountEntryPath, loginHref } from '$lib/workspace/navigation';
import { isBuyerPath } from '$lib/buyer/urls';
import { buyerPageCredential } from '$lib/server/buyer/token';
import { initialRouteStreamHandle } from '$lib/server/workspace/initial-route';
import { CONTENT_HINT_COOKIE, readContentHintCookie } from '$lib/data/content-hint-codec';

const callbackParameters = [
	'__clerk_handshake',
	'__clerk_handshake_nonce',
	'__clerk_help',
	'__clerk_db_jwt',
	'__dev_session',
	'__clerk_synced',
	'__clerk_hs_reason',
	'__clerk_redirect_url',
	'__session'
];

const authAndEdgeHandle: Handle = async ({ event, resolve }) => {
	event.locals.contentHints = readContentHintCookie(event.cookies.get(CONTENT_HINT_COOKIE));
	const buyerPage = isBuyerPath(event.url.pathname);
	if (buyerPage || event.url.pathname.startsWith('/api/buyer/')) {
		if (buyerPage)
			event.locals.buyerPageCredential = () =>
				buyerPageCredential(event.request, event.cookies, event.url.origin);
		const response = await resolve(event);
		response.headers.set('Cache-Control', 'private, no-store');
		response.headers.set('Referrer-Policy', 'no-referrer');
		response.headers.set('X-Robots-Tag', 'noindex, nofollow');
		return response;
	}
	if (!env.PUBLIC_CLERK_PUBLISHABLE_KEY || !privateEnv.CLERK_SECRET_KEY) return resolve(event);
	const callback = callbackParameters.some((name) => event.url.searchParams.has(name));
	// Cookie presence selects a route only. Protected loads still verify identity.
	const hasAuthArtifacts =
		event.request.headers.has('authorization') || hasClerkAuthCookie(event.cookies.getAll());
	if (!callback && !hasAuthArtifacts && isAccountEntryPath(event.url.pathname)) {
		clearSessionHintCookie(event.cookies, event.url);
		return resolve(event);
	}
	if (
		!callback &&
		!hasAuthArtifacts &&
		(event.route.id?.startsWith('/(app)/(workspace)') ||
			event.route.id?.startsWith('/(app)/(onboarding)')) &&
		event.request.method === 'GET' &&
		event.request.headers.get('sec-fetch-dest') === 'document'
	) {
		clearSessionHintCookie(event.cookies, event.url);
		redirect(303, loginHref(event.url.pathname + event.url.search));
	}
	const jwtKey = privateEnv.CLERK_JWT_KEY?.replace(/\\n/g, '\n');
	return withClerkHandler({
		publishableKey: env.PUBLIC_CLERK_PUBLISHABLE_KEY,
		secretKey: privateEnv.CLERK_SECRET_KEY,
		...(jwtKey ? { jwtKey } : {}),
		...CLERK_AUTH_URLS,
		authorizedParties: [event.url.origin]
	})({ event, resolve });
};

const sessionHintHandle: Handle = async ({ event, resolve }) => {
	if (event.locals.auth) {
		const auth = event.locals.auth();
		if (auth && 'userId' in auth && auth.userId && 'sessionId' in auth && auth.sessionId) {
			setSessionHintCookie(event.cookies, event.url);
		} else {
			clearSessionHintCookie(event.cookies, event.url);
		}
	}
	return resolve(event);
};

export const handle: Handle = sequence(
	authAndEdgeHandle,
	sessionHintHandle,
	initialRouteStreamHandle
);
