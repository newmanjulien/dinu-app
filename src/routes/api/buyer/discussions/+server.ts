import { readDiscussionWriteRequest } from '$lib/discussions/transport';
import { forwardBuyerDiscussion } from '$lib/server/buyer/discussions';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, url, cookies, fetch }) =>
	forwardBuyerDiscussion({
		request,
		url,
		cookies,
		fetch,
		mintCookie: false,
		readBody: readDiscussionWriteRequest
	});
