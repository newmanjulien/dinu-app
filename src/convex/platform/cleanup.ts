import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation } from '../_generated/server';
import { drainContractTree } from '../contracts/lib/cleanup';
import { drainCompany } from '../accounts/lib/companyCleanup';
import { drainAccount, releaseRecoveryHold } from '../accounts/lib/accountCleanup';
import { CLEANUP_DISCOVERY_PAGE_SIZE } from './lib/cleanup';
import { CLEANUP_RECOVERY_DELAY, ensureCleanupScheduled, scheduleCleanup } from './lib/cleanupJobs';

/** One queue owns scheduling/recovery; domain drainers only advance durable progress. */
export const clean = internalMutation({
	args: { jobId: v.id('cleanupJobs'), generation: v.number() },
	returns: v.null(),
	handler: async (ctx, { jobId, generation }) => {
		const job = await ctx.db.get('cleanupJobs', jobId);
		if (!job || job.generation !== generation) return null;
		if (job.kind === 'contract') {
			const company = await ctx.db.get('companies', job.companyId);
			if (company?.deletion?.status === 'cleaning') {
				// The parent drains this child with its shared budget. Never race two chains.
				const parent = await ctx.db
					.query('cleanupJobs')
					.withIndex('by_companyId_and_kind', (q) =>
						q.eq('companyId', job.companyId).eq('kind', 'company')
					)
					.unique();
				if (!parent) throw new Error('Company erasure is missing its cleanup job.');
				await ensureCleanupScheduled(ctx, parent);
				await ctx.db.patch('cleanupJobs', jobId, {
					jobId: undefined,
					dueAt: Date.now() + CLEANUP_RECOVERY_DELAY
				});
				return null;
			}
			const result = await drainContractTree(ctx, job);
			if (result.done) await ctx.db.delete('cleanupJobs', jobId);
			else {
				await ctx.db.patch('cleanupJobs', jobId, { phase: result.phase, cursor: result.cursor });
				await scheduleCleanup(ctx, job, result.retryDelay ?? 0);
			}
		} else if (job.kind === 'company') {
			const result = await drainCompany(ctx, job);
			if (result.done) await ctx.db.delete('cleanupJobs', jobId);
			else await scheduleCleanup(ctx, job, result.retryDelay);
		} else {
			const result = await drainAccount(ctx, job);
			if (result.done) await ctx.db.delete('cleanupJobs', jobId);
			else if (result.held)
				await ctx.db.patch('cleanupJobs', jobId, { jobId: undefined, dueAt: undefined });
			else await scheduleCleanup(ctx, job);
		}
		return null;
	}
});

export const resumeOne = internalMutation({
	args: { jobId: v.id('cleanupJobs') },
	returns: v.null(),
	handler: async (ctx, { jobId }) => {
		const job = await ctx.db.get('cleanupJobs', jobId);
		if (!job) return null;
		if (job.kind === 'account' && !(await releaseRecoveryHold(ctx, job))) {
			await ctx.db.patch('cleanupJobs', jobId, { dueAt: undefined });
			return null;
		}
		await ensureCleanupScheduled(ctx, job);
		return null;
	}
});

/** Fixed-cutoff pages cannot recirculate rescheduled jobs and cannot starve later rows. */
export const resume = internalMutation({
	args: { cursor: v.optional(v.string()), until: v.optional(v.number()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		const until = args.until ?? Date.now();
		const page = await ctx.db
			.query('cleanupJobs')
			.withIndex('by_dueAt', (q) => q.gte('dueAt', 0).lte('dueAt', until))
			.paginate({
				cursor: args.cursor ?? null,
				numItems: CLEANUP_DISCOVERY_PAGE_SIZE,
				maximumRowsRead: CLEANUP_DISCOVERY_PAGE_SIZE,
				maximumBytesRead: 1024 * 1024
			});
		for (const job of page.page) {
			try {
				await ctx.runMutation(internal.platform.cleanup.resumeOne, { jobId: job._id });
			} catch (error) {
				console.error('Unable to resume deletion cleanup', job._id, error);
			}
		}
		if (!page.isDone)
			await ctx.scheduler.runAfter(0, internal.platform.cleanup.resume, {
				until,
				cursor: page.continueCursor
			});
		return null;
	}
});

export const resumeHeldOne = internalMutation({
	args: { tombstoneId: v.id('deletionTombstones') },
	returns: v.null(),
	handler: async (ctx, { tombstoneId }) => {
		const job = await ctx.db
			.query('cleanupJobs')
			.withIndex('by_tombstoneId', (q) => q.eq('tombstoneId', tombstoneId))
			.unique();
		if (job?.kind === 'account' && (await releaseRecoveryHold(ctx, job)))
			await ensureCleanupScheduled(ctx, job);
		return null;
	}
});
/** Operator assignment is an immediate wakeup; this bounded pass recovers a lost wakeup. */
export const resumeHeld = internalMutation({
	args: { cursor: v.optional(v.string()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		const page = await ctx.db
			.query('deletionTombstones')
			.withIndex('by_recoveryCompanyId', (q) => q.gt('recoveryCompanyId', undefined))
			.paginate({
				cursor: args.cursor ?? null,
				numItems: CLEANUP_DISCOVERY_PAGE_SIZE,
				maximumRowsRead: CLEANUP_DISCOVERY_PAGE_SIZE,
				maximumBytesRead: 1024 * 1024
			});
		for (const tombstone of page.page) {
			try {
				await ctx.runMutation(internal.platform.cleanup.resumeHeldOne, {
					tombstoneId: tombstone._id
				});
			} catch (error) {
				console.error('Unable to resume held account cleanup', tombstone._id, error);
			}
		}
		if (!page.isDone)
			await ctx.scheduler.runAfter(0, internal.platform.cleanup.resumeHeld, {
				cursor: page.continueCursor
			});
		return null;
	}
});
