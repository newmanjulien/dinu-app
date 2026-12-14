import { apiError } from '../platform/lib/apiErrors';
import { v } from 'convex/values';
import { approvedConcessionMap, contractReadiness } from '../../lib/contracts/changes';
import { contractName } from '../../lib/contracts/filename';
import { sourceBlock } from '../../lib/document/source/source-validators';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { internalMutation, internalQuery, type MutationCtx } from '../_generated/server';
import { appliedOverlay } from '../buyer/lib/validators';
import { cleanupBudget } from '../platform/lib/cleanup';
import { requireContractWork } from '../contracts/lib/policy';
import { seller } from '../contracts/lib/state';
import { wordExportRequest } from './lib/validators';
import { EXPORT_READ_GRACE_MS, EXPORT_TTL_MS, recordDownload } from '../hubspot/lib/attachments';
import { actionKey, actorOf, validateOperationId } from '../platform/operationReceipts';
import { wordExportResult } from '../contracts/lib/savedValidators';
import { readAppliedOverlays, snapshotReader } from '../templates/lib/versionReads';
import { hubspotDestination } from '../hubspot/lib/validators';
import { sameDestination } from '../hubspot/lib/destinations';
import { adoptPendingFile, discardPendingFile } from '../platform/lib/storage';

const prepareResult = v.union(
	v.object({
		kind: v.literal('existing'),
		url: v.string(),
		filename: v.string(),
		downloadExpiresAt: v.number()
	}),
	v.object({
		kind: v.literal('generate'),
		title: v.string(),
		templateVersionId: v.id('templateVersions'),
		stateRevision: v.number(),
		companyId: v.id('companies'),
		destination: v.optional(hubspotDestination),
		blocks: v.array(sourceBlock),
		appliedOverlays: v.array(appliedOverlay),
		concessions: v.record(v.id('playbookItems'), v.string())
	})
);

export const prepare = internalQuery({
	args: wordExportRequest.fields,
	returns: prepareResult,
	handler: async (ctx, args) => {
		const { access, contract } = await seller(ctx, args);
		validateOperationId(args.operationId);
		const key = actionKey(access, 'export', args.operationId);
		const prior = await ctx.db
			.query('wordExports')
			.withIndex('by_key', (q) => q.eq('key', key))
			.unique();
		if (prior) {
			if (
				prior.companyId !== access.companyId ||
				prior.contractId !== args.contractId ||
				prior.membershipId !== access.membershipId ||
				prior.profileId !== access.profile._id
			)
				throw apiError('UNAVAILABLE', 'This download attempt is unavailable.');
			if (!prior.fileId)
				throw apiError('CONFLICT', 'This download attempt expired. Start a new download.');
			const url = await ctx.storage.getUrl(prior.fileId);
			if (!url) throw apiError('CONFLICT', 'This download attempt expired. Start a new download.');
			return {
				kind: 'existing' as const,
				url,
				filename: prior.filename,
				downloadExpiresAt: prior.createdAt + EXPORT_TTL_MS
			};
		}

		await requireContractWork(ctx, contract);
		if (contract.root.stateRevision !== args.expectedStateRevision)
			throw apiError(
				'CONFLICT',
				'The saved contract changed. Review the current contract and try again.'
			);
		if (!contractReadiness(contract.root.concessions).ready)
			throw apiError('PRECONDITION', 'Approve or remove pending concessions before downloading.');

		const concessions = approvedConcessionMap(contract.root.concessions);
		const reader = await snapshotReader(ctx, contract.root);
		const [blocks, appliedOverlays] = await Promise.all([
			reader.blocks(),
			readAppliedOverlays(reader, concessions)
		]);
		const destination = contract.hubspot
			? {
					connectionId: contract.hubspot.connectionId,
					accountId: contract.hubspot.accountId,
					dealId: contract.hubspot.dealId,
					generation: contract.hubspot.generation
				}
			: undefined;
		return {
			kind: 'generate' as const,
			title: contract.root.title,
			templateVersionId: contract.root.templateVersionId,
			stateRevision: contract.root.stateRevision,
			companyId: access.companyId,
			destination,
			blocks,
			appliedOverlays,
			concessions
		};
	}
});

export const commit = internalMutation({
	args: {
		...wordExportRequest.fields,
		fileId: v.id('_storage'),
		sha256: v.string(),
		size: v.number(),
		expectedTemplateVersionId: v.id('templateVersions'),
		expectedTitle: v.string(),
		expectedDestination: v.optional(hubspotDestination)
	},
	returns: wordExportResult,
	handler: async (ctx, args) => {
		const { access, contract } = await seller(ctx, args);
		validateOperationId(args.operationId);
		const key = actionKey(access, 'export', args.operationId);
		const prior = await ctx.db
			.query('wordExports')
			.withIndex('by_key', (q) => q.eq('key', key))
			.unique();
		if (prior) {
			if (
				prior.companyId !== access.companyId ||
				prior.contractId !== args.contractId ||
				prior.membershipId !== access.membershipId ||
				prior.profileId !== access.profile._id
			)
				throw apiError('UNAVAILABLE', 'This download attempt is unavailable.');
			if (!prior.fileId || prior.createdAt + EXPORT_TTL_MS <= Date.now())
				throw apiError('CONFLICT', 'This download attempt expired. Start a new download.');
			const url = await ctx.storage.getUrl(prior.fileId);
			if (!url) throw apiError('CONFLICT', 'This download attempt expired. Start a new download.');
			await discardPendingFile(ctx, args.fileId, { kind: 'company', companyId: access.companyId });
			return { url, filename: prior.filename };
		}

		await requireContractWork(ctx, contract);
		if (
			contract.root.templateVersionId !== args.expectedTemplateVersionId ||
			contract.root.stateRevision !== args.expectedStateRevision ||
			contract.root.title !== args.expectedTitle ||
			!sameDestination(contract.hubspot, args.expectedDestination)
		)
			throw apiError('CONFLICT', 'The saved contract changed. Start a new download.');
		if (!contractReadiness(contract.root.concessions).ready)
			throw apiError('PRECONDITION', 'Approve or remove pending concessions before downloading.');

		await adoptPendingFile(ctx, args.fileId, { kind: 'company', companyId: access.companyId });
		const now = Date.now();
		const timestamp = new Date(now)
			.toISOString()
			.slice(0, 19)
			.replace('T', ' ')
			.replaceAll(':', '-');
		const filename = `${contractName(contract.root.title)} - ${timestamp}.docx`;
		const initialExpiresAt = now + EXPORT_TTL_MS + EXPORT_READ_GRACE_MS;
		const value = {
			companyId: access.companyId,
			contractId: contract.root._id,
			templateVersionId: contract.root.templateVersionId,
			title: contract.root.title,
			actor: actorOf(access.profile),
			membershipId: access.membershipId,
			profileId: access.profile._id,
			key,
			createdAt: now,
			expiresAt: initialExpiresAt,
			fileId: args.fileId,
			filename,
			sha256: args.sha256,
			size: args.size
		};
		const attemptId = await ctx.db.insert('wordExports', value);
		const attempt = (await ctx.db.get('wordExports', attemptId))!;
		const expiresAt = await recordDownload(ctx, attempt, contract, now);
		if (expiresAt !== initialExpiresAt) {
			await ctx.db.patch('wordExports', attemptId, { expiresAt });
		}
		const url = await ctx.storage.getUrl(args.fileId);
		if (!url) throw apiError('UNAVAILABLE', 'This download is unavailable. Start a new download.');
		return { url, filename };
	}
});

/** Expire stored DOCX bytes once their local download and HubSpot attachment windows end. */
export const expire = internalMutation({
	args: {
		cutoff: v.optional(v.number()),
		cursor: v.optional(v.string())
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const cutoff = args.cutoff ?? Date.now();
		const page = await ctx.db
			.query('wordExports')
			.withIndex('by_expiresAt', (q) => q.gt('expiresAt', 0).lte('expiresAt', cutoff))
			.paginate({
				cursor: args.cursor ?? null,
				numItems: 20,
				maximumRowsRead: 20,
				maximumBytesRead: 1024 * 1024
			});
		for (const attempt of page.page) {
			const fileToDelete = attempt.fileId;
			await ctx.db.patch('wordExports', attempt._id, {
				fileId: undefined,
				expiresAt: undefined
			});
			if (fileToDelete) await ctx.storage.delete(fileToDelete);
		}
		if (!page.isDone)
			await ctx.scheduler.runAfter(0, internal.exports.contracts.expire, {
				cutoff,
				cursor: page.continueCursor
			});
		return null;
	}
});

/** Company erasure removes every Word export record and releases its storage bytes. */
export async function cleanupCompanyExports(
	ctx: MutationCtx,
	companyId: Id<'companies'>,
	{ drain } = cleanupBudget(ctx)
) {
	return drain(
		'wordExports',
		ctx.db.query('wordExports').withIndex('by_companyId', (q) => q.eq('companyId', companyId)),
		{
			afterDelete: async (attempt) => {
				if (attempt.fileId) await ctx.storage.delete(attempt.fileId);
			}
		}
	);
}
