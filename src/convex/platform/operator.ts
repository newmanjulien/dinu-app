import { apiError } from './lib/apiErrors';
import { getConvexSize, v } from 'convex/values';
import type { SourceBlock } from '../../lib/document/source/source-model';
import { sourceBlock } from '../../lib/document/source/source-validators';
import { validatePlaybook } from '../../lib/playbook/audit';
import type { TemplateItem } from '../../lib/playbook/model';
import { playbookStructure } from '../../lib/playbook/structure';
import { encodeStructure } from '../../lib/playbook/structure-codec';
import { MAX_PLAYBOOK_ITEMS } from '../../lib/playbook/validation';
import type { Doc, Id } from '../_generated/dataModel';
import { internalMutation, internalQuery, type QueryCtx } from '../_generated/server';
import { requireCompany } from '../accounts/lib/auth';
import {
	templateSourceIntegrity,
	canonicalFingerprint,
	planTemplateSourceChunks,
	writeTemplateSourceChunks
} from '../templates/lib/sourceStorage';
import {
	businessItem,
	createAuthoringItem,
	historicalRevision,
	snapshotItem
} from '../playbook/lib/itemRevisions';
import { templateItem } from '../../lib/playbook/validators';
import { assertStorageCapacity, documentBytes } from './lib/storageCapacity';
import { templateRejected } from '../templates/lib/capacity';
import { revisionJsonBytes } from '../templates/lib/revisionCapacity';
import { templateReadCapacity } from '../templates/lib/versionPolicy';
import { currentPointer } from '../templates/lib/pointer';
import { saveTemplateVersion, readLiveSnapshot } from '../templates/lib/versionWrites';
import { activatePendingTemplate } from '../templates/lib/release';
import { currentPendingTemplate } from '../templates/setup';
import { pendingTemplateMetadata } from '../templates/lib/setupValidators';
import { setupBooking } from '../csm/lib/bookings';
import { bookingStatus } from '../csm/lib/bookingValidators';
import {
	provisionDemoAccount,
	provisionDemoArgs,
	provisionDemoResult
} from './lib/provision';

/** Trusted, company-scoped inspection; original bytes are never exposed by customer status. */
export const inspectPendingTemplate = internalQuery({
	args: { companyId: v.id('companies') },
	returns: v.object({
		companyId: v.id('companies'),
		releasedTemplateSourceId: v.union(v.id('templateSources'), v.null()),
		booking: v.union(
			v.null(),
			v.object({
				status: bookingStatus,
				bookingId: v.id('csmBookings'),
				calUid: v.union(v.string(), v.null())
			})
		),
		pending: v.union(
			v.null(),
			pendingTemplateMetadata.extend({
				fingerprint: v.string(),
				originalUrl: v.union(v.string(), v.null())
			})
		)
	}),
	handler: async (ctx, { companyId }) => {
		const company = await requireCompany(ctx, companyId);
		const [booking, source] = await Promise.all([
			setupBooking(ctx, company._id),
			currentPendingTemplate(ctx, company)
		]);
		return {
			companyId,
			releasedTemplateSourceId: company.templateSourceId ?? null,
			booking: booking
				? { status: booking.status, bookingId: booking._id, calUid: booking.calUid ?? null }
				: null,
			pending: source
				? {
						pendingTemplateSourceId: source._id,
						fingerprint: source.fingerprint,
						filename: source.filename,
						uploadedAt: source.uploadedAt,
						expiresAt: source.expiresAt,
						issues: source.issues,
						originalUrl: await ctx.storage.getUrl(source.originalFileId)
					}
				: null
		};
	}
});

/** Only internal/admin-tool access may release the exact inspected pending source. */
export const releasePendingTemplate = internalMutation({
	args: {
		companyId: v.id('companies'),
		pendingTemplateSourceId: v.id('templateSources'),
		expectedFingerprint: v.string()
	},
	returns: v.object({
		templateSourceId: v.id('templateSources'),
		versionId: v.id('templateVersions')
	}),
	handler: async (ctx, args) => ({
		templateSourceId: args.pendingTemplateSourceId,
		versionId: await activatePendingTemplate(ctx, args)
	})
});

const seedProjection = v.object({ blocks: v.array(sourceBlock), items: v.array(templateItem) });
const refuseOverwrite = () =>
	apiError(
		'CONFLICT',
		'This company already has template data or another import. Refusing to overwrite it.'
	);
const incomplete = () => apiError('VALIDATION', 'The active seed is incomplete.');
const measurementId = 'x'.repeat(32);

function digest(blocks: readonly SourceBlock[], items: readonly TemplateItem[]) {
	return canonicalFingerprint({ blocks, items });
}

function assertSeedResultCapacity(blocks: SourceBlock[], items: TemplateItem[]) {
	// The read-back API returns both live and historical business projections.
	if (getConvexSize({ blocks, items, snapshot: { blocks, items } }) > 16 * 1024 * 1024)
		throw templateRejected('The seed verification result exceeds supported size.');
}

/** Verify ordinary source, live heads and immutable snapshot before considering replay. */
async function activeSeed(
	ctx: QueryCtx,
	company: Doc<'companies'>,
	knownRevisions?: Doc<'playbookItemRevisions'>[]
) {
	const pointer = await currentPointer(ctx, company._id);
	if (!company.templateSourceId || !pointer) throw incomplete();
	const live = await readLiveSnapshot(ctx, company._id, pointer, company, knownRevisions);
	if (live.templateSource.source !== 'seed' || live.templateSource.state !== 'active')
		throw incomplete();
	if (!Number.isSafeInteger(live.templateSource.activatedAt) || live.templateSource.activatedAt < 0)
		throw incomplete();
	const version = await ctx.db.get('templateVersions', pointer.versionId);
	if (
		!version ||
		version.companyId !== company._id ||
		version.templateSourceId !== company.templateSourceId ||
		version.blockCount !== live.blocks.length ||
		version.itemCount !== live.items.length ||
		version.items.length !== live.items.length ||
		new Set(version.items.map((item) => item.itemId)).size !== live.items.length ||
		new Set(version.items.map((item) => item.revisionId)).size !== live.items.length ||
		!Number.isSafeInteger(version.updatedAt) ||
		version.updatedAt < 0
	)
		throw incomplete();
	// The source and every referenced body were read and verified once above. Reuse the
	// same transaction witnesses for reconciliation, including bootstrap's indexed scan.
	const revisions = live.revisions;
	const snapshot = {
		blocks: live.blocks,
		items: revisions.map((revision, index) =>
			historicalRevision(revision, version.items[index].itemId)
		)
	};
	for (const [index, item] of live.items.entries()) {
		const historical = snapshot.items[index];
		const manifest = version.items[index];
		if (
			item.companyId !== company._id ||
			!Number.isSafeInteger(item.contentRevision) ||
			item.contentRevision < 1 ||
			manifest.itemId !== item.id ||
			manifest.revisionId !== item.currentRevisionId ||
			manifest.audience !== item.audience ||
			historical.companyId !== company._id ||
			historical.id !== item.id ||
			historical.createdAt !== item.createdAt ||
			historical.contentRevision !== item.contentRevision ||
			canonicalFingerprint(historical) !== canonicalFingerprint(snapshotItem(item))
		)
			throw incomplete();
	}
	if (
		version.revisionBytes !== snapshot.items.reduce((sum, item) => sum + revisionJsonBytes(item), 0)
	)
		throw incomplete();
	templateReadCapacity(version, live.templateSource);
	const blocks = live.blocks;
	const items = live.items.map(businessItem);
	const versionItems = snapshot.items.map(businessItem);
	validatePlaybook(blocks, items);
	// Exact source and full historical business equality above make a second audit redundant.
	const projection = {
		blocks,
		items,
		snapshot: { blocks: snapshot.blocks, items: versionItems }
	};
	assertSeedResultCapacity(blocks, items);
	return {
		templateSource: live.templateSource,
		versionId: pointer.versionId,
		projection
	};
}

/** Canonical seed setup is one transaction; a lost response can only replay a complete seed. */
export const bootstrap = internalMutation({
	args: { companyId: v.id('companies'), ...seedProjection.fields },
	returns: v.object({
		templateSourceId: v.id('templateSources'),
		versionId: v.id('templateVersions')
	}),
	handler: async (ctx, { companyId, blocks, items }) => {
		const company = await requireCompany(ctx, companyId);
		// Bootstrap uses the same canonical content and geometry invariants as template saves.
		validatePlaybook(blocks, items);
		const bootstrapKey = digest(blocks, items);
		const [pointer, templateSources, heads, versions, revisions, chunks, receipts] =
			await Promise.all([
				currentPointer(ctx, companyId),
				ctx.db
					.query('templateSources')
					.withIndex('by_companyId_and_state', (q) => q.eq('companyId', companyId))
					.take(2),
				ctx.db
					.query('playbookItems')
					.withIndex('by_companyId_and_audience', (q) => q.eq('companyId', companyId))
					.take(1),
				ctx.db
					.query('templateVersions')
					.withIndex('by_companyId', (q) => q.eq('companyId', companyId))
					.take(2),
				ctx.db
					.query('playbookItemRevisions')
					.withIndex('by_companyId', (q) => q.eq('companyId', companyId))
					.take(Math.min(items.length, MAX_PLAYBOOK_ITEMS) + 1),
				ctx.db
					.query('templateSourceChunks')
					.withIndex('by_companyId_and_templateSourceId_and_order', (q) =>
						q.eq('companyId', companyId)
					)
					.take(1),
				ctx.db
					.query('operationReceipts')
					.withIndex('by_companyId_and_templateItem_renderKey', (q) =>
						q.eq('companyId', companyId).gte('templateItem.renderKey', '')
					)
					.take(1)
			]);
		if (
			company.templateSourceId ||
			pointer ||
			templateSources.length ||
			heads.length ||
			versions.length ||
			revisions.length ||
			chunks.length ||
			receipts.length
		) {
			// Read and validate current active data even when the caller supplied a different digest.
			let existing: Awaited<ReturnType<typeof activeSeed>>;
			try {
				existing = await activeSeed(ctx, company, revisions);
			} catch {
				throw refuseOverwrite();
			}
			if (
				templateSources.length !== 1 ||
				versions.length !== 1 ||
				receipts.length !== 0 ||
				revisions.length !== items.length ||
				revisions.some((contentRevision) => contentRevision.contentRevision !== 1) ||
				existing.templateSource.bootstrapKey !== bootstrapKey ||
				digest(existing.projection.blocks, existing.projection.items) !== bootstrapKey ||
				digest(existing.projection.snapshot.blocks, existing.projection.snapshot.items) !==
					bootstrapKey
			)
				throw refuseOverwrite();
			return { templateSourceId: existing.templateSource._id, versionId: existing.versionId };
		}

		// Reject a native read-back limit before creating a seed that cannot be verified.
		assertSeedResultCapacity(blocks, items);
		const templateSource = {
			companyId,
			source: 'seed' as const,
			state: 'active' as const,
			...templateSourceIntegrity(blocks),
			bootstrapKey,
			activatedAt: Date.now(),
			issues: [],
			blockCount: blocks.length,
			chunkCount: 0,
			chunkReadBytes: 0
		};
		// Plan the complete native envelope before allocating any seed data. Writers recheck
		// remaining capacity with actual IDs and wrappers after each allocation group.
		const plannedChunks = planTemplateSourceChunks({
			companyId,
			templateSourceId: measurementId as Id<'templateSources'>,
			blocks
		});
		const historical = items.map((item) => ({
			...item,
			companyId,
			id: measurementId as Id<'playbookItems'>,
			createdAt: templateSource.activatedAt,
			contentRevision: 1
		}));
		const revisionBytes = historical.reduce((sum, item) => sum + revisionJsonBytes(item), 0);
		const chunkBytes = plannedChunks.reduce((sum, chunk) => sum + documentBytes(chunk), 0);
		let itemBytes = 0;
		let revisionReadBytes = 0;
		let headReadBytes = 0;
		for (const item of historical) {
			const contentRevision = {
				companyId,
				itemCreatedAt: item.createdAt,
				contentRevision: 1,
				body: businessItem(item)
			};
			const packedHead = {
				companyId,
				createdAt: item.createdAt,
				audience: item.audience,
				contentRevision: 1,
				renderKey: 'x'.repeat(36),
				currentRevisionId: measurementId,
				structure: encodeStructure(playbookStructure(item))
			};
			itemBytes += documentBytes(packedHead) + documentBytes(contentRevision);
			revisionReadBytes += documentBytes(contentRevision);
			headReadBytes += documentBytes(packedHead);
		}
		const plannedVersion = {
			companyId,
			templateSourceId: measurementId as Id<'templateSources'>,
			mutability: 'mutable' as const,
			updatedAt: templateSource.activatedAt,
			blockCount: blocks.length,
			itemCount: items.length,
			revisionBytes,
			validation: { format: 0 as const, fingerprint: templateSource.fingerprint },
			authoringGeneration: 1,
			structuralGeneration: 1,
			items: items.map((item) => ({
				itemId: measurementId as Id<'playbookItems'>,
				revisionId: measurementId as Id<'playbookItemRevisions'>,
				audience: item.audience
			}))
		};
		const versionBytes = templateReadCapacity(plannedVersion, {
			...templateSource,
			chunkCount: plannedChunks.length,
			chunkReadBytes: chunkBytes,
			_id: measurementId as Id<'templateSources'>,
			_creationTime: 0
		});
		// Seed verification reads live heads as well as the frozen projection. Refuse
		// an unreadable seed before allocating it, even when the result itself fits.
		if (
			chunkBytes +
				revisionReadBytes +
				headReadBytes +
				versionBytes +
				documentBytes(templateSource) +
				65_536 >
			16 * 1024 * 1024
		)
			throw templateRejected('The seed verification read exceeds supported size.');
		await assertStorageCapacity(ctx, {
			documents: plannedChunks.length + items.length * 2 + 5,
			bytes: chunkBytes + itemBytes + documentBytes(templateSource) * 2 + versionBytes + 4096,
			queries: plannedChunks.length + items.length + 8,
			readDocuments: plannedChunks.length + items.length + 8,
			readBytes: revisionReadBytes + documentBytes(templateSource) * 2
		});
		const templateSourceId = await ctx.db.insert('templateSources', templateSource);
		const counters = await writeTemplateSourceChunks(ctx, { companyId, templateSourceId, blocks });
		await assertStorageCapacity(ctx, {
			documents: 1,
			bytes: documentBytes({ ...templateSource, ...counters })
		});
		await ctx.db.patch('templateSources', templateSourceId, counters);
		const savedTemplateSource = (await ctx.db.get('templateSources', templateSourceId))!;
		const liveItems: import('../../lib/playbook/structure').TemplateDetailRecord[] = [];
		for (const item of items)
			liveItems.push(await createAuthoringItem(ctx, { ...item, companyId }));
		const versionId = await saveTemplateVersion(
			ctx,
			companyId,
			{
				pointer: null,
				templateSource: savedTemplateSource,
				blocks,
				items: liveItems
			},
			company
		);
		return { templateSourceId, versionId };
	}
});

export const readSeed = internalQuery({
	args: { companyId: v.id('companies') },
	returns: seedProjection.extend({ snapshot: seedProjection }),
	handler: async (ctx, { companyId }) =>
		(await activeSeed(ctx, await requireCompany(ctx, companyId))).projection
});

/** Atomically provision a new demo account, template, playbook, contract, buyer link, and rep welcome thread. */
export const provisionDemo = internalMutation({
	args: provisionDemoArgs,
	returns: provisionDemoResult,
	handler: (ctx, args) => provisionDemoAccount(ctx, args)
});
