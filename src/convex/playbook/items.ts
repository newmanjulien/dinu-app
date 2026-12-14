import { apiError } from '../platform/lib/apiErrors';
import { ConvexError, v } from 'convex/values';
import { PlaybookGeometryIndex } from '../../lib/playbook/geometry-index';
import { MAX_PLAYBOOK_ITEMS } from '../../lib/playbook/limits';
import type { TemplateItem } from '../../lib/playbook/model';
import { playbookStructure, type TemplateDetailRecord } from '../../lib/playbook/structure';
import { equalItemStructure } from '../../lib/playbook/structure-codec';
import {
	validateChangeReferences,
	validateConcessionUpdate,
	validateTemplateItemContent
} from '../../lib/playbook/validation';
import { PlaybookValidationError } from '../../lib/playbook/validation-error';
import { templateAudience, templateItem } from '../../lib/playbook/validators';
import type { Doc } from '../_generated/dataModel';
import { mutation, query, type QueryCtx } from '../_generated/server';
import { requireMembership, requirePermission, type CompanyAccess } from '../accounts/lib/auth';
import {
	readValidationCertificate,
	readValidationFacts,
	validationCertified
} from '../templates/lib/validation';
import {
	compactHead,
	createAuthoringItem,
	headStructure,
	hydrateHead,
	replaceDraftItemRevision,
	storeItemRevision,
	type UnrevisedDetailRecord
} from './lib/itemRevisions';
import {
	authoringSourceIdentity,
	authoringWatermark,
	currentStructureView,
	hydratedTemplateItem
} from './lib/validators';
import { assertStorageCapacity, documentBytes } from '../platform/lib/storageCapacity';
import { actionKey, receipt, validateOperationId } from '../platform/operationReceipts';
import { templateRejected } from '../templates/lib/capacity';
import { currentPointer } from '../templates/lib/pointer';
import {
	isMutableTemplateVersion,
	authoringReadCapacity,
	nextTemplateGenerations,
	orderedAudienceHeads,
	templateGenerations
} from '../templates/lib/versionPolicy';
import { readAuthoringVersion, saveChangedVersion } from '../templates/lib/versionWrites';

const sourceIdentity = authoringSourceIdentity.fields;
const watermark = authoringWatermark.fields;
const conflict = v.object({
	status: v.literal('conflict'),
	item: hydratedTemplateItem,
	...watermark
});
const missing = v.object({ status: v.literal('missing'), ...watermark });
export async function readTemplateObservation(ctx: QueryCtx, company: Doc<'companies'>) {
	const pointer = await currentPointer(ctx, company._id);
	const [templateSource, version, certificate] = await Promise.all([
		company.templateSourceId ? ctx.db.get('templateSources', company.templateSourceId) : null,
		pointer ? ctx.db.get('templateVersions', pointer.versionId) : null,
		company.templateSourceId
			? readValidationCertificate(ctx, company._id, company.templateSourceId)
			: null
	]);
	const ready = Boolean(
		templateSource &&
		version &&
		templateSource.companyId === company._id &&
		version.companyId === company._id &&
		templateSource._id === version.templateSourceId &&
		templateSource.blockCount === version.blockCount &&
		templateSource.state === 'active' &&
		validationCertified(templateSource, certificate, version)
	);
	return {
		version,
		templateSource,
		ready,
		watermark: {
			templateSourceId: templateSource?._id ?? null,
			templateSourceFingerprint: templateSource?.fingerprint ?? '',
			...templateGenerations(version)
		}
	};
}
async function committed(ctx: QueryCtx, company: Doc<'companies'>) {
	const pointer = await currentPointer(ctx, company._id);
	const [templateSource, version] = await Promise.all([
		company.templateSourceId ? ctx.db.get('templateSources', company.templateSourceId) : null,
		pointer ? ctx.db.get('templateVersions', pointer.versionId) : null
	]);
	return {
		templateSourceId: templateSource?._id ?? null,
		templateSourceFingerprint: templateSource?.fingerprint ?? '',
		...templateGenerations(version)
	};
}
function rejection(error: unknown) {
	if (!(error instanceof PlaybookValidationError)) throw error;
	return { status: 'rejected' as const, message: error.message };
}
/** Build buckets from certified structure, then validate only the changed relationships. */
async function validateStructure(
	ctx: QueryCtx,
	captured: Awaited<ReturnType<typeof readAuthoringVersion>>,
	item: TemplateItem,
	previous?: TemplateDetailRecord
) {
	const { templateSource, version } = captured;
	authoringReadCapacity(version, templateSource, captured.certificate);
	const [contract, heads] = await Promise.all([
		readValidationFacts(ctx, templateSource, captured.certificate),
		ctx.db
			.query('playbookItems')
			.withIndex('by_companyId_and_audience', (q) =>
				q.eq('companyId', version.companyId).eq('audience', item.audience)
			)
			.take(MAX_PLAYBOOK_ITEMS + 1)
	]);
	const ordered = orderedAudienceHeads(version, item.audience, heads);
	const geometry = new PlaybookGeometryIndex(contract);
	geometry.loadCertified(ordered.map((head) => [head._id, headStructure(head)] as const));
	if (item.audience === 'rep') validateChangeReferences(contract, item);
	geometry.validateTriggersReplacing(previous?.id, [item.trigger]);
	for (const concession of playbookStructure(item).concessions)
		geometry.validateChanges(concession.changes, previous?.id, [item.trigger]);
}
/** All ordinary authoring uses one metadata/delta writer; no template source prose or snapshot serialization. */
export const saveTemplateItem = mutation({
	args: {
		membershipId: v.id('memberships'),
		id: v.optional(v.id('playbookItems')),
		item: templateItem,
		expectedContentRevision: v.number(),
		operationId: v.string()
	},
	returns: v.union(
		v.object({ status: v.literal('saved'), item: hydratedTemplateItem, ...watermark }),
		conflict,
		v.object({ status: v.literal('rejected'), message: v.string() }),
		missing
	),
	handler: async (ctx, { membershipId, id, item, expectedContentRevision, operationId }) => {
		const access = await requirePermission(ctx, 'manageTemplate', membershipId);
		validateOperationId(operationId);
		if (!Number.isSafeInteger(expectedContentRevision) || expectedContentRevision < 0)
			throw new ConvexError({ code: 'OPERATION_INVALID', message: 'Invalid save revision.' });
		const key = actionKey(access, 'template-item-create', operationId);
		const inputs = JSON.stringify([item.audience]);
		let head = id ? await ctx.db.get('playbookItems', id) : null;
		if (!id) {
			const prior = await receipt(ctx, key, inputs);
			if (prior) {
				if (prior.companyId !== access.companyId || !('templateItem' in prior))
					throw apiError('OPERATION_INVALID', 'This operation is unavailable.');
				const itemId = ctx.db.normalizeId('playbookItems', prior.result);
				if (!itemId) throw new Error('Invalid template creation receipt.');
				head = await ctx.db.get('playbookItems', itemId);
				if (!head || head.companyId !== access.companyId)
					return { status: 'missing' as const, ...(await committed(ctx, access.company)) };
				if (head.audience !== item.audience)
					return {
						status: 'rejected' as const,
						message: 'The template item audience cannot change.'
					};
				const current = await hydrateHead(ctx, head);
				return head.lastOperation?.id === operationId &&
					head.lastOperation.callerId === access.profile._id
					? { status: 'saved' as const, item: current, ...(await committed(ctx, access.company)) }
					: {
							status: 'conflict' as const,
							item: current,
							...(await committed(ctx, access.company))
						};
			}
			const identity = await ctx.db
				.query('operationReceipts')
				.withIndex('by_companyId_and_templateItem_renderKey', (q) =>
					q.eq('companyId', access.companyId).eq('templateItem.renderKey', operationId)
				)
				.unique();
			if (identity)
				return {
					status: 'rejected' as const,
					message:
						'Another save already used this operation. Restore the draft to submit a new save.'
				};
		} else if (!head || head.companyId !== access.companyId)
			return { status: 'missing' as const, ...(await committed(ctx, access.company)) };
		if (head && head.audience !== item.audience)
			return { status: 'rejected' as const, message: 'The template item audience cannot change.' };
		const currentRevision = head?.currentRevisionId
			? await ctx.db.get('playbookItemRevisions', head.currentRevisionId)
			: null;
		const current = head ? await hydrateHead(ctx, head, currentRevision) : null;

		if (
			current?.lastOperation?.id === operationId &&
			current.lastOperation.callerId === access.profile._id
		)
			return { status: 'saved' as const, item: current, ...(await committed(ctx, access.company)) };
		if (current && current.contentRevision !== expectedContentRevision)
			return {
				status: 'conflict' as const,
				item: current,
				...(await committed(ctx, access.company))
			};
		if (!current && expectedContentRevision !== 0)
			return { status: 'missing' as const, ...(await committed(ctx, access.company)) };
		try {
			validateTemplateItemContent(item);
			if (current?.audience === 'rep' && item.audience === 'rep')
				validateConcessionUpdate(current, item);
		} catch (error) {
			return rejection(error);
		}
		const captured = await readAuthoringVersion(ctx, access.company, current ?? undefined);
		if (!current && captured.version.itemCount >= MAX_PLAYBOOK_ITEMS)
			throw templateRejected('Playbook exceeds supported size.');
		const structuralChanged =
			!current || !equalItemStructure(playbookStructure(current), playbookStructure(item));
		if (structuralChanged) {
			try {
				await validateStructure(ctx, captured, item, current ?? undefined);
			} catch (error) {
				return rejection(error);
			}
		}
		const mutableVersionId = isMutableTemplateVersion(captured.version)
			? captured.version._id
			: undefined;
		let next: TemplateDetailRecord;
		if (!current) {
			next = await createAuthoringItem(ctx, {
				...item,
				companyId: access.companyId,
				renderKey: operationId,
				lastOperation: { id: operationId, callerId: access.profile._id },
				mutableVersionId,
				knownVersion: captured.version
			});
			// INVARIANT: A deleted item cannot be recreated by retrying its creation identity.
			await ctx.db.insert('operationReceipts', {
				companyId: access.companyId,
				key,
				inputs,
				result: next.id,
				templateItem: { renderKey: operationId }
			});
		} else {
			const previousRevision = currentRevision;
			if (!previousRevision) throw templateRejected('The saved rule revision is missing.');
			const proposed: UnrevisedDetailRecord = {
				...item,
				id: current.id,
				createdAt: current.createdAt,
				companyId: access.companyId,
				contentRevision: current.contentRevision + 1,
				renderKey: current.renderKey,
				lastOperation: { id: operationId, callerId: access.profile._id }
			};
			const currentRevisionId =
				mutableVersionId && previousRevision.mutableVersionId === mutableVersionId
					? await replaceDraftItemRevision(
							ctx,
							previousRevision._id,
							proposed,
							mutableVersionId,
							captured.version,
							previousRevision
						)
					: await storeItemRevision(ctx, proposed, mutableVersionId, captured.version);
			next = { ...proposed, currentRevisionId };
		}
		if (current) {
			const packedHead = compactHead(next);
			await assertStorageCapacity(ctx, { documents: 1, bytes: documentBytes(packedHead) });
			await ctx.db.replace('playbookItems', current.id, packedHead);
		}
		const versionId = await saveChangedVersion(ctx, captured, current, next, structuralChanged);
		// The frozen branch inserts the final changed version once. Attach its new revision
		// to that mutable owner after allocation, in this same transaction.
		if (!mutableVersionId) {
			const revision = (await ctx.db.get('playbookItemRevisions', next.currentRevisionId))!;
			await assertStorageCapacity(ctx, {
				documents: 1,
				bytes: documentBytes({ ...revision, mutableVersionId: versionId })
			});
			await ctx.db.patch('playbookItemRevisions', next.currentRevisionId, {
				mutableVersionId: versionId
			});
		}
		const hasRepInstructions =
			captured.version.items.some((reference) => reference.audience === 'rep') ||
			next.audience === 'rep';
		if (hasRepInstructions !== access.company.hasRepInstructions)
			await ctx.db.patch('companies', access.companyId, { hasRepInstructions });
		return {
			status: 'saved' as const,
			item: next,
			templateSourceId: captured.templateSource._id,
			templateSourceFingerprint: captured.templateSource.fingerprint,
			...nextTemplateGenerations(captured.version, structuralChanged)
		};
	}
});
export const deleteTemplateItem = mutation({
	args: {
		membershipId: v.id('memberships'),
		id: v.id('playbookItems'),
		audience: templateAudience,
		expectedContentRevision: v.number()
	},
	returns: v.union(v.object({ status: v.literal('deleted'), ...watermark }), conflict),
	handler: async (ctx, { membershipId, id, expectedContentRevision, audience }) => {
		const access = await requirePermission(ctx, 'manageTemplate', membershipId);
		const head = await ctx.db.get('playbookItems', id);
		if (head && (head.companyId !== access.companyId || head.audience !== audience))
			throw new Error('This item is unavailable.');
		if (!head) return { status: 'deleted' as const, ...(await committed(ctx, access.company)) };
		const revision = await ctx.db.get('playbookItemRevisions', head.currentRevisionId);
		const current = await hydrateHead(ctx, head, revision);
		if (current.contentRevision !== expectedContentRevision)
			return {
				status: 'conflict' as const,
				item: current,
				...(await committed(ctx, access.company))
			};
		const captured = await readAuthoringVersion(ctx, access.company, current);
		if (!revision) throw templateRejected('The saved rule revision is missing.');
		// Removing a trigger can only relax ownership: unowned changes are valid by design.
		await ctx.db.delete('playbookItems', id);
		await saveChangedVersion(ctx, captured, current, null, true);
		if (
			isMutableTemplateVersion(captured.version) &&
			revision.mutableVersionId === captured.version._id
		)
			await ctx.db.delete('playbookItemRevisions', revision._id);
		const hasRepInstructions = captured.version.items.some(
			(reference) => reference.itemId !== id && reference.audience === 'rep'
		);
		if (hasRepInstructions !== access.company.hasRepInstructions)
			await ctx.db.patch('companies', access.companyId, { hasRepInstructions });
		return {
			status: 'deleted' as const,
			templateSourceId: captured.templateSource._id,
			templateSourceFingerprint: captured.templateSource.fingerprint,
			...nextTemplateGenerations(captured.version, true)
		};
	}
});
/** The caller supplies already-authorized access for the requested audience. */
export async function readCurrentStructure(
	ctx: QueryCtx,
	access: CompanyAccess,
	audience: Doc<'playbookItems'>['audience'],
	knownState?: Awaited<ReturnType<typeof readTemplateObservation>>
) {
	const state = knownState ?? (await readTemplateObservation(ctx, access.company));
	if (!state.ready) return { ...state.watermark, ready: false, items: [] };
	const heads = await ctx.db
		.query('playbookItems')
		.withIndex('by_companyId_and_audience', (q) =>
			q.eq('companyId', access.companyId).eq('audience', audience)
		)
		.take(MAX_PLAYBOOK_ITEMS + 1);
	const ordered = orderedAudienceHeads(state.version!, audience, heads);
	return {
		...state.watermark,
		ready: true,
		items: ordered.map((head) => ({
			id: head._id,
			createdAt: head.createdAt,
			companyId: head.companyId,
			contentRevision: head.contentRevision,
			renderKey: head.renderKey,
			...headStructure(head)
		}))
	};
}
export const currentStructure = query({
	args: { audience: templateAudience },
	returns: currentStructureView,
	handler: async (ctx, { audience }) => {
		const access =
			audience === 'buyer'
				? await requirePermission(ctx, 'manageTemplate')
				: await requireMembership(ctx);
		return readCurrentStructure(ctx, access, audience);
	}
});
const itemContent = v.union(
	v.object({
		...sourceIdentity,
		ready: v.boolean(),
		status: v.literal('present'),
		item: hydratedTemplateItem
	}),
	v.object({ ...sourceIdentity, ready: v.boolean(), status: v.literal('missing') })
);
/** One authorization and source certification for a bounded batch of immutable revisions. */
export const batchContent = query({
	args: { ids: v.array(v.id('playbookItems')), audience: templateAudience },
	returns: v.array(v.object({ id: v.id('playbookItems'), content: itemContent })),
	handler: async (ctx, { ids, audience }) => {
		if (ids.length > 64) throw apiError('VALIDATION', 'Request at most 64 template items.');
		const access =
			audience === 'buyer'
				? await requirePermission(ctx, 'manageTemplate')
				: await requireMembership(ctx);
		const unique = [...new Set(ids)];
		const [source, certificate, heads] = await Promise.all([
			access.company.templateSourceId
				? ctx.db.get('templateSources', access.company.templateSourceId)
				: null,
			access.company.templateSourceId
				? readValidationCertificate(ctx, access.companyId, access.company.templateSourceId)
				: null,
			Promise.all(unique.map((id) => ctx.db.get('playbookItems', id)))
		]);
		const scope = {
			templateSourceId: source?._id ?? null,
			templateSourceFingerprint: source?.fingerprint ?? '',
			ready: Boolean(
				source?.companyId === access.companyId &&
				source.state === 'active' &&
				validationCertified(source, certificate)
			)
		};
		return Promise.all(
			unique.map(async (id, index) => {
				const head = heads[index];
				if (
					!scope.ready ||
					!head ||
					head.companyId !== access.companyId ||
					head.audience !== audience
				)
					return { id, content: { ...scope, status: 'missing' as const } };
				return {
					id,
					content: { ...scope, status: 'present' as const, item: await hydrateHead(ctx, head) }
				};
			})
		);
	}
});
