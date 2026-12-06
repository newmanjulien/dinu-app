import { preloadCode } from '$app/navigation';
import { INVITATION_PATH } from '../workspace/navigation';
import { describeDestination } from '../workspace/routes';
import { loadDocumentHost, loadDocumentWorkspace } from '../workspace/destination-code';

/** Download route code and lazy components together without mounting them or starting queries. */
export async function preloadDestination(pathname: string) {
	pathname = pathname.replace(/\/$/, '') || '/contracts';
	const route = describeDestination(pathname);
	await Promise.all([
		preloadCode(pathname),
		import('./components/AuthenticatedAccount.svelte'),
		import('./components/AccountContentScope.svelte'),
		pathname === INVITATION_PATH ? import('./components/InvitationLink.svelte') : undefined,
		// Leave template-gated routes to admitted intent so direct visits wait for template readiness.
		route.document && route.template !== 'required' ? loadDocumentHost() : undefined,
		route.document && route.template !== 'required' ? loadDocumentWorkspace() : undefined
	]);
}
