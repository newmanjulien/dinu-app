import { createClerkClient } from '@clerk/backend';
import type { Cookies } from '@sveltejs/kit';
import { env as privateEnv } from '$env/dynamic/private';
import { env } from '$env/dynamic/public';
import { hasClerkAuthCookie, hasClerkHandshakeCookie } from '$lib/auth/clerk-cookies';

export type BuyerCredential =
	{ kind: 'anonymous' } | { kind: 'account'; token: string } | { kind: 'unknown' };

/** Presence is only a conservative hint; Convex verifies every supplied credential. */
async function resolveBuyerCredential(
	request: Request,
	cookies: Cookies,
	origin: string,
	acceptIngressBearer: boolean
): Promise<BuyerCredential> {
	const authorization = request.headers.get('authorization');
	if (authorization !== null && acceptIngressBearer) {
		return authorization.length <= 16_384 && /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/u.test(authorization)
			? { kind: 'account', token: authorization.slice(7) }
			: { kind: 'unknown' };
	}
	const url = new URL(request.url);
	const handshake =
		url.searchParams.has('__clerk_handshake') || url.searchParams.has('__clerk_handshake_nonce');
	const cookieEntries = cookies.getAll();
	const account = authorization !== null || hasClerkAuthCookie(cookieEntries);
	if (!handshake && !account) return { kind: 'anonymous' };
	const secretKey = privateEnv.CLERK_SECRET_KEY;
	const jwtKey = privateEnv.CLERK_JWT_KEY?.replace(/\\n/g, '\n');
	const publishableKey = env.PUBLIC_CLERK_PUBLISHABLE_KEY;
	if (!secretKey || !jwtKey || !publishableKey) return { kind: 'unknown' };
	// Handshake nonce resolution requires network calls without a request signal.
	if (handshake || hasClerkHandshakeCookie(cookieEntries) || request.signal.aborted)
		return { kind: 'unknown' };
	try {
		const clerk = createClerkClient({
			secretKey,
			publishableKey,
			jwtKey,
			telemetry: { disabled: true }
		});
		const state = await clerk.authenticateRequest(request, {
			authorizedParties: [origin],
			acceptsToken: 'session_token'
		});
		const token = state.isSignedIn ? state.token?.trim() : '';
		return !request.signal.aborted && token ? { kind: 'account', token } : { kind: 'unknown' };
	} catch {
		return { kind: 'unknown' };
	}
}

/** Ingress bearer tokens are verified by Convex after forwarding. */
export function buyerCredential(request: Request, cookies: Cookies, origin: string) {
	return resolveBuyerCredential(request, cookies, origin, true);
}

/** A page read accepts only an account session verified locally via CLERK_JWT_KEY. */
export function buyerPageCredential(request: Request, cookies: Cookies, origin: string) {
	return resolveBuyerCredential(request, cookies, origin, false);
}
