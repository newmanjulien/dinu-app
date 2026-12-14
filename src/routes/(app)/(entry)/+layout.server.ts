import { redirect } from '@sveltejs/kit';
import { env } from '$env/dynamic/public';
import { isAccountEntryPath, localReturn } from '$lib/workspace/navigation';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = ({ locals, url, setHeaders }) => {
	setHeaders({ 'cache-control': 'private, no-store' });
	if (
		env.PUBLIC_CLERK_PUBLISHABLE_KEY &&
		isAccountEntryPath(url.pathname) &&
		!url.searchParams.has('__clerk_ticket')
	) {
		const auth = locals.auth?.();
		if (auth && 'userId' in auth && auth.userId && 'sessionId' in auth && auth.sessionId) {
			redirect(303, localReturn(url.searchParams.get('returnTo')));
		}
	}
	return {};
};
