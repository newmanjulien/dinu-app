import { browser } from '$app/environment';
import {
	CONTENT_HINT_COOKIE,
	CONTENT_MANIFEST_LIMIT,
	contentManifestKey,
	contentHintScope,
	readContentHintCookie,
	writeContentHintCookie,
	type ContentHintScope
} from './content-hint-codec';

function cookieScopes() {
	const prefix = `${CONTENT_HINT_COOKIE}=`;
	const raw = document.cookie
		.split(';')
		.map((part) => part.trim())
		.find((part) => part.startsWith(prefix));
	try {
		return readContentHintCookie(raw ? decodeURIComponent(raw.slice(prefix.length)) : undefined);
	} catch {
		return [];
	}
}
function writeCookie(scopes: readonly ContentHintScope[]) {
	const raw = writeContentHintCookie(scopes);
	document.cookie = `${CONTENT_HINT_COOKIE}=${raw ? encodeURIComponent(raw) : ''}; Path=/; SameSite=Lax; Max-Age=${raw ? 7 * 24 * 60 * 60 : 0}${location.protocol === 'https:' ? '; Secure' : ''}`;
}
function removeScope(id: string, revision?: string) {
	try {
		writeCookie(
			cookieScopes().filter(
				(row) => row.id !== id || (revision !== undefined && row.revision !== revision)
			)
		);
	} catch {
		/* Optional. */
	}
}
function withdrawScope(id: string, revision: string | undefined) {
	try {
		revision ??= cookieScopes().find((row) => row.id === id)?.revision;
	} catch {
		/* Optional. */
	}
	removeScope(id);
	// Repair a concurrent update from another database scope after synchronous clearing.
	try {
		if (revision)
			void navigator.locks
				.request('dinu:content-cookie:v1', () => removeScope(id, revision))
				.catch(() => {});
	} catch {
		/* Optional coordination may be unavailable. */
	}
}
/** Synchronous withdrawal uses the address recorded before cookie publication. */
export function clearContentHints(databaseName: string) {
	if (!browser) return;
	let id: string | undefined;
	let revision: string | undefined;
	try {
		const raw = localStorage.getItem(contentManifestKey(databaseName));
		if (raw && raw.length <= CONTENT_MANIFEST_LIMIT) {
			const value = JSON.parse(raw);
			if (typeof value?.id === 'string' && /^[a-f0-9]{64}$/.test(value.id)) id = value.id;
			if (typeof value?.revision === 'string' && /^[a-f0-9-]{36}$/.test(value.revision))
				revision = value.revision;
		}
	} catch {
		/* Corrupt metadata still must be removed. */
	}
	try {
		localStorage.removeItem(contentManifestKey(databaseName));
	} catch {
		/* Optional. */
	}
	if (id) withdrawScope(id, revision);
	else {
		// Capture the cookie now; late hashing cannot remove a fresh publication.
		let captured: readonly ContentHintScope[];
		try {
			captured = cookieScopes();
		} catch {
			captured = [];
		}
		void contentHintScope(databaseName)
			.then((scopeId) => {
				const previous = captured.find((row) => row.id === scopeId);
				if (previous) {
					removeScope(scopeId, previous.revision);
					try {
						void navigator.locks
							.request('dinu:content-cookie:v1', () => removeScope(scopeId, previous.revision))
							.catch(() => {});
					} catch {
						/* Optional. */
					}
				}
			})
			.catch(() => {});
	}
}
/** Call under the database metadata lock; this lock bounds cross-scope cookie updates. */
export async function publishContentHints(
	databaseName: string,
	row: ContentHintScope,
	current: () => boolean,
	signal: AbortSignal
) {
	await navigator.locks.request('dinu:content-cookie:v1', { signal }, () => {
		if (!current()) return;
		const others = cookieScopes().filter((scope) => scope.id !== row.id);
		const raw = JSON.stringify(row);
		if (
			raw.length > CONTENT_MANIFEST_LIMIT ||
			new TextEncoder().encode(raw).byteLength > CONTENT_MANIFEST_LIMIT
		)
			throw new Error('Content manifest exceeds its metadata limit.');
		// A cookie is never published before its removable local address exists.
		localStorage.setItem(contentManifestKey(databaseName), raw);
		writeCookie(row.records.length ? [row, ...others] : others);
	});
}
