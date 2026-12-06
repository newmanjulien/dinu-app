import type { SourceBlock } from '../../../lib/document/source/source-model';
import type { Doc, Id } from '../../_generated/dataModel';
import { type MutationCtx } from '../../_generated/server';
import { requireCompany } from '../../accounts/lib/auth';
import { patchCompanySetup } from '../../accounts/lib/setup';
import { setupBooking } from '../../csm/lib/bookings';
import { assertStorageCapacity, documentBytes } from '../../platform/lib/storageCapacity';
import { templateRejected } from './capacity';
import { currentPointer } from './pointer';
import { readTemplateSource, TemplateSourceFingerprintError } from './sourceStorage';
import { saveTemplateVersion } from './versionWrites';

/** Trusted release reuses the canonical version/bootstrap path in one transaction. */
export async function activatePendingTemplate(
	ctx: MutationCtx,
	args: {
		companyId: Id<'companies'>;
		pendingTemplateSourceId: Id<'templateSources'>;
		expectedFingerprint: string;
	}
): Promise<Id<'templateVersions'>> {
	const { companyId, pendingTemplateSourceId, expectedFingerprint } = args;
	const company = await requireCompany(ctx, companyId);
	const templateSource = await ctx.db.get('templateSources', pendingTemplateSourceId);
	if (
		!templateSource ||
		templateSource.companyId !== companyId ||
		templateSource.source !== 'docx' ||
		templateSource.fingerprint !== expectedFingerprint ||
		templateSource.state === 'deleting'
	)
		throw templateRejected(
			'This exact pending upload is unavailable or has changed. Inspect it again.'
		);
	const pointer = await currentPointer(ctx, companyId);
	// Lost-response replay precedes booking admission: later cancellation cannot undo a release.
	if (
		company.templateSourceId === templateSource._id &&
		templateSource.state === 'active' &&
		pointer
	) {
		const version = await ctx.db.get('templateVersions', pointer.versionId);
		if (version?.companyId === companyId && version.templateSourceId === templateSource._id)
			return version._id;
		throw templateRejected('The released template version is unavailable.');
	}
	if (
		company.setup?.pendingTemplateSourceId !== templateSource._id ||
		templateSource.state !== 'pending'
	)
		throw templateRejected(
			'This upload is no longer the current pending template. Inspect it again.'
		);
	if (!Number.isFinite(templateSource.expiresAt) || templateSource.expiresAt <= Date.now())
		throw templateRejected('This upload has expired. Upload the DOCX again.');
	const booking = await setupBooking(ctx, company._id);
	if (booking?.status !== 'scheduled' && booking?.status !== 'completed')
		throw templateRejected('A confirmed setup call is required before releasing this template.');
	if (templateSource.issues.some((issue) => issue.severity === 'error'))
		throw templateRejected('Resolve the document conversion errors before releasing.');
	const [items, versions, active, revisions, receipts] = await Promise.all([
		ctx.db
			.query('playbookItems')
			.withIndex('by_companyId_and_audience', (q) => q.eq('companyId', companyId))
			.take(1),
		ctx.db
			.query('templateVersions')
			.withIndex('by_companyId', (q) => q.eq('companyId', companyId))
			.take(1),
		ctx.db
			.query('templateSources')
			.withIndex('by_companyId_and_state', (q) =>
				q.eq('companyId', companyId).eq('state', 'active')
			)
			.first(),
		ctx.db
			.query('playbookItemRevisions')
			.withIndex('by_companyId', (q) => q.eq('companyId', companyId))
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
		active ||
		items.length ||
		versions.length ||
		revisions.length ||
		receipts.length
	)
		throw templateRejected(
			'This company already has template data. Its template source cannot be replaced.'
		);
	let blocks: SourceBlock[];
	try {
		const parsed = await readTemplateSource(
			ctx,
			pendingTemplateSourceId,
			companyId,
			templateSource,
			{ verifyFingerprint: true }
		);
		blocks = parsed.blocks;
	} catch (error) {
		if (error instanceof TemplateSourceFingerprintError)
			throw templateRejected('The pending document failed validation. Upload the DOCX again.');
		throw error;
	}
	const { expiresAt, ...source } = templateSource;
	const activeSource: Doc<'templateSources'> = {
		...source,
		state: 'active',
		activatedAt: Date.now()
	};
	await assertStorageCapacity(ctx, { documents: 1, bytes: documentBytes(activeSource) });
	const { _id, _creationTime, ...stored } = activeSource;
	await ctx.db.replace('templateSources', pendingTemplateSourceId, stored);
	const versionId = await saveTemplateVersion(
		ctx,
		companyId,
		{
			pointer: null,
			templateSource: activeSource,
			blocks,
			items: []
		},
		company
	);
	await patchCompanySetup(ctx, companyId, { pendingTemplateSourceId: undefined });
	return versionId;
}
