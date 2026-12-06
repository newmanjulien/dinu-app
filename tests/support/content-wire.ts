import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { Id } from '../../src/convex/_generated/dataModel';
import { canonicalJson } from '../../src/lib/utils/canonical-json';
import {
	materializeContent,
	type FrozenContentIdentity,
	type ImmutableContentWire
} from '../../src/lib/document/source/content-wire';
import type { SourceBlock } from '../../src/lib/document/source/source-model';
import { jsonUtf8Bytes } from '../../src/lib/utils/json-bytes';

// Synthetic backend delivery for existing cases; use the real canonical wire hashes.
export function fixtureContentWire<T extends { blocks: SourceBlock[] }>(
	content: T,
	templateVersionId: Id<'templateVersions'>,
	facts: Partial<FrozenContentIdentity> = {}
): ImmutableContentWire<T> {
	const { blocks, ...metadata } = content;
	const fingerprint = (value: unknown) => bytesToHex(sha256(utf8ToBytes(canonicalJson(value))));
	const identity: FrozenContentIdentity = {
		templateVersionId,
		templateSourceId: 'synthetic-source' as Id<'templateSources'>,
		templateSourceFingerprint: fingerprint(blocks),
		versionAuthoringGeneration: 0,
		versionStructuralGeneration: 0,
		blockCount: blocks.length,
		itemCount: 'items' in content && Array.isArray(content.items) ? content.items.length : 0,
		blocksJsonBytes: jsonUtf8Bytes(blocks),
		...facts
	};
	return { identity, definitionFingerprint: fingerprint({ identity, metadata }), metadata, blocks };
}

export async function fixtureContent<T extends { blocks: SourceBlock[] }>(
	wire: ImmutableContentWire<T>
): Promise<T> {
	const content = await materializeContent<T>(wire);
	if (!content) throw new Error('Expected valid full fixture content.');
	return content;
}
