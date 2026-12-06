import { internal } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { activeScheduledJob } from './scheduledJobs';

type CleanupJob = Doc<'cleanupJobs'>;
export type ContractCleanupJob = Extract<CleanupJob, { kind: 'contract' }>;
export type CompanyCleanupJob = Extract<CleanupJob, { kind: 'company' }>;
export type AccountCleanupJob = Extract<CleanupJob, { kind: 'account' }>;
export const CLEANUP_RECOVERY_DELAY = 60_000;

export async function scheduleCleanup(
	ctx: MutationCtx,
	job: Pick<CleanupJob, '_id' | 'generation'>,
	delay = 0
) {
	const generation = job.generation + 1;
	const jobId = await ctx.scheduler.runAfter(delay, internal.platform.cleanup.clean, {
		jobId: job._id,
		generation
	});
	await ctx.db.patch('cleanupJobs', job._id, {
		generation,
		jobId,
		dueAt: Date.now() + delay + CLEANUP_RECOVERY_DELAY
	});
}

/** A recovery sweep never steals pending/in-progress native work. */
export async function ensureCleanupScheduled(ctx: MutationCtx, job: CleanupJob) {
	if (await activeScheduledJob(ctx, job.jobId)) {
		await ctx.db.patch('cleanupJobs', job._id, { dueAt: Date.now() + CLEANUP_RECOVERY_DELAY });
		return;
	}
	await scheduleCleanup(ctx, job);
}
