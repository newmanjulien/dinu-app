import { httpRouter } from 'convex/server';
import { ConvexError } from 'convex/values';
import { Webhook } from 'svix';
import { internal } from './_generated/api';
import { env, httpAction } from './_generated/server';
import { preflight, upload } from './templates/setup';
import { upload as uploadAvatar, preflight as avatarPreflight } from './accounts/avatars';
import { download as buyerDownload, preflight as buyerDownloadPreflight } from './buyer/download';
import { webhook as calWebhook } from './csm/bookings';
import { readTextBody } from '../lib/utils/http-body';
import { readDiscussionRequest } from '../lib/discussions/transport';
import { readActivity } from '../lib/buyer/activity-transport';
import { validBuyerToken } from '../lib/buyer/tracking';
import { matchesIngestSecret } from './platform/lib/httpSecurity';
const http = httpRouter();
const CLERK_WEBHOOK_MAX_BYTES = 256 * 1024;
http.route({ path: '/template-setup/upload', method: 'POST', handler: upload });
http.route({ path: '/template-setup/upload', method: 'OPTIONS', handler: preflight });
http.route({ path: '/avatars/upload', method: 'POST', handler: uploadAvatar });
http.route({ path: '/avatars/upload', method: 'OPTIONS', handler: avatarPreflight });
http.route({ path: '/buyer/download', method: 'POST', handler: buyerDownload });
http.route({ path: '/buyer/download', method: 'OPTIONS', handler: buyerDownloadPreflight });
http.route({ path: '/cal/webhook', method: 'POST', handler: calWebhook });
http.route({
	path: '/clerk/webhook',
	method: 'POST',
	handler: httpAction(async (ctx, request) => {
		const secret = env.CLERK_WEBHOOK_SIGNING_SECRET;
		const issuer = env.CLERK_JWT_ISSUER_DOMAIN;
		if (!secret || !issuer) return new Response('Webhook is not configured', { status: 503 });
		if (Number(request.headers.get('content-length')) > CLERK_WEBHOOK_MAX_BYTES)
			return new Response('Webhook payload too large', { status: 413 });
		const reader = request.body?.getReader();
		if (!reader) return new Response('Invalid event', { status: 400 });
		let body: string | null;
		try {
			body = await readTextBody(reader, CLERK_WEBHOOK_MAX_BYTES);
		} catch {
			return new Response('Invalid event', { status: 400 });
		}
		if (body === null) return new Response('Webhook payload too large', { status: 413 });
		try {
			new Webhook(secret).verify(body, {
				'svix-id': request.headers.get('svix-id') ?? '',
				'svix-timestamp': request.headers.get('svix-timestamp') ?? '',
				'svix-signature': request.headers.get('svix-signature') ?? ''
			});
		} catch {
			return new Response('Invalid signature', { status: 400 });
		}
		let event: unknown;
		try {
			event = JSON.parse(body);
		} catch {
			return new Response('Invalid event', { status: 400 });
		}
		if (!event || typeof event !== 'object' || !('type' in event) || typeof event.type !== 'string')
			return new Response('Invalid event', { status: 400 });
		if (event.type === 'user.deleted') {
			if (
				!('data' in event) ||
				!event.data ||
				typeof event.data !== 'object' ||
				!('id' in event.data) ||
				typeof event.data.id !== 'string' ||
				!event.data.id
			)
				return new Response('Missing user ID', { status: 400 });
			await ctx.runMutation(internal.accounts.deletion.mark, { issuer, clerkId: event.data.id });
		}
		return new Response(null, { status: 204 });
	})
});

const recordBuyerActivity = httpAction(async (ctx, request) => {
	if (
		!matchesIngestSecret(request.headers.get('X-Buyer-Ingest-Secret'), env.BUYER_LINK_INGEST_SECRET)
	)
		return new Response(null, { status: 403 });
	const rawBrowser = request.headers.get('X-Buyer-Browser');
	if (rawBrowser !== null && !validBuyerToken(rawBrowser))
		return new Response(null, { status: 400 });
	const browserToken = rawBrowser ?? undefined;
	const body = await readActivity(request);
	if (!body) return new Response(null, { status: 400 });
	const device = request.headers.get('X-Buyer-Device');
	try {
		if (body.kind === 'clauses') {
			const result = await ctx.runMutation(internal.buyer.activity.recordBatch, {
				request: body,
				browserToken
			});
			return Response.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
		}
		const result = await ctx.runMutation(internal.buyer.activity.record, {
			request: body,
			browserToken,
			city: body.kind === 'open' ? (request.headers.get('X-Buyer-City') ?? undefined) : undefined,
			device:
				device === 'computer' || device === 'phone' || device === 'tablet' ? device : undefined
		});
		const headers = { 'Cache-Control': 'private, no-store' };
		return new Response(null, {
			status: result.kind === 'limited' ? 429 : result.kind === 'unavailable' ? 404 : 204,
			headers:
				result.kind === 'limited'
					? { ...headers, 'Retry-After': String(result.retryAfter) }
					: headers
		});
	} catch (error) {
		if (error instanceof ConvexError) return new Response(null, { status: 400 });
		throw error;
	}
});
http.route({ path: '/buyer/activity', method: 'POST', handler: recordBuyerActivity });
http.route({
	path: '/buyer/discussions',
	method: 'POST',
	handler: httpAction(async (ctx, request) => {
		const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' };
		const failure = (message: string, status: number) =>
			new Response(JSON.stringify({ message }), { status, headers });
		if (
			!matchesIngestSecret(
				request.headers.get('X-Buyer-Ingest-Secret'),
				env.BUYER_LINK_INGEST_SECRET
			)
		)
			return failure('Unavailable.', 403);
		const browserToken = request.headers.get('X-Buyer-Browser');
		if (!browserToken || !validBuyerToken(browserToken))
			return failure('Enable cookies to comment, then refresh and try again.', 409);
		const body = await readDiscussionRequest(request);
		if (!body) return failure('Invalid request.', 400);
		try {
			const result =
				body.kind === 'viewer'
					? await ctx.runQuery(internal.discussions.discussions.buyerViewer, {
							token: body.token,
							browserToken
						})
					: await ctx.runMutation(internal.discussions.discussions.buyerWrite, {
							token: body.token,
							browserToken,
							operationId: body.operationId,
							command: body.command
						});
			return new Response(JSON.stringify(result), { headers });
		} catch (error) {
			if (
				error instanceof ConvexError &&
				error.data &&
				typeof error.data === 'object' &&
				'code' in error.data &&
				error.data.code === 'OPERATION_INVALID'
			)
				return new Response(JSON.stringify(error.data), { status: 409, headers });
			if (error instanceof ConvexError)
				return failure(
					typeof error.data === 'string' ? error.data : 'This message could not be saved.',
					409
				);
			console.error('Discussion request failed');
			return failure('Comments are temporarily unavailable. Try again.', 503);
		}
	})
});

export default http;
