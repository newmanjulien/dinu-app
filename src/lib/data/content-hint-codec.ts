/** Content identifiers only. These untrusted hints never establish identity or access. */
export const CONTENT_HINT_COOKIE = 'dinu_content_v1';
export const CONTENT_HINT_COOKIE_LIMIT = 3000;
export const CONTENT_MANIFEST_LIMIT = 16 * 1024;
export const CONTENT_HINT_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
export type ContentHintStore = 'snapshots' | 'versions' | 'templateSources' | 'templateDetails';
export type ContentHint = readonly [store: ContentHintStore, key: string, expires: number];
export type ContentHintScope = Readonly<{
	id: string;
	revision: string;
	schema: number;
	records: readonly ContentHint[];
}>;
/** A request snapshot: no publication UUID, cookie envelope or credentials crosses the query API. */
export function contentRequestHints(scopes: readonly ContentHintScope[]) {
	return {
		now: Date.now(),
		scopes: scopes.map(({ id, schema, records }) => ({
			id,
			schema,
			records: records.map(([store, key, expires]) => ({ store, key, expires }))
		}))
	};
}
const stores = new Set(['snapshots', 'versions', 'templateSources', 'templateDetails']);
export const contentManifestKey = (databaseName: string) =>
	`dinu:content-manifest:v1:${encodeURIComponent(databaseName)}`;
export async function contentHintScope(databaseName: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(databaseName));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
function validHint(value: unknown): value is ContentHint {
	if (!Array.isArray(value) || value.length !== 3) return false;
	const [store, key, expires] = value;
	return (
		stores.has(store) &&
		typeof key === 'string' &&
		key.length > 0 &&
		key.length <= 1024 &&
		Number.isSafeInteger(expires) &&
		expires > Date.now() &&
		expires <= Date.now() + CONTENT_HINT_MAX_AGE
	);
}
function scope(value: unknown): ContentHintScope | undefined {
	if (!value || typeof value !== 'object') return;
	const row = value as ContentHintScope;
	if (
		Object.keys(row).length !== 4 ||
		typeof row.id !== 'string' ||
		!/^[a-f0-9]{64}$/.test(row.id) ||
		typeof row.revision !== 'string' ||
		!/^[a-f0-9-]{36}$/.test(row.revision) ||
		!Number.isSafeInteger(row.schema) ||
		row.schema < 1 ||
		!Array.isArray(row.records) ||
		row.records.length > 24
	)
		return;
	return {
		id: row.id,
		revision: row.revision,
		schema: row.schema,
		records: row.records.filter(validHint)
	};
}
export function readContentManifest(
	raw: string | null,
	schema: number
): ContentHintScope | undefined {
	if (
		!raw ||
		raw.length > CONTENT_MANIFEST_LIMIT ||
		new TextEncoder().encode(raw).byteLength > CONTENT_MANIFEST_LIMIT
	)
		return;
	try {
		const value = scope(JSON.parse(raw));
		return value?.schema === schema ? value : undefined;
	} catch {
		return;
	}
}
/** Cookies.get already decodes the cookie; malformed or oversized input is a miss. */
export function readContentHintCookie(raw: string | undefined): readonly ContentHintScope[] {
	if (!raw || raw.length > CONTENT_HINT_COOKIE_LIMIT) return [];
	try {
		if (encodeURIComponent(raw).length > CONTENT_HINT_COOKIE_LIMIT) return [];
		const value = JSON.parse(raw);
		if (value?.version !== 1 || !Array.isArray(value.scopes) || value.scopes.length > 3) return [];
		const scopes = value.scopes
			.map(scope)
			.filter((row: ContentHintScope | undefined): row is ContentHintScope => !!row);
		if (scopes.reduce((count: number, row: ContentHintScope) => count + row.records.length, 0) > 24)
			return [];
		return scopes;
	} catch {
		return [];
	}
}
export function writeContentHintCookie(input: readonly ContentHintScope[]): string | undefined {
	const scopes = input
		.slice(0, 3)
		.map((row) => ({ ...row, records: row.records.filter(validHint) }));
	while (scopes.length) {
		const raw = JSON.stringify({ version: 1, scopes });
		if (
			scopes.reduce((count, row) => count + row.records.length, 0) <= 24 &&
			encodeURIComponent(raw).length <= CONTENT_HINT_COOKIE_LIMIT
		)
			return raw;
		const last = scopes[scopes.length - 1];
		last.records.pop();
		if (!last.records.length) scopes.pop();
	}
}
