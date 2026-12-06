import { randomBytes } from 'node:crypto';
import type { Cookies } from '@sveltejs/kit';
import { validBuyerToken } from '$lib/buyer/tracking';

const BUYER_COOKIE = 'dinu_buyer';
const BUYER_MAX_AGE = 180 * 24 * 60 * 60;

const HUBSPOT_OAUTH_COOKIE = 'hubspot_oauth';
const HUBSPOT_OAUTH_PATH = '/api/hubspot/callback';
const HUBSPOT_OAUTH_MAX_AGE = 600;

export type HubSpotOAuthPurpose = 'base' | 'quotes';

function serverCookieOptions(secure: boolean, path: string, maxAge: number) {
	return {
		path,
		httpOnly: true,
		secure,
		sameSite: 'lax' as const,
		maxAge
	};
}

export function readBuyerCookie(cookies: Cookies): string | null {
	const value = cookies.get(BUYER_COOKIE);
	return value && validBuyerToken(value) ? value : null;
}

export function ensureBuyerCookie(cookies: Cookies, secure: boolean): string {
	const existing = readBuyerCookie(cookies);
	if (existing) return existing;
	const token = randomBytes(32).toString('base64url');
	cookies.set(BUYER_COOKIE, token, serverCookieOptions(secure, '/', BUYER_MAX_AGE));
	return token;
}

export function setHubSpotOAuthCookie(
	cookies: Cookies,
	purpose: HubSpotOAuthPurpose,
	state: string,
	secure: boolean
) {
	cookies.set(
		HUBSPOT_OAUTH_COOKIE,
		`${purpose}:${state}`,
		serverCookieOptions(secure, HUBSPOT_OAUTH_PATH, HUBSPOT_OAUTH_MAX_AGE)
	);
}

export function matchHubSpotOAuthCookie(
	cookies: Cookies,
	state: string | null
): HubSpotOAuthPurpose | null {
	if (!state) return null;
	const value = cookies.get(HUBSPOT_OAUTH_COOKIE);
	if (value === `quotes:${state}`) return 'quotes';
	if (value === `base:${state}`) return 'base';
	return null;
}
