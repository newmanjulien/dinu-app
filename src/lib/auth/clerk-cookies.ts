type CookieEntry = { name: string; value: string };

const ACTIVE_COOKIE = /^(?:__session(?:_[^=;]+)?|__refresh(?:_[^=;]+)?|__clerk_handshake[^=;]*)$/u;
const CLIENT_UAT_COOKIE = /^__client_uat(?:_[^=;]+)?$/u;
const HANDSHAKE_COOKIE = /^__clerk_handshake/u;

function parseDocumentCookies(cookieHeader: string): CookieEntry[] {
	if (!cookieHeader) return [];
	const entries: CookieEntry[] = [];
	for (const part of cookieHeader.split(';')) {
		const trimmed = part.trim();
		if (!trimmed) continue;
		const separator = trimmed.indexOf('=');
		if (separator <= 0) continue;
		entries.push({
			name: trimmed.slice(0, separator).trim(),
			value: trimmed.slice(separator + 1).trim()
		});
	}
	return entries;
}

/** True when Clerk session or refresh artifacts indicate a possibly active account session. */
export function hasClerkAuthCookie(entries: readonly CookieEntry[]): boolean {
	return entries.some(
		({ name, value }) =>
			ACTIVE_COOKIE.test(name) || (CLIENT_UAT_COOKIE.test(name) && value !== '' && value !== '0')
	);
}

/** Browser-side check on document.cookie; ignores Clerk's signed-out __client_uat=0 marker. */
export function hasClerkBrowserCookie(cookieHeader: string): boolean {
	return hasClerkAuthCookie(parseDocumentCookies(cookieHeader));
}

export function hasClerkHandshakeCookie(entries: readonly CookieEntry[]): boolean {
	return entries.some(({ name }) => HANDSHAKE_COOKIE.test(name));
}
