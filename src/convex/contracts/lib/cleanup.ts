import type { WorkId } from '@convex-dev/workpool';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { linkFor } from '../../buyer/links';
import { cleanupBudget } from '../../platform/lib/cleanup';
import { ensureCleanupScheduled, type ContractCleanupJob } from '../../platform/lib/cleanupJobs';
import { cancelScheduledJob } from '../../platform/lib/scheduledJobs';
import { removeDirectoryEntry } from './directory';
import { RETIRED_DELIVERY_RECHECK, retireDelivery } from '../../email/deliveries';
import { interactivePool } from '../../hubspot/lib/pools';
import { exportEvent } from '../../hubspot/lib/attachments';
import { quoteRunningUntil } from '../../hubspot/lib/quoteValidators';

/** Revoke public visibility in the same transaction that removes a live contract. */
export async function ensureContractCleanup(
	ctx: MutationCtx,
	companyId: Id<'companies'>,
	contractId: Id<'contracts'>,
	create: boolean
) {
	let job = await ctx.db
		.query('cleanupJobs')
		.withIndex('by_contractId', (q) => q.eq('contractId', contractId))
		.unique();
	if (create || (job?.kind === 'contract' && job.companyId === companyId)) {
		const link = await linkFor(ctx, contractId);
		if (link?.currentView && link.companyId === companyId)
			await ctx.db.patch('buyerLinks', link._id, { currentView: null });
		await removeDirectoryEntry(ctx, contractId);
	}
	if (!job && create) {
		const id = await ctx.db.insert('cleanupJobs', {
			kind: 'contract',
			companyId,
			contractId,
			phase: 'deliveries',
			generation: 0
		});
		job = await ctx.db.get('cleanupJobs', id);
	}
	if (job?.kind === 'contract' && job.companyId === companyId)
		await ensureCleanupScheduled(ctx, job);
}

type ContractDrainResult = {
	done: boolean;
	phase: ContractCleanupJob['phase'];
	cursor?: string;
	retryDelay?: number;
};

/** Shared by individual erasure and company erasure, using the caller's one budget.
 * Every native page is fully evaluated before its cursor advances. This function
 * returns after its sole pagination call, even when that page finishes a phase.
 */
export async function drainContractTree(
	ctx: MutationCtx,
	job: ContractCleanupJob,
	budget = cleanupBudget(ctx)
): Promise<ContractDrainResult> {
	const id = job.contractId;
	if (await ctx.db.get('contracts', id))
		throw new Error('Contract cleanup cannot drain a live contract.');
	let phase = job.phase;
	let cursor = job.cursor;
	let retryDelay = 0;
	while (!(await budget.exhausted())) {
		if (phase === 'deliveries') {
			if (
				!(await budget.drain(
					'emailDeliveries',
					ctx.db.query('emailDeliveries').withIndex('by_contractId', (q) => q.eq('contractId', id)),
					{
						beforeDelete: async (delivery) => {
							if ((await retireDelivery(ctx, delivery)) === 'ready') return true;
							retryDelay = RETIRED_DELIVERY_RECHECK;
							return false;
						}
					}
				))
			)
				break;
			phase = 'buyerLinks';
			continue;
		}
		if (phase === 'buyerLinks') {
			if (
				!(await budget.drain(
					'buyerLinks',
					ctx.db.query('buyerLinks').withIndex('by_contractId', (q) => q.eq('contractId', id))
				))
			)
				break;
			phase = 'buyerActivity';
			continue;
		}
		if (phase === 'buyerActivity') {
			if (
				!(await budget.drain(
					'buyerActivityReceipts',
					ctx.db
						.query('buyerActivityReceipts')
						.withIndex('by_contractId_and_eventId', (q) => q.eq('contractId', id))
				)) ||
				!(await budget.drain(
					'buyerActivityOpenings',
					ctx.db
						.query('buyerActivityOpenings')
						.withIndex('by_contractId_and_openingId', (q) => q.eq('contractId', id))
				))
			)
				break;
			phase = 'discussions';
			continue;
		}
		if (phase === 'discussions') {
			// Cancel and remove durable work first; a stale generation sees its missing job.
			if (
				!(await budget.drain(
					'discussionCleanupJobs',
					ctx.db
						.query('discussionCleanupJobs')
						.withIndex('by_contractId', (q) => q.eq('contractId', id)),
					{ beforeDelete: (row) => cancelScheduledJob(ctx, row.jobId) }
				))
			)
				break;
			if (
				!(await budget.drain(
					'discussionMessages',
					ctx.db
						.query('discussionMessages')
						.withIndex('by_contractId', (q) => q.eq('contractId', id))
				)) ||
				!(await budget.drain(
					'discussionThreads',
					ctx.db
						.query('discussionThreads')
						.withIndex('by_contractId', (q) => q.eq('contractId', id))
				)) ||
				!(await budget.drain(
					'contractCounters',
					ctx.db.query('contractCounters').withIndex('by_contractId', (q) => q.eq('contractId', id))
				))
			)
				break;
			phase = 'exports';
			cursor = undefined;
			continue;
		}
		if (phase === 'exports') {
			// Keep conservative headroom for the full export row, its attachment event
			// and cleanup progress. File release no longer reads reverse ownership tables.
			if ((await ctx.meta.getTransactionMetrics()).bytesRead.remaining < 8_000_000) break;
			const now = Date.now();
			const page = await ctx.db
				.query('wordExports')
				.withIndex('by_contractId', (q) => q.eq('contractId', id))
				.paginate({
					cursor: cursor ?? null,
					numItems: 1,
					maximumRowsRead: 1,
					maximumBytesRead: 1024 * 1024
				});
			for (const attempt of page.page) {
				const event = await exportEvent(ctx, attempt);
				const uploadPending = Boolean(
					attempt.fileId &&
					event &&
					!event.fileId &&
					(event.attachmentUntil ?? 0) > now &&
					['pending', 'working', 'uncertain', 'blocked'].includes(event.status)
				);
				// This deliberate retention is owned by attachment/byte expiry and company erasure.
				if (uploadPending) continue;
				await ctx.db.delete('wordExports', attempt._id);
				if (attempt.fileId) await ctx.storage.delete(attempt.fileId);
			}
			return {
				done: false,
				phase: page.isDone ? 'hubspotQuotes' : phase,
				cursor: page.isDone ? undefined : page.continueCursor
			};
		}
		if (phase === 'hubspotQuotes') {
			if (
				!(await budget.drain(
					'contractBuyerRefreshes',
					ctx.db
						.query('contractBuyerRefreshes')
						.withIndex('by_contractId', (q) => q.eq('contractId', id))
				))
			)
				break;
			// Only queued rows can be retired here. Submitted/settled diagnostics keep their
			// attachment windows. A waiting queued row remains in the indexed range.
			if (
				!(await budget.drain(
					'hubspotQuotePushes',
					ctx.db
						.query('hubspotQuotePushes')
						.withIndex('by_contractId_and_state', (q) =>
							q.eq('contractId', id).eq('state', 'queued')
						),
					{
						beforeDelete: async (row) => {
							if (row.workId) await interactivePool.cancel(ctx, row.workId as WorkId);
							const runningUntil = quoteRunningUntil(row);
							if (runningUntil <= Date.now()) return true;
							retryDelay = Math.max(1, runningUntil - Date.now());
							return false;
						},
						afterDelete: async (row) => {
							if (row.fileId) await ctx.storage.delete(row.fileId);
						}
					}
				))
			)
				break;
			// operationReceipts survive individual contract deletion.
			return { done: true, phase };
		}
	}
	return { done: false, phase, cursor, retryDelay };
}
