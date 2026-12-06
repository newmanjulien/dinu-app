import { ConvexError } from 'convex/values';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { httpAction } from '../_generated/server';
import { isBuyerCode } from '../../lib/buyer/token';
import { readTextBody } from '../../lib/utils/http-body';
import { corsPreflight, resolveCors } from '../platform/lib/httpCors';
import { consumeRateLimit } from '../platform/lib/rateLimits';
import { discardUpload } from '../platform/lib/storage';

const BUYER_DOWNLOAD_CORS = {
	allowHeaders: 'Content-Type',
	exposeHeaders: 'Content-Disposition'
};
const MAX_BODY_BYTES = 4096;
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DISPLAY_IDENTITY_PATTERN = /^[a-f0-9]{64}$/u;

function errorResponse(
	corsHeaders: Record<string, string>,
	message: string,
	status: number,
	extraHeaders?: Record<string, string>
) {
	return new Response(message, {
		status,
		headers: {
			...corsHeaders,
			...extraHeaders,
			'Cache-Control': 'private, no-store',
			'Content-Type': 'text/plain; charset=utf-8'
		}
	});
}

export const preflight = httpAction(async (_ctx, request) =>
	corsPreflight(request, BUYER_DOWNLOAD_CORS)
);

export const download = httpAction(async (ctx, request) => {
	const cors = resolveCors(request, BUYER_DOWNLOAD_CORS);
	if (!cors.ok) return cors.response;
	const reader = request.body?.getReader();
	if (!reader)
		return errorResponse(cors.headers, 'The displayed contract identity is required.', 400);
	let rawBody: string | null;
	try {
		rawBody = await readTextBody(reader, MAX_BODY_BYTES);
	} catch {
		return errorResponse(cors.headers, 'Invalid download request.', 400);
	}
	if (rawBody === null) return errorResponse(cors.headers, 'Invalid download request.', 400);
	let body: unknown;
	try {
		body = JSON.parse(rawBody);
	} catch {
		return errorResponse(cors.headers, 'The displayed contract identity is required.', 400);
	}
	if (
		!body ||
		typeof body !== 'object' ||
		!('token' in body) ||
		!('displayIdentity' in body) ||
		typeof body.token !== 'string' ||
		typeof body.displayIdentity !== 'string' ||
		!isBuyerCode(body.token) ||
		!DISPLAY_IDENTITY_PATTERN.test(body.displayIdentity)
	)
		return errorResponse(cors.headers, 'The displayed contract identity is required.', 400);

	const { token, displayIdentity } = body;
	const rate = await consumeRateLimit(ctx, 'wordExportBuyer', token);
	if (!rate.ok)
		return errorResponse(
			cors.headers,
			'Too many download attempts. Wait a moment and try again.',
			429,
			{ 'Retry-After': String(rate.retryAfterSeconds) }
		);

	let fileId: Id<'_storage'> | undefined;
	try {
		const generated = await ctx.runAction(internal.exports.word.generateBuyer, {
			token,
			displayIdentity
		});
		fileId = generated.fileId;
		const blob = await ctx.storage.get(fileId);
		if (!blob || blob.size === 0 || blob.size > MAX_RESPONSE_BYTES) {
			await discardUpload(ctx, fileId);
			fileId = undefined;
			return errorResponse(
				cors.headers,
				'This download is unavailable. Review the current contract and try again.',
				409
			);
		}
		const bytes = await blob.arrayBuffer();
		await discardUpload(ctx, fileId);
		fileId = undefined;
		return new Response(bytes, {
			status: 200,
			headers: {
				...cors.headers,
				'Content-Type': DOCX_MIME,
				'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(generated.filename)}`,
				'Cache-Control': 'private, no-store'
			}
		});
	} catch (error) {
		if (fileId) await discardUpload(ctx, fileId);
		if (error instanceof ConvexError)
			return errorResponse(
				cors.headers,
				'This download is unavailable. Review the current contract and try again.',
				409
			);
		console.error('Buyer download failed.', error);
		return errorResponse(
			cors.headers,
			'Unable to prepare this download right now. Try again.',
			503
		);
	}
});
