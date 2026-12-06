import { redirect } from '@sveltejs/kit';
import { env } from '$env/dynamic/public';
import { loginHref } from '$lib/workspace/navigation';
import { LAYOUT_HINT_COOKIE, readLayoutHintCookie } from '$lib/workspace/layout-hint-cookie';
import type { StartupIdentity } from '$lib/data/startup/data';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = (event) => {
	event.setHeaders({ 'cache-control': 'private, no-store' });
	const auth = event.locals.auth?.();
	const workspaceIdentity: StartupIdentity | null =
		auth && 'userId' in auth && auth.userId && 'sessionId' in auth && auth.sessionId
			? { userId: auth.userId, sessionId: auth.sessionId }
			: null;
	// Never read `event.url` on authenticated requests (not even via destructuring!) so SvelteKit skips `__data.json` on warm SPA nav.
	if (env.PUBLIC_CLERK_PUBLISHABLE_KEY && !workspaceIdentity)
		redirect(303, loginHref(event.url.pathname + event.url.search));
	const layoutHints = readLayoutHintCookie(
		event.cookies?.get(LAYOUT_HINT_COOKIE),
		workspaceIdentity
	);
	return {
		workspaceIdentity,
		layoutHints,
		initialRouteData: event.locals.initialRouteData ?? null
	};
};
