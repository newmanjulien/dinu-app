import { apiError } from '../../platform/lib/apiErrors';
import {
	SAVED_CONTENT_SCHEMA,
	savedContentDatabase,
	sourceContentKey
} from '../../../lib/data/content-addresses';
import { buildSourceIndex } from '../../../lib/document/source/source-index';
import type { ValidationSourceFacts } from '../../../lib/document/source/validation-source';
import { isRepItem } from '../../../lib/playbook/model';
import type { Doc, Id } from '../../_generated/dataModel';
import { env, type QueryCtx } from '../../_generated/server';
import { requireMembership } from '../../accounts/lib/auth';
import { contentRequestHints, contentWire, omitContent } from '../../platform/lib/contentOmission';
import { documentBytes } from '../../platform/lib/storageCapacity';
import { revisionReadBytes } from './revisionCapacity';
import { historicalRevision, type HistoricalItem } from '../../playbook/lib/itemRevisions';
import { readTemplateSourceMetadata, templateSourceBlocks } from './sourceStorage';
import { readValidationCertificate, readValidationFacts, validationCertified } from './validation';
import {
	templateGenerations,
	templateReadCapacity,
	type VersionReference,
	versionReferences
} from './versionPolicy';

export async function readVersion(
	ctx: QueryCtx,
	versionId: Id<'templateVersions'>,
	companyId: Id<'companies'>
) {
	return (await versionReader(ctx, versionId, companyId)).read();
}

export async function readSavedContentWire(
	reader: Awaited<ReturnType<typeof versionReader>>,
	access: Awaited<ReturnType<typeof requireMembership>>,
	hints?: import('convex/values').Infer<typeof contentRequestHints>
) {
	const identity = await reader.readIdentity();
	const omit = omitSavedSource(access, hints, identity.templateSourceFingerprint);
	const [blocks, items] = await Promise.all([omit ? null : reader.blocks(), reader.readItems()]);
	return contentWire(
		identity,
		{ blockCount: identity.blockCount, itemCount: identity.itemCount, items },
		blocks
	);
}

function omitSavedSource(
	access: Awaited<ReturnType<typeof requireMembership>>,
	hints: import('convex/values').Infer<typeof contentRequestHints>,
	fingerprint: string
) {
	return omitContent(
		hints,
		savedContentDatabase(env.CONVEX_CLOUD_URL, access.profile._id, access.membershipId),
		SAVED_CONTENT_SCHEMA,
		'snapshots',
		sourceContentKey(fingerprint)
	);
}

/** A live witness validates the complete source even when cached prose is omitted from transfer. */
export async function readObservedContentWire(
	reader: Awaited<ReturnType<typeof versionReader>>,
	access: Awaited<ReturnType<typeof requireMembership>>,
	hints?: import('convex/values').Infer<typeof contentRequestHints>
) {
	const wire = await readSavedContentWire(reader, access);
	return omitSavedSource(access, hints, wire.identity.templateSourceFingerprint)
		? { ...wire, blocks: null }
		: wire;
}

// Callers authorize the company or contract first. Validate the immutable parent
// once per transaction; use its counts for every complete read.
export function snapshotReader(
	ctx: QueryCtx,
	contract: Pick<Doc<'contracts'>, 'templateVersionId' | 'companyId'>
) {
	return versionReader(ctx, contract.templateVersionId, contract.companyId, true);
}

export async function versionReader(
	ctx: QueryCtx,
	versionId: Id<'templateVersions'>,
	companyId: Id<'companies'>,
	requireFrozen = false
) {
	const storedVersion = await ctx.db.get('templateVersions', versionId);
	if (!storedVersion || storedVersion.companyId !== companyId)
		throw apiError('UNAVAILABLE', 'This template version is unavailable.');
	if (requireFrozen && storedVersion.mutability !== 'frozen')
		throw apiError('VALIDATION', 'This template version has not been captured.');
	const version = storedVersion;
	const { blockCount, itemCount, templateSourceId } = version;
	const references = versionReferences(version);
	const resolved = new Map<Id<'playbookItems'>, Promise<HistoricalItem>>();
	function resolve(reference: VersionReference) {
		let result = resolved.get(reference.itemId);
		if (!result) {
			result = resolveVersionItem(ctx, version, reference);
			resolved.set(reference.itemId, result);
		}
		return result;
	}
	function item(id: Id<'playbookItems'>) {
		const reference = references.get(id);
		return reference ? resolve(reference) : Promise.resolve(null);
	}
	// INVARIANT: Keep both rep and buyer items on frozen contract snapshots.
	// ContractCommentsView.svelte reads buyer explanations directly from editor.snapshot.items
	// via isBuyerItem(item); stripping buyer items breaks the rep Comments tab.
	async function readItems() {
		const items: HistoricalItem[] = [];
		for (let offset = 0; offset < version.items.length; offset += 64)
			items.push(...(await Promise.all(version.items.slice(offset, offset + 64).map(resolve))));
		return items;
	}
	async function readItemsByIds(ids: readonly Id<'playbookItems'>[]) {
		const unique = [...new Set(ids)];
		const result: HistoricalItem[] = [];
		for (let offset = 0; offset < unique.length; offset += 64) {
			const rows = await Promise.all(unique.slice(offset, offset + 64).map(item));
			for (const row of rows) if (row) result.push(row);
		}
		return result;
	}
	async function readBuyerExplanations() {
		const refs = version.items.filter((ref) => ref.audience === 'buyer');
		const items: Extract<HistoricalItem, { audience: 'buyer' }>[] = [];
		for (let offset = 0; offset < refs.length; offset += 64) {
			const rows = await Promise.all(refs.slice(offset, offset + 64).map(resolve));
			for (const row of rows) if (row.audience === 'buyer') items.push(row);
		}
		return items;
	}
	async function blocks() {
		const result = await templateSourceBlocks(
			ctx,
			templateSourceId,
			companyId,
			await sourceMetadata()
		);
		if (result.length !== blockCount)
			throw apiError('VALIDATION', 'This template version is incomplete.');
		return result;
	}
	let sourcePromise: Promise<Doc<'templateSources'>> | undefined;
	function sourceMetadata() {
		return (sourcePromise ??= readTemplateSourceMetadata(ctx, templateSourceId, companyId));
	}
	let sourceFactsPromise: Promise<ValidationSourceFacts> | undefined;
	function readSourceFacts(): Promise<ValidationSourceFacts> {
		return (sourceFactsPromise ??= (async () => {
			const [templateSource, certificate] = await Promise.all([
				ctx.db.get('templateSources', templateSourceId),
				readValidationCertificate(ctx, companyId, templateSourceId)
			]);
			if (
				templateSource &&
				templateSource.companyId === companyId &&
				validationCertified(templateSource, certificate)
			) {
				return (await readValidationFacts(ctx, templateSource, certificate!)).index;
			}
			return buildSourceIndex(await blocks());
		})());
	}
	return {
		async readBytes() {
			const source = await sourceMetadata();
			templateReadCapacity(version, source);
			return (
				revisionReadBytes(version.revisionBytes, itemCount) +
				source.chunkReadBytes +
				documentBytes(version)
			);
		},
		/** No source chunks or item bodies are needed to identify this captured payload. */
		async readIdentity() {
			const source = await sourceMetadata();
			if (source.blockCount !== blockCount || source.fingerprint !== version.validation.fingerprint)
				throw apiError('VALIDATION', 'This template version is incomplete.');
			templateReadCapacity(version, source);
			const generations = templateGenerations(version);
			return {
				templateVersionId: version._id,
				templateSourceId,
				templateSourceFingerprint: source.fingerprint,
				versionAuthoringGeneration: generations.authoringGeneration,
				versionStructuralGeneration: generations.structuralGeneration,
				blockCount,
				itemCount,
				blocksJsonBytes: source.blocksJsonBytes
			};
		},
		blocks,
		readSourceFacts,
		item,
		readItems,
		readItemsByIds,
		readBuyerExplanations,
		async read() {
			const [snapshotBlocks, items] = await Promise.all([blocks(), readItems()]);
			return { blockCount, itemCount, blocks: snapshotBlocks, items };
		}
	};
}

/** Project only the active concession changes needed by effective-view and export wire payloads. */
export async function readAppliedOverlays(
	reader: Pick<Awaited<ReturnType<typeof versionReader>>, 'readItemsByIds'>,
	concessions: Readonly<Record<string, string>>
) {
	const appliedIds = Object.keys(concessions) as Id<'playbookItems'>[];
	const appliedItems = appliedIds.length > 0 ? await reader.readItemsByIds(appliedIds) : [];
	return appliedItems.flatMap((item) => {
		if (!isRepItem(item)) return [];
		const optionId = concessions[item.id];
		const concession = item.concessions.find((c) => c.id === optionId);
		if (!concession) return [];
		return [
			{
				itemId: item.id,
				trigger: item.trigger,
				concessions: [{ id: concession.id, changes: concession.changes }]
			}
		];
	});
}

async function resolveVersionItem(
	ctx: QueryCtx,
	version: Doc<'templateVersions'>,
	reference: VersionReference
): Promise<HistoricalItem> {
	const contentRevision = await ctx.db.get('playbookItemRevisions', reference.revisionId);
	if (
		!contentRevision ||
		contentRevision.companyId !== version.companyId ||
		contentRevision.body.audience !== reference.audience ||
		!Number.isSafeInteger(contentRevision.contentRevision) ||
		contentRevision.contentRevision < 1 ||
		!Number.isFinite(contentRevision.itemCreatedAt) ||
		contentRevision.itemCreatedAt < 0
	)
		throw apiError('VALIDATION', 'This template version is incomplete.');
	return historicalRevision(contentRevision, reference.itemId);
}
