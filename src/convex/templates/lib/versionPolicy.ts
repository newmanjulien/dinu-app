import { apiError } from '../../platform/lib/apiErrors';
import { MAX_DOCUMENT_BLOCKS, MAX_PLAYBOOK_ITEMS } from '../../../lib/playbook/validation';
import type { Doc } from '../../_generated/dataModel';
import { documentBytes } from '../../platform/lib/storageCapacity';
import { MAX_SNAPSHOT_BYTES, templateRejected } from './capacity';
import { headReadBytes, revisionReadBytes, snapshotJsonBytes } from './revisionCapacity';

export type TemplateVersionContent = Omit<
	Doc<'templateVersions'>,
	'_id' | '_creationTime' | 'mutability' | 'authoringGeneration' | 'structuralGeneration'
>;

function generation(value: number) {
	if (!Number.isSafeInteger(value) || value < 0)
		throw templateRejected('The authoring generation is invalid.');
	return value;
}

/** Manifest clocks own canonical state. */
export function templateGenerations(version: Doc<'templateVersions'> | null) {
	return {
		authoringGeneration: generation(version ? version.authoringGeneration : 0),
		structuralGeneration: generation(version ? version.structuralGeneration : 0)
	};
}

export function nextTemplateGenerations(
	version: Doc<'templateVersions'> | null,
	structuralChanged = true
) {
	const current = templateGenerations(version);
	return {
		authoringGeneration: generation(current.authoringGeneration + 1),
		structuralGeneration: generation(current.structuralGeneration + Number(structuralChanged))
	};
}

/** Complete native read/result envelope, independent of the mutation's remaining write budget. */
export function templateReadCapacity(
	version: TemplateVersionContent,
	templateSource: Doc<'templateSources'>
) {
	const versionBytes = documentBytes(version);
	if (
		!Number.isSafeInteger(version.itemCount) ||
		version.itemCount < 0 ||
		version.itemCount > MAX_PLAYBOOK_ITEMS ||
		!Number.isSafeInteger(version.revisionBytes) ||
		version.revisionBytes < 0 ||
		snapshotJsonBytes(templateSource.blocksJsonBytes, version.revisionBytes, version.itemCount) >
			MAX_SNAPSHOT_BYTES ||
		revisionReadBytes(version.revisionBytes, version.itemCount) +
			templateSource.chunkReadBytes +
			versionBytes +
			documentBytes(templateSource) +
			65_536 >
			16 * 1024 * 1024 ||
		// Revisions use individual gets; all chunks use one indexed query.
		version.itemCount + 3 + 64 > 4096 ||
		version.itemCount + templateSource.chunkCount + 2 + 64 > 32_000
	)
		throw templateRejected('Template snapshot exceeds supported read capacity.');
	// Conservative native revision bounds include mutable markers and system fields.
	// The 64 KiB reserve covers result fields and parent/access reads.
	return versionBytes;
}

/** Compact facts + all live heads + metadata, with room for changed head/body reads. */
export function authoringReadCapacity(
	version: TemplateVersionContent,
	templateSource: Doc<'templateSources'>,
	certificate: Doc<'templateSourceCertificates'> | null
) {
	if (!certificate) return;
	if (
		!Number.isSafeInteger(version.revisionBytes) ||
		version.revisionBytes < 0 ||
		// The complete native head bound also dominates the decoded structure result.
		headReadBytes(version.revisionBytes, version.itemCount) + 65_536 > 16 * 1024 * 1024 ||
		headReadBytes(version.revisionBytes, version.itemCount) +
			certificate.readBytes +
			documentBytes(certificate) +
			documentBytes(version) +
			documentBytes(templateSource) +
			2_100_000 >
			16 * 1024 * 1024 ||
		certificate.chunkCount + version.itemCount + 96 > 32_000
	)
		throw templateRejected('Template structure exceeds supported read capacity.');
}

export function isMutableTemplateVersion(version: Doc<'templateVersions'> | null) {
	return version?.mutability === 'mutable';
}

export type VersionReference = Doc<'templateVersions'>['items'][number];

export function versionReferences(version: Doc<'templateVersions'>) {
	const { blockCount, itemCount } = version;
	const references = new Map(version.items.map((item) => [item.itemId, item]));
	if (
		!Number.isSafeInteger(blockCount) ||
		blockCount < 1 ||
		blockCount > MAX_DOCUMENT_BLOCKS ||
		!Number.isSafeInteger(itemCount) ||
		itemCount < 0 ||
		itemCount > MAX_PLAYBOOK_ITEMS ||
		version.items.length !== itemCount ||
		references.size !== itemCount ||
		new Set(version.items.map((item) => item.revisionId)).size !== itemCount
	)
		throw apiError('VALIDATION', 'This template version is incomplete.');
	return references;
}

/** Database creation-order ties never define the business manifest order. */
export function orderedHeads(version: Doc<'templateVersions'>, heads: Doc<'playbookItems'>[]) {
	versionReferences(version);
	const byId = new Map(heads.map((head) => [head._id, head]));
	if (heads.length !== version.itemCount || byId.size !== heads.length)
		throw templateRejected('The saved rule revision is missing.');
	return version.items.map((reference) => {
		const head = byId.get(reference.itemId);
		if (
			!head ||
			head.companyId !== version.companyId ||
			head.audience !== reference.audience ||
			head.currentRevisionId !== reference.revisionId
		)
			throw templateRejected('The saved rule revision is missing.');
		return head;
	});
}

export function orderedAudienceHeads(
	version: Doc<'templateVersions'>,
	audience: Doc<'playbookItems'>['audience'],
	heads: Doc<'playbookItems'>[]
) {
	versionReferences(version);
	const expected = version.items.filter((reference) => reference.audience === audience);
	const byId = new Map(heads.map((head) => [head._id, head]));
	if (heads.length !== expected.length || byId.size !== heads.length)
		throw templateRejected('The saved rule revision is missing.');
	return expected.map((reference) => {
		const head = byId.get(reference.itemId);
		if (
			!head ||
			head.companyId !== version.companyId ||
			head.audience !== audience ||
			head.currentRevisionId !== reference.revisionId
		)
			throw templateRejected('The saved rule revision is missing.');
		return head;
	});
}
