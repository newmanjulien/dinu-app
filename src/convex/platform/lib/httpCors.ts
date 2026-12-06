import { env } from '../../_generated/server';

const PREFLIGHT_MAX_AGE = '86400';

export type CorsOptions = {
	allowHeaders: string;
	exposeHeaders?: string;
	methods?: string;
};

function parseOrigin(value: string): string | null {
	try {
		const url = new URL(value.trim());
		return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
	} catch {
		return null;
	}
}

function allowedOrigins(): Set<string> {
	const origins = new Set<string>();
	if (env.APP_URL) {
		const parsed = parseOrigin(env.APP_URL);
		if (parsed) origins.add(parsed);
	}
	if (env.CORS_ALLOWED_ORIGINS) {
		for (const raw of env.CORS_ALLOWED_ORIGINS.split(',')) {
			const parsed = parseOrigin(raw);
			if (parsed) origins.add(parsed);
		}
	}
	return origins;
}

function rejectedOriginResponse(): Response {
	return new Response(JSON.stringify({ error: 'Origin not allowed.' }), {
		status: 403,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store',
			Vary: 'Origin'
		}
	});
}

export function resolveCors(
	request: Request,
	options: CorsOptions & { requireOrigin?: boolean }
): { ok: true; headers: Record<string, string> } | { ok: false; response: Response } {
	const origin = request.headers.get('origin');
	if (origin === null) {
		if (options.requireOrigin) return { ok: false, response: rejectedOriginResponse() };
		return { ok: true, headers: { Vary: 'Origin' } };
	}
	if (!allowedOrigins().has(origin)) return { ok: false, response: rejectedOriginResponse() };
	return {
		ok: true,
		headers: {
			'Access-Control-Allow-Origin': origin,
			'Access-Control-Allow-Methods': options.methods ?? 'POST, OPTIONS',
			'Access-Control-Allow-Headers': options.allowHeaders,
			...(options.exposeHeaders ? { 'Access-Control-Expose-Headers': options.exposeHeaders } : {}),
			'Access-Control-Max-Age': PREFLIGHT_MAX_AGE,
			Vary: 'Origin'
		}
	};
}

export function corsPreflight(request: Request, options: CorsOptions): Response {
	const cors = resolveCors(request, { ...options, requireOrigin: true });
	if (!cors.ok) return cors.response;
	return new Response(null, {
		status: 204,
		headers: { ...cors.headers, 'Cache-Control': 'no-store' }
	});
}
