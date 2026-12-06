import { env } from '$env/dynamic/public';
import { api } from '$convex/_generated/api';
import { ServerReadOwner } from '$lib/server/data/request-reads';
import type { InvitationPreview } from '$convex/accounts/lib/invitationValidators';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ url, locals, request, setHeaders }) => {
	setHeaders({ 'Referrer-Policy': 'no-referrer' });
	const token = url.searchParams.get('invitation');
	if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token))
		return {
			token,
			preview: { status: 'unavailable' } satisfies InvitationPreview,
			previewSkipped: false,
			error: ''
		};
	const error = 'Unable to load this invitation. Please try again.';
	const auth = locals.auth?.();
	if (auth && 'sessionId' in auth && auth.sessionId)
		return { token, preview: null, previewSkipped: true, error };
	const reads = new ServerReadOwner(env.PUBLIC_CONVEX_URL, request?.signal, 15_000);
	const previewRequest = reads
		.query((client) => client.query(api.accounts.invitations.preview, { token }))
		.then(
			(preview) => ({ preview, error: '' }),
			() => ({ preview: null, error })
		);
	return { token, preview: null, previewRequest, previewSkipped: false, error: '' };
};
