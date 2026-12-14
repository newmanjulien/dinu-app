import type { StartupIdentity } from '$lib/data/startup/data';

/**
 * Tiny Frame-0 layout hint cookie (cookie only, no localStorage mirror).
 * Never establishes auth or access — only avoids Frame-0 nav/setup-prompt shift on `/contracts`.
 */
export const LAYOUT_HINT_COOKIE = 'dinu_layout_v1';
const MAX_COOKIE_CHARS = 512;
const MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

export type LayoutHint = Readonly<{
	role: 'admin' | 'rep';
	templateReady: boolean;
	setupIncomplete: boolean;
}>;

export function readLayoutHintCookie(
	raw: string | undefined,
	identity: StartupIdentity | null
): LayoutHint | null {
	if (!raw || !identity || raw.length > MAX_COOKIE_CHARS) return null;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object') return null;
		const row = parsed as Record<string, unknown>;
		if (
			row.v !== 1 ||
			row.u !== identity.userId ||
			row.s !== identity.sessionId ||
			(row.r !== 'admin' && row.r !== 'rep') ||
			typeof row.t !== 'boolean' ||
			typeof row.i !== 'boolean'
		)
			return null;
		return { role: row.r, templateReady: row.t, setupIncomplete: row.i };
	} catch {
		return null;
	}
}

export function writeLayoutHintCookie(identity: StartupIdentity, hint: LayoutHint) {
	if (typeof document === 'undefined') return;
	const encoded = encodeURIComponent(
		JSON.stringify({
			v: 1,
			u: identity.userId,
			s: identity.sessionId,
			r: hint.role,
			t: hint.templateReady,
			i: hint.setupIncomplete
		})
	);
	if (encoded.length > MAX_COOKIE_CHARS) return;
	const secure =
		typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
	document.cookie = `${LAYOUT_HINT_COOKIE}=${encoded}; Path=/; Max-Age=${MAX_AGE_SECONDS}; SameSite=Lax${secure}`;
}

export function clearLayoutHintCookie() {
	if (typeof document === 'undefined') return;
	const secure =
		typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
	document.cookie = `${LAYOUT_HINT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}
