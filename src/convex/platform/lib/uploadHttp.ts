import { ConvexError } from 'convex/values';
import { corsPreflight, resolveCors, type CorsOptions } from './httpCors';

const DEFAULT_UPLOAD_CORS: CorsOptions = {
	allowHeaders: 'Authorization, Content-Type'
};

export function resolveUploadCors(request: Request, options: CorsOptions = DEFAULT_UPLOAD_CORS) {
	return resolveCors(request, options);
}

export function uploadResponse(
	corsHeaders: Record<string, string>,
	body: unknown,
	status = 200,
	extraHeaders?: Record<string, string>
) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			...corsHeaders,
			...extraHeaders,
			'Cache-Control': 'no-store',
			'Content-Type': 'application/json'
		}
	});
}

export function uploadPreflightResponse(
	request: Request,
	options: CorsOptions = DEFAULT_UPLOAD_CORS
) {
	return corsPreflight(request, options);
}

export function uploadErrorMessage(error: unknown, fallback: string) {
	if (error instanceof ConvexError) {
		if (typeof error.data === 'string') return error.data;
		if (error.data && typeof error.data === 'object' && 'message' in error.data)
			return String(error.data.message);
	}
	return fallback;
}

/** Return null only when the stream exceeds the limit; reader failures propagate. */
export async function readUploadBody(
	reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>,
	maxBytes: number,
	onChunk?: (chunk: Uint8Array<ArrayBuffer>) => void
) {
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let size = 0;
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			size += chunk.value.byteLength;
			if (size > maxBytes) {
				await reader.cancel();
				return null;
			}
			chunks.push(chunk.value);
			onChunk?.(chunk.value);
		}
	} finally {
		reader.releaseLock();
	}
	return { chunks, size };
}
