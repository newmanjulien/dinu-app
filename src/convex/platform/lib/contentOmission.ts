import { sha256 } from '@noble/hashes/sha2.js';
import { v, type Infer } from 'convex/values';
import { sourceBlock } from '../../../lib/document/source/source-validators';
import { frozenVersionIdentity, templateContent } from '../../templates/lib/validators';
import { canonicalFingerprint } from '../../templates/lib/sourceStorage';
import type { SourceBlock } from '../../../lib/document/source/source-model';

export const contentRequestHints = v.optional(
	v.object({
		now: v.number(),
		scopes: v.array(
			v.object({
				id: v.string(),
				schema: v.number(),
				records: v.array(v.object({ store: v.string(), key: v.string(), expires: v.number() }))
			})
		)
	})
);
export const immutableContentWire = <T extends ReturnType<typeof v.object>>(metadata: T) =>
	v.object({
		identity: frozenVersionIdentity,
		definitionFingerprint: v.string(),
		metadata,
		blocks: v.union(v.array(sourceBlock), v.null())
	});
export const savedContentWire = immutableContentWire(templateContent.omit('blocks'));

/** Only call after fresh authorization; a false hint can cause a miss, never access. */
export function omitContent(
	hints: Infer<typeof contentRequestHints>,
	database: string,
	schema: number,
	store: string,
	key: string
) {
	if (
		!hints ||
		!Number.isSafeInteger(hints.now) ||
		hints.scopes.length > 3 ||
		hints.scopes.reduce((n, scope) => n + scope.records.length, 0) > 24
	)
		return false;
	const scopeId = [...sha256(new TextEncoder().encode(database))]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('');
	return hints.scopes.some(
		(scope) =>
			scope.id === scopeId &&
			scope.schema === schema &&
			scope.records.some(
				(record) =>
					record.store === store &&
					record.key === key &&
					Number.isSafeInteger(record.expires) &&
					record.expires > hints.now &&
					record.expires <= hints.now + 7 * 24 * 60 * 60 * 1000
			)
	);
}

export function contentWire<T extends object>(
	identity: Infer<typeof frozenVersionIdentity>,
	metadata: T,
	blocks: SourceBlock[] | null
) {
	return {
		identity,
		metadata,
		blocks,
		definitionFingerprint: canonicalFingerprint({ identity, metadata })
	};
}
