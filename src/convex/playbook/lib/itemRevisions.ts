import { apiError } from '../../platform/lib/apiErrors';
import { type Infer } from 'convex/values';
import type { TemplateItem } from '../../../lib/playbook/model';
import type { TemplateDetailRecord } from '../../../lib/playbook/structure';
import { playbookStructure } from '../../../lib/playbook/structure';
import { decodeStructure, encodeStructure } from '../../../lib/playbook/structure-codec';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { assertStorageCapacity, documentBytes } from '../../platform/lib/storageCapacity';
import { validateOperationId } from '../../platform/operationReceipts';
import type { historicalItem } from './validators';

export type HistoricalItem = Infer<typeof historicalItem>;
export type UnrevisedDetailRecord = HistoricalItem &
	Pick<TemplateDetailRecord, 'renderKey'> &
	Partial<Pick<TemplateDetailRecord, 'lastOperation'>>;
type RevisionContent = TemplateItem &
	Pick<HistoricalItem, 'companyId' | 'createdAt' | 'contentRevision'>;

/** Re-read the authoritative owner at every mutable-body write boundary. */
async function currentMutableVersion(
	ctx: MutationCtx,
	companyId: Id<'companies'>,
	versionId: Id<'templateVersions'>
) {
	const [pointer, version] = await Promise.all([
		ctx.db
			.query('currentTemplate')
			.withIndex('by_companyId', (q) => q.eq('companyId', companyId))
			.unique(),
		ctx.db.get('templateVersions', versionId)
	]);
	if (
		!pointer ||
		pointer.versionId !== versionId ||
		!version ||
		version.companyId !== companyId ||
		version.mutability !== 'mutable'
	)
		throw apiError('VALIDATION', 'This template revision is no longer mutable.');
	return version;
}

/** Project the business fields without persistence metadata. */
export function businessItem(item: TemplateItem): TemplateItem {
	if (item.audience === 'buyer')
		return { audience: item.audience, trigger: item.trigger, explanation: item.explanation };
	const { trigger, instructions, concessions, approvalPolicy } = item;
	return {
		audience: 'rep',
		approvalPolicy,
		trigger,
		instructions,
		concessions
	};
}
export function snapshotItem(item: HistoricalItem): HistoricalItem {
	return {
		...businessItem(item),
		id: item.id,
		createdAt: item.createdAt,
		companyId: item.companyId,
		contentRevision: item.contentRevision
	};
}
export function itemRevision(saved: RevisionContent) {
	return {
		companyId: saved.companyId,
		itemCreatedAt: saved.createdAt,
		contentRevision: saved.contentRevision,
		body: businessItem(saved)
	};
}
export function historicalRevision(
	saved: Doc<'playbookItemRevisions'>,
	itemId: Id<'playbookItems'>
): HistoricalItem {
	return {
		...businessItem(saved.body),
		id: itemId,
		createdAt: saved.itemCreatedAt,
		companyId: saved.companyId,
		contentRevision: saved.contentRevision
	};
}
export async function storeItemRevision(
	ctx: MutationCtx,
	saved: RevisionContent,
	mutableVersionId?: Id<'templateVersions'>,
	knownVersion?: Doc<'templateVersions'>
) {
	if (mutableVersionId && !knownVersion)
		await currentMutableVersion(ctx, saved.companyId, mutableVersionId);
	if (
		mutableVersionId &&
		knownVersion &&
		(knownVersion._id !== mutableVersionId ||
			knownVersion.companyId !== saved.companyId ||
			knownVersion.mutability !== 'mutable')
	)
		throw apiError('VALIDATION', 'This template revision is no longer mutable.');
	const contentRevision = { ...itemRevision(saved), mutableVersionId };
	await assertStorageCapacity(ctx, { documents: 1, bytes: documentBytes(contentRevision) });
	return ctx.db.insert('playbookItemRevisions', contentRevision);
}

/** A mutable revision can be replaced because no saved contract can reference it. */
export async function replaceDraftItemRevision(
	ctx: MutationCtx,
	revisionId: Id<'playbookItemRevisions'>,
	saved: UnrevisedDetailRecord,
	mutableVersionId: Id<'templateVersions'>,
	knownVersion?: Doc<'templateVersions'>,
	knownPrevious?: Doc<'playbookItemRevisions'>
) {
	const [version, previous] = await Promise.all([
		knownVersion ?? currentMutableVersion(ctx, saved.companyId, mutableVersionId),
		knownPrevious ?? ctx.db.get('playbookItemRevisions', revisionId)
	]);
	if (
		version._id !== mutableVersionId ||
		version.companyId !== saved.companyId ||
		version.mutability !== 'mutable' ||
		!previous ||
		previous.companyId !== saved.companyId ||
		previous.mutableVersionId !== mutableVersionId ||
		previous.itemCreatedAt !== saved.createdAt ||
		saved.contentRevision !== previous.contentRevision + 1 ||
		!version.items.some((item) => item.itemId === saved.id && item.revisionId === revisionId)
	)
		throw apiError('VALIDATION', 'This template revision cannot be replaced.');
	const contentRevision = { ...itemRevision(saved), mutableVersionId };
	await assertStorageCapacity(ctx, { documents: 1, bytes: documentBytes(contentRevision) });
	await ctx.db.replace('playbookItemRevisions', revisionId, contentRevision);
	return revisionId;
}

/** Compact heads are the only live storage format written by canonical writers. */
export function compactHead(
	saved: TemplateItem &
		Pick<
			TemplateDetailRecord,
			| 'createdAt'
			| 'companyId'
			| 'contentRevision'
			| 'currentRevisionId'
			| 'lastOperation'
			| 'renderKey'
		>
) {
	validateOperationId(saved.renderKey);
	if (saved.lastOperation) validateOperationId(saved.lastOperation.id);
	return {
		companyId: saved.companyId,
		createdAt: saved.createdAt,
		audience: saved.audience,
		contentRevision: saved.contentRevision,
		currentRevisionId: saved.currentRevisionId,
		...(saved.lastOperation ? { lastOperation: saved.lastOperation } : {}),
		renderKey: saved.renderKey,
		structure: encodeStructure(playbookStructure(saved))
	};
}
export function headStructure(head: Doc<'playbookItems'>) {
	const structure = decodeStructure(head.structure);
	if (structure.audience !== head.audience)
		throw new Error('The stored template item audience does not match its structure.');
	return structure;
}
export async function hydrateHead(
	ctx: QueryCtx,
	head: Doc<'playbookItems'>,
	knownRevision?: Doc<'playbookItemRevisions'> | null
): Promise<TemplateDetailRecord> {
	const revision =
		knownRevision === undefined
			? await ctx.db.get('playbookItemRevisions', head.currentRevisionId)
			: knownRevision;
	if (
		!revision ||
		revision._id !== head.currentRevisionId ||
		!Number.isSafeInteger(head.createdAt) ||
		head.createdAt < 0 ||
		revision.companyId !== head.companyId ||
		revision.itemCreatedAt !== head.createdAt ||
		revision.contentRevision !== head.contentRevision ||
		revision.body.audience !== head.audience
	)
		throw new Error('The saved rule revision is missing.');
	return {
		...historicalRevision(revision, head._id),
		currentRevisionId: revision._id,
		...(head.lastOperation ? { lastOperation: head.lastOperation } : {}),
		renderKey: head.renderKey
	};
}
/** Insert the revision first, then its complete head; no placeholder or repair write. */
export async function createAuthoringItem(
	ctx: MutationCtx,
	content: TemplateItem & {
		companyId: Id<'companies'>;
		lastOperation?: TemplateDetailRecord['lastOperation'];
		renderKey?: string;
		mutableVersionId?: Id<'templateVersions'>;
		knownVersion?: Doc<'templateVersions'>;
	}
): Promise<TemplateDetailRecord> {
	const createdAt = Date.now();
	const saved = {
		...businessItem(content),
		createdAt,
		companyId: content.companyId,
		contentRevision: 1,
		...(content.lastOperation ? { lastOperation: content.lastOperation } : {}),
		renderKey: content.renderKey ?? content.lastOperation?.id ?? crypto.randomUUID()
	};
	const currentRevisionId = await storeItemRevision(
		ctx,
		saved,
		content.mutableVersionId,
		content.knownVersion
	);
	const head = compactHead({ ...saved, currentRevisionId });
	await assertStorageCapacity(ctx, { documents: 1, bytes: documentBytes(head) });
	const id = await ctx.db.insert('playbookItems', head);
	return { ...saved, id, currentRevisionId };
}
