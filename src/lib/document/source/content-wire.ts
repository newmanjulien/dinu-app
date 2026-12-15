import type { Infer } from 'convex/values';
import type { frozenVersionIdentity } from '../../../convex/templates/lib/validators';
import type { SourceBlock } from './source-model';
import { canonicalJson } from '../../utils/canonical-json';
import {
	immutableDocumentSource,
	immutableDocumentSourceAsync,
	immutablePlainData,
	sha256Hex
} from './immutable-source';

export type FrozenContentIdentity = Infer<typeof frozenVersionIdentity>;
export type ImmutableContentWire<T extends { blocks: SourceBlock[] }> = {
	identity: FrozenContentIdentity;
	definitionFingerprint: string;
	metadata: Omit<T, 'blocks'>;
	blocks: SourceBlock[] | null;
};

export function sameFrozenContentIdentity(
	expected: FrozenContentIdentity,
	actual: FrozenContentIdentity
) {
	return [
		'templateVersionId',
		'templateSourceId',
		'templateSourceFingerprint',
		'versionAuthoringGeneration',
		'versionStructuralGeneration',
		'blockCount',
		'itemCount',
		'blocksJsonBytes'
	].every(
		(key) =>
			expected[key as keyof FrozenContentIdentity] === actual[key as keyof FrozenContentIdentity]
	);
}

/** Uses exactly the backend's canonical plain-data encoding, never a persisted prose key. */
export async function contentFingerprint(value: unknown) {
	return sha256Hex(canonicalJson(value));
}

export async function sourceFingerprint(blocks: readonly SourceBlock[]) {
	return (await immutableDocumentSourceAsync(blocks)).identity;
}

export async function materializeContent<T extends { blocks: SourceBlock[] }>(
	wire: ImmutableContentWire<T>,
	blocks: SourceBlock[] | undefined = wire.blocks ?? undefined,
	options?: { certified?: boolean }
): Promise<T | undefined> {
	if (!blocks || blocks.length !== wire.identity.blockCount) return;
	if (options?.certified) {
		const source = immutableDocumentSource(blocks, {
			fingerprint: wire.identity.templateSourceFingerprint,
			jsonBytes: wire.identity.blocksJsonBytes
		});
		return { ...wire.metadata, blocks: source.blocks as SourceBlock[] } as T;
	}
	const metadata = immutablePlainData(wire.metadata);
	const [source, definitionHash] = await Promise.all([
		immutableDocumentSourceAsync(blocks),
		contentFingerprint({ identity: wire.identity, metadata })
	]);
	if (
		definitionHash !== wire.definitionFingerprint ||
		source.identity !== wire.identity.templateSourceFingerprint
	)
		return;
	return { ...metadata, blocks: source.blocks as SourceBlock[] } as T;
}
