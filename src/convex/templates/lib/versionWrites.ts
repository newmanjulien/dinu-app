import type { SourceBlock } from '../../../lib/document/source/source-model';
import { VALIDATION_CODEC_VERSION } from '../../../lib/document/source/validation-codec';
import { validatePlaybook } from '../../../lib/playbook/audit';
import type { TemplateDetailRecord } from '../../../lib/playbook/structure';
import {
	MAX_DOCUMENT_BLOCKS,
	MAX_PLAYBOOK_ITEMS,
	PlaybookValidationError
} from '../../../lib/playbook/validation';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import { type MutationCtx, type QueryCtx } from '../../_generated/server';
import { assertStorageCapacity, documentBytes } from '../../platform/lib/storageCapacity';
import { businessItem, hydrateHead } from '../../playbook/lib/itemRevisions';
import { templateRejected } from './capacity';
import { revisionJsonBytes } from './revisionCapacity';
import { currentPointer } from './pointer';
import { canonicalFingerprint, readTemplateSource } from './sourceStorage';
import { readValidationCertificate, validationCertified } from './validation';
import {
	type TemplateVersionContent,
	authoringReadCapacity,
	nextTemplateGenerations,
	orderedHeads,
	templateGenerations,
	templateReadCapacity,
	versionReferences
} from './versionPolicy';

export type LiveSnapshot = {
	pointer: Doc<'currentTemplate'> | null;
	templateSource: Doc<'templateSources'>;
	blocks: SourceBlock[];
	items: TemplateDetailRecord[];
};

export async function readLiveSnapshot(
	ctx: QueryCtx,
	companyId: Id<'companies'>,
	knownPointer?: Doc<'currentTemplate'> | null,
	knownCompany?: Doc<'companies'>,
	knownRevisions?: Doc<'playbookItemRevisions'>[]
): Promise<LiveSnapshot & { revisions: Doc<'playbookItemRevisions'>[] }> {
	const pointer = knownPointer === undefined ? await currentPointer(ctx, companyId) : knownPointer;
	const company = knownCompany ?? (await ctx.db.get('companies', companyId));
	if (!pointer || pointer.companyId !== companyId || !company?.templateSourceId)
		throw templateRejected('The template is not available.');
	const [source, items, version] = await Promise.all([
		readTemplateSource(ctx, company.templateSourceId, companyId),
		ctx.db
			.query('playbookItems')
			.withIndex('by_companyId_and_audience', (q) => q.eq('companyId', companyId))
			.take(MAX_PLAYBOOK_ITEMS + 1),
		ctx.db.get('templateVersions', pointer.versionId)
	]);
	const records = source.blocks;
	if (!records.length) throw templateRejected('The template is not available.');
	if (records.length > MAX_DOCUMENT_BLOCKS || items.length > MAX_PLAYBOOK_ITEMS)
		throw templateRejected('Template exceeds supported size.');
	if (
		!version ||
		version.companyId !== companyId ||
		version.templateSourceId !== source.templateSource._id
	)
		throw templateRejected('The template version is missing.');
	templateReadCapacity(version, source.templateSource);
	const ordered = orderedHeads(version, items);
	const known =
		knownRevisions && new Map(knownRevisions.map((revision) => [revision._id, revision]));
	const revisions: Doc<'playbookItemRevisions'>[] = [];
	const hydrated: TemplateDetailRecord[] = [];
	for (let offset = 0; offset < ordered.length; offset += 64) {
		const heads = ordered.slice(offset, offset + 64);
		const rows = await Promise.all(
			heads.map((head) =>
				known
					? (known.get(head.currentRevisionId) ?? null)
					: ctx.db.get('playbookItemRevisions', head.currentRevisionId)
			)
		);
		for (const [index, head] of heads.entries()) {
			hydrated.push(await hydrateHead(ctx, head, rows[index]));
			revisions.push(rows[index]!);
		}
	}
	return {
		pointer,
		templateSource: source.templateSource,
		blocks: records,
		items: hydrated,
		revisions
	};
}

async function snapshotCapacity(ctx: MutationCtx, captured: LiveSnapshot) {
	const { blocks, items } = captured;
	if (!blocks.length || blocks.length > MAX_DOCUMENT_BLOCKS || items.length > MAX_PLAYBOOK_ITEMS)
		throw templateRejected('Template snapshot exceeds supported size.');
	const revisionBytes = items.reduce((sum, item) => sum + revisionJsonBytes(item), 0);
	// Initial/bulk saves have no prior proof. Verify each referenced stored body.
	for (let offset = 0; offset < items.length; offset += 64) {
		const batch = items.slice(offset, offset + 64);
		await assertStorageCapacity(ctx, { queries: batch.length, readDocuments: batch.length });
		const revisions = await Promise.all(
			batch.map((item) => ctx.db.get('playbookItemRevisions', item.currentRevisionId))
		);
		for (let index = 0; index < batch.length; index++) {
			const item = batch[index];
			const revision = revisions[index];
			if (
				!revision ||
				revision.companyId !== item.companyId ||
				revision.contentRevision !== item.contentRevision ||
				revision.itemCreatedAt !== item._creationTime ||
				canonicalFingerprint(businessItem(revision.body)) !==
					canonicalFingerprint(businessItem(item))
			)
				throw templateRejected('The saved rule revision is missing.');
		}
		await assertStorageCapacity(ctx, {});
	}
	return { revisionBytes };
}

/** Saves the required version atomically with the caller's authoring change. */
export async function saveTemplateVersion(
	ctx: MutationCtx,
	companyId: Id<'companies'>,
	captured: LiveSnapshot,
	knownCompany?: Doc<'companies'>
): Promise<Id<'templateVersions'>> {
	const pointer = captured.pointer;
	const templateSourceId = captured.templateSource._id;
	const company = knownCompany ?? (await ctx.db.get('companies', companyId));
	if (
		!company ||
		company._id !== companyId ||
		(pointer !== null && pointer.companyId !== companyId) ||
		captured.templateSource.companyId !== companyId ||
		captured.templateSource.state !== 'active' ||
		(company.templateSourceId !== undefined && company.templateSourceId !== templateSourceId)
	)
		throw templateRejected('The template is not available.');
	const capacity = await snapshotCapacity(ctx, captured);
	try {
		validatePlaybook(captured.blocks, captured.items.map(businessItem));
	} catch (error) {
		if (error instanceof PlaybookValidationError) throw templateRejected(error.message);
		throw error;
	}
	if (
		captured.items.some((item) => item.companyId !== companyId) ||
		new Set(captured.items.map((item) => item._id)).size !== captured.items.length ||
		new Set(captured.items.map((item) => item.currentRevisionId)).size !== captured.items.length
	)
		throw templateRejected('The saved rule revision is missing.');
	const certificate = await readValidationCertificate(ctx, companyId, templateSourceId);
	const certified = validationCertified(captured.templateSource, certificate);
	const version: TemplateVersionContent = {
		companyId,
		updatedAt: Date.now(),
		blockCount: captured.blocks.length,
		itemCount: captured.items.length,
		...capacity,
		validation: {
			format: certified ? VALIDATION_CODEC_VERSION : 0,
			fingerprint: captured.templateSource.fingerprint
		},
		templateSourceId,
		items: captured.items.map((item) => ({
			itemId: item._id,
			revisionId: item.currentRevisionId,
			audience: item.audience
		}))
	};
	const versionId = await writeTemplateVersion(
		ctx,
		pointer,
		captured.templateSource,
		version,
		true,
		certificate
	);
	if (!certified)
		await ctx.scheduler.runAfter(0, internal.templates.authoringValidation.certify, {
			companyId,
			versionId
		});
	const hasRepInstructions = captured.items.some((item) => item.audience === 'rep');
	if (company.templateSourceId && company.hasRepInstructions !== hasRepInstructions)
		await ctx.db.patch('companies', companyId, { hasRepInstructions });
	if (!company.templateSourceId) {
		await assertStorageCapacity(ctx, {
			documents: 1,
			bytes: documentBytes({ ...company, templateSourceId, hasRepInstructions })
		});
		await ctx.db.patch('companies', companyId, {
			templateSourceId,
			hasRepInstructions
		});
	}
	return versionId;
}

export async function writeTemplateVersion(
	ctx: MutationCtx,
	pointer: Doc<'currentTemplate'> | null,
	templateSource: Doc<'templateSources'>,
	version: TemplateVersionContent,
	structuralChanged = true,
	knownCertificate?: Doc<'templateSourceCertificates'> | null,
	knownCurrent?: Doc<'templateVersions'>
) {
	const certificate =
		knownCertificate === undefined
			? await readValidationCertificate(ctx, templateSource.companyId, templateSource._id)
			: knownCertificate;
	const current =
		knownCurrent ?? (pointer ? await ctx.db.get('templateVersions', pointer.versionId) : null);
	if (
		templateSource.companyId !== version.companyId ||
		templateSource._id !== version.templateSourceId ||
		(pointer &&
			(pointer.companyId !== version.companyId ||
				!current ||
				current.companyId !== version.companyId ||
				current.templateSourceId !== templateSource._id))
	)
		throw templateRejected('The template is not available.');
	const { authoringGeneration, structuralGeneration } = nextTemplateGenerations(
		current,
		structuralChanged
	);
	const stored = {
		...version,
		authoringGeneration,
		structuralGeneration,
		validation: validationCertified(templateSource, certificate)
			? ({ format: VALIDATION_CODEC_VERSION, fingerprint: templateSource.fingerprint } as const)
			: version.validation,
		mutability: 'mutable' as const
	};
	authoringReadCapacity(stored, templateSource, certificate);
	const bytes = templateReadCapacity(stored, templateSource);
	await assertStorageCapacity(ctx, { documents: 1, bytes });
	// Mutable versions have no captured contracts. First capture freezes them;
	// replacing a mutable version preserves its ID and current pointer.
	if (pointer && current?.mutability === 'mutable') {
		await ctx.db.replace('templateVersions', current._id, stored);
		return current._id;
	}
	const versionId = await ctx.db.insert('templateVersions', stored);
	const nextPointer = { companyId: version.companyId, versionId };
	await assertStorageCapacity(ctx, { documents: 1, bytes: documentBytes(nextPointer) });
	if (pointer) await ctx.db.replace('currentTemplate', pointer._id, nextPointer);
	else await ctx.db.insert('currentTemplate', nextPointer);
	return versionId;
}

/** Audited metadata, independent of template source prose and unrelated item bodies. */
export async function readAuthoringVersion(
	ctx: QueryCtx,
	company: Doc<'companies'>,
	current?: TemplateDetailRecord
) {
	const pointer = await currentPointer(ctx, company._id);
	if (!pointer || !company.templateSourceId)
		throw templateRejected('The template is not available.');
	const [version, templateSource, certificate] = await Promise.all([
		ctx.db.get('templateVersions', pointer.versionId),
		ctx.db.get('templateSources', company.templateSourceId),
		readValidationCertificate(ctx, company._id, company.templateSourceId)
	]);
	if (
		!version ||
		version.companyId !== company._id ||
		version.templateSourceId !== company.templateSourceId ||
		!templateSource ||
		templateSource.companyId !== company._id ||
		templateSource.state !== 'active' ||
		templateSource.blockCount !== version.blockCount
	)
		throw templateRejected('The template is not available.');
	templateGenerations(version);
	if (!validationCertified(templateSource, certificate, version))
		throw templateRejected('The template needs authoring certification.');
	const references = versionReferences(version);
	if (current && references.get(current._id)?.revisionId !== current.currentRevisionId)
		throw templateRejected('The saved rule revision is missing.');
	return { pointer, version, templateSource, certificate: certificate! };
}

/** The ordered unchanged manifest remains certified; only the changed body contributes a delta. */
export async function saveChangedVersion(
	ctx: MutationCtx,
	captured: Awaited<ReturnType<typeof readAuthoringVersion>>,
	previous: TemplateDetailRecord | null,
	next: TemplateDetailRecord | null,
	structuralChanged: boolean
) {
	const { pointer, version, templateSource } = captured;
	const id = previous?._id ?? next?._id;
	const references = versionReferences(version);
	if (
		!id ||
		(previous && next && previous._id !== next._id) ||
		(previous
			? references.get(id)?.revisionId !== previous.currentRevisionId
			: references.has(id)) ||
		[next, previous].some((item) => item && item.companyId !== version.companyId)
	)
		throw templateRejected('The saved rule revision is missing.');
	const items = previous
		? version.items.flatMap((reference) =>
				reference.itemId === id
					? next
						? [{ itemId: id, revisionId: next.currentRevisionId, audience: next.audience }]
						: []
					: [reference]
			)
		: [
				...version.items,
				{ itemId: id, revisionId: next!.currentRevisionId, audience: next!.audience }
			];
	return writeTemplateVersion(
		ctx,
		pointer,
		templateSource,
		{
			companyId: version.companyId,
			templateSourceId: version.templateSourceId,
			updatedAt: Date.now(),
			blockCount: version.blockCount,
			itemCount: items.length,
			revisionBytes:
				version.revisionBytes +
				(next ? revisionJsonBytes(next) : 0) -
				(previous ? revisionJsonBytes(previous) : 0),
			validation: {
				format: VALIDATION_CODEC_VERSION,
				fingerprint: templateSource.fingerprint
			},
			items
		},
		structuralChanged,
		captured.certificate,
		captured.version
	);
}
