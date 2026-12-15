import { readDiscussionViewerPayload } from '$lib/discussions/request-validators';
import { forwardBuyerDiscussion } from '$lib/server/buyer/discussions';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, url, cookies, fetch }) =>
	forwardBuyerDiscussion({
		request,
		url,
		cookies,
		fetch,
		mintCookie: true,
		readBody: async (req) => {
			const payload = await readDiscussionViewerPayload(req);
			return payload ? { kind: 'viewer' as const, token: payload.token } : null;
		}
	});
