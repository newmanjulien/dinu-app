import type { Cookies } from '@sveltejs/kit';

/**
 * Cross-subdomain UI presence hint shared with dinu.co.
 * Carries no PII and never establishes auth or access.
 */
export const SESSION_HINT_COOKIE = 'dinu_signed_in';
const MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const ROOT_DOMAIN = 'dinu.co';

export function sessionHintCookieDomain(hostname: string): string | undefined {
	const normalized = hostname.toLowerCase().replace(/\.+$/, '');
	return normalized === ROOT_DOMAIN || normalized.endsWith(`.${ROOT_DOMAIN}`)
		? `.${ROOT_DOMAIN}`
		: undefined;
}

export function setSessionHintCookie(cookies: Cookies, url: URL) {
	if (cookies.get(SESSION_HINT_COOKIE) === '1') return;
	const domain = sessionHintCookieDomain(url.hostname);
	cookies.set(SESSION_HINT_COOKIE, '1', {
		path: '/',
		maxAge: MAX_AGE_SECONDS,
		sameSite: 'lax',
		httpOnly: false,
		secure: url.protocol === 'https:',
		...(domain ? { domain } : {})
	});
}

export function clearSessionHintCookie(cookies: Cookies, url: URL) {
	if (cookies.get(SESSION_HINT_COOKIE) === undefined) return;
	const domain = sessionHintCookieDomain(url.hostname);
	cookies.delete(SESSION_HINT_COOKIE, {
		path: '/',
		sameSite: 'lax',
		httpOnly: false,
		secure: url.protocol === 'https:',
		...(domain ? { domain } : {})
	});
}

export function writeBrowserSessionHintCookie() {
	if (typeof document === 'undefined') return;
	const hostname = typeof location !== 'undefined' ? location.hostname : '';
	const domain = sessionHintCookieDomain(hostname);
	const domainAttr = domain ? `; Domain=${domain}` : '';
	const secure =
		typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
	document.cookie = `${SESSION_HINT_COOKIE}=1; Path=/; Max-Age=${MAX_AGE_SECONDS}; SameSite=Lax${domainAttr}${secure}`;
}

export function clearBrowserSessionHintCookie() {
	if (typeof document === 'undefined') return;
	const hostname = typeof location !== 'undefined' ? location.hostname : '';
	const domain = sessionHintCookieDomain(hostname);
	const secure =
		typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
	document.cookie = `${SESSION_HINT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
	if (domain) {
		document.cookie = `${SESSION_HINT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; Domain=${domain}${secure}`;
	}
}
