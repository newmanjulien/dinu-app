import { v, type Infer } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { internalMutation, type MutationCtx } from '../_generated/server';
import {
	buildConcessionChangeSet,
	footprintAffectedByChanges
} from '../../lib/discussions/anchors';
import type { ValidationSourceFacts } from '../../lib/document/source/validation-source';
import { toDocumentOverlay } from '../../lib/playbook/document-overlay';
import { isRepItem } from '../../lib/playbook/model';
import { cleanupBudget, CLEANUP_DISCOVERY_PAGE_SIZE } from '../platform/lib/cleanup';
import { activeScheduledJob } from '../platform/lib/scheduledJobs';
import { discussionCleanupJob } from './lib/cleanupValidators';
import { chunkChangeSet, parseChangeSet } from './lib/cleanup';
import { writeDirectoryUnread } from '../contracts/lib/directory';
import type { HistoricalItem } from '../playbook/lib/itemRevisions';
import { snapshotReader } from '../templates/lib/versionReads';
import { accountMessage, accountThread } from './lib/capacity';

const THREAD_BATCH_SIZE = 4;
const RECOVERY_DELAY = 60_000;
const THREAD_PAGE_MAX_BYTES = 1024 * 1024;

export type PreloadedInvalidation = {
	itemsById?: ReadonlyMap<Id<'playbookItems'>, HistoricalItem>;
	facts?: ValidationSourceFacts;
};

/** O(1) unread sync via `by_contractId_and_hasUnread`. Every stored thread is live. */
export async function refreshDirectoryUnread(ctx: MutationCtx, contractId: Id<'contracts'>) {
	const unread = await ctx.db
		.query('discussionThreads')
		.withIndex('by_contractId_and_hasUnread', (q) =>
			q.eq('contractId', contractId).eq('hasUnread', true)
		)
		.first();
	await writeDirectoryUnread(ctx, contractId, Boolean(unread), true);
}

type CleanupJob = Omit<Doc<'discussionCleanupJobs'>, '_creationTime'>;
type NewCleanupJob = Infer<typeof discussionCleanupJob>;

async function scheduleCleanup(ctx: MutationCtx, job: CleanupJob) {
	const generation = job.generation + 1;
	const jobId = await ctx.scheduler.runAfter(0, internal.discussions.invalidation.clean, {
		jobId: job._id,
		generation
	});
	await ctx.db.patch('discussionCleanupJobs', job._id, {
		invalidation: job.invalidation,
		threadIds: job.threadIds,
		generation,
		jobId,
		dueAt: Date.now() + RECOVERY_DELAY
	});
}

/** Pending IDs stay durable until every message has been deleted and accounted for. */
async function drainMessages(
	ctx: MutationCtx,
	job: CleanupJob,
	budget: ReturnType<typeof cleanupBudget>
) {
	while (job.threadIds.length) {
		const threadId = job.threadIds[0];
		const done = await budget.drain(
			'discussionMessages',
			ctx.db
				.query('discussionMessages')
				.withIndex('by_threadId_and_reply', (q) => q.eq('threadId', threadId)),
			{
				beforeDelete: (message) => {
					if (message.companyId !== job.companyId || message.contractId !== job.contractId)
						throw new Error('Invalid discussion cleanup ownership.');
					return accountMessage(ctx, message, -1);
				}
			}
		);
		if (!done) return false;
		job.threadIds = job.threadIds.slice(1);
	}
	return true;
}

/** One whole native page per transaction; never advance past an unevaluated thread. */
async function advanceCleanup(ctx: MutationCtx, job: CleanupJob) {
	const budget = cleanupBudget(ctx);
	if (!(await drainMessages(ctx, job, budget))) {
		await scheduleCleanup(ctx, job);
		return;
	}
	if (!job.invalidation || job.invalidation.done) {
		await ctx.db.delete('discussionCleanupJobs', job._id);
		return;
	}
	if (await budget.exhausted()) {
		await scheduleCleanup(ctx, job);
		return;
	}
	const invalidation = job.invalidation;
	const page = await ctx.db
		.query('discussionThreads')
		.withIndex('by_contractId_and_contentRevision', (q) =>
			q.eq('contractId', job.contractId).lte('contentRevision', invalidation.maxContentRevision)
		)
		.paginate({
			cursor: invalidation.cursor,
			numItems: THREAD_BATCH_SIZE,
			maximumRowsRead: THREAD_BATCH_SIZE,
			maximumBytesRead: THREAD_PAGE_MAX_BYTES
		});
	const changes = parseChangeSet(invalidation.changeSet);
	for (const thread of page.page) {
		if (thread.companyId !== job.companyId)
			throw new Error('Invalid discussion cleanup ownership.');
		if (!footprintAffectedByChanges(thread.footprint, changes)) continue;
		await accountThread(ctx, thread, -1);
		await ctx.db.delete('discussionThreads', thread._id);
		job.threadIds.push(thread._id);
	}
	if (job.threadIds.length) await refreshDirectoryUnread(ctx, job.contractId);
	job.invalidation = { ...invalidation, cursor: page.continueCursor, done: page.isDone };
	if (await drainMessages(ctx, job, budget)) {
		if (job.invalidation.done) {
			await ctx.db.delete('discussionCleanupJobs', job._id);
			return;
		}
	}
	await scheduleCleanup(ctx, job);
}

async function startCleanup(ctx: MutationCtx, state: NewCleanupJob) {
	const id = await ctx.db.insert('discussionCleanupJobs', state);
	await advanceCleanup(ctx, { _id: id, ...state });
}

/** Delete the visible thread atomically; message overflow always has a recoverable owner. */
export async function deleteThreadAndMessages(ctx: MutationCtx, threadId: Id<'discussionThreads'>) {
	const thread = await ctx.db.get('discussionThreads', threadId);
	if (!thread) return;
	await accountThread(ctx, thread, -1);
	await ctx.db.delete('discussionThreads', threadId);
	await startCleanup(ctx, {
		companyId: thread.companyId,
		contractId: thread.contractId,
		threadIds: [threadId],
		generation: 0,
		dueAt: Date.now()
	});
}

export const clean = internalMutation({
	args: { jobId: v.id('discussionCleanupJobs'), generation: v.number() },
	returns: v.null(),
	handler: async (ctx, { jobId, generation }) => {
		const job = await ctx.db.get('discussionCleanupJobs', jobId);
		if (job?.generation === generation) await advanceCleanup(ctx, job);
		return null;
	}
});

export const resumeOne = internalMutation({
	args: { jobId: v.id('discussionCleanupJobs') },
	returns: v.null(),
	handler: async (ctx, { jobId }) => {
		const job = await ctx.db.get('discussionCleanupJobs', jobId);
		if (!job) return null;
		if (await activeScheduledJob(ctx, job.jobId))
			await ctx.db.patch('discussionCleanupJobs', jobId, { dueAt: Date.now() + RECOVERY_DELAY });
		else await scheduleCleanup(ctx, job);
		return null;
	}
});

/** Fixed-cutoff indexed discovery does not reclaim active native scheduler work. */
export const resume = internalMutation({
	args: { cursor: v.optional(v.union(v.string(), v.null())), until: v.optional(v.number()) },
	returns: v.null(),
	handler: async (ctx, { cursor, until = Date.now() }) => {
		const page = await ctx.db
			.query('discussionCleanupJobs')
			.withIndex('by_dueAt', (q) => q.lte('dueAt', until))
			.paginate({
				cursor: cursor ?? null,
				numItems: CLEANUP_DISCOVERY_PAGE_SIZE,
				maximumRowsRead: CLEANUP_DISCOVERY_PAGE_SIZE,
				maximumBytesRead: THREAD_PAGE_MAX_BYTES
			});
		for (const job of page.page) {
			try {
				await ctx.runMutation(internal.discussions.invalidation.resumeOne, { jobId: job._id });
			} catch (error) {
				console.error('Unable to resume discussion cleanup', job._id, error);
			}
		}
		if (!page.isDone)
			await ctx.scheduler.runAfter(0, internal.discussions.invalidation.resume, {
				cursor: page.continueCursor,
				until
			});
		return null;
	}
});

/** Hard-delete comments whose structural footprint overlaps approved Playbook concession changes. */
export async function deleteAffectedComments(
	ctx: MutationCtx,
	contract: Doc<'contracts'>,
	prevConcessions: Record<string, string>,
	nextConcessions: Record<string, string>,
	maxContentRevision: number,
	preloaded?: PreloadedInvalidation
) {
	const allItemIds = [
		...new Set([...Object.keys(prevConcessions), ...Object.keys(nextConcessions)])
	] as Id<'playbookItems'>[];
	const anyChanged = allItemIds.some((id) => prevConcessions[id] !== nextConcessions[id]);
	if (!anyChanged) return;

	const firstThread = await ctx.db
		.query('discussionThreads')
		.withIndex('by_contractId_and_contentRevision', (q) =>
			q.eq('contractId', contract._id).lte('contentRevision', maxContentRevision)
		)
		.first();
	if (!firstThread) return;

	const missingIds = allItemIds.filter((id) => !preloaded?.itemsById?.has(id));
	let facts = preloaded?.facts;
	const mergedItems = new Map<Id<'playbookItems'>, HistoricalItem>(preloaded?.itemsById);

	if (missingIds.length > 0 || !facts) {
		const reader = await snapshotReader(ctx, contract);
		const [loadedFacts, loadedItems] = await Promise.all([
			facts ? Promise.resolve(facts) : reader.readSourceFacts(),
			missingIds.length > 0 ? reader.readItemsByIds(missingIds) : Promise.resolve([])
		]);
		facts = loadedFacts;
		for (const item of loadedItems) mergedItems.set(item._id, item);
	}

	const overlays = allItemIds.flatMap((id) => {
		const item = mergedItems.get(id);
		return item && isRepItem(item) ? [toDocumentOverlay(item)] : [];
	});
	const changeSet = buildConcessionChangeSet(facts, prevConcessions, nextConcessions, overlays);
	const budget = cleanupBudget(ctx);
	const metrics = await ctx.meta.getTransactionMetrics();
	// Keep caller transactions free of native pagination; standalone cleanup workers own it.
	// Stored discussion capacity caps the probe at 4 MiB; preserve another 4 MiB for caller work.
	if (!(await budget.exhausted()) && metrics.bytesRead.remaining >= 8 * 1024 * 1024) {
		const threads = await ctx.db
			.query('discussionThreads')
			.withIndex('by_contractId_and_contentRevision', (q) =>
				q.eq('contractId', contract._id).lte('contentRevision', maxContentRevision)
			)
			.take(THREAD_BATCH_SIZE + 1);
		if (threads.length <= THREAD_BATCH_SIZE) {
			const threadIds: Id<'discussionThreads'>[] = [];
			for (const thread of threads) {
				if (thread.companyId !== contract.companyId)
					throw new Error('Invalid discussion cleanup ownership.');
				if (!footprintAffectedByChanges(thread.footprint, changeSet)) continue;
				await accountThread(ctx, thread, -1);
				await ctx.db.delete('discussionThreads', thread._id);
				threadIds.push(thread._id);
			}
			if (threadIds.length) {
				await refreshDirectoryUnread(ctx, contract._id);
				await startCleanup(ctx, {
					companyId: contract.companyId,
					contractId: contract._id,
					threadIds,
					generation: 0,
					dueAt: Date.now()
				});
			}
			return;
		}
	}
	// Chunks avoid both the document-size and 8192-entry array limits; recovery never carries
	// changes in scheduler args. Large criteria reserve room for all future job progress.
	for (const chunk of chunkChangeSet(changeSet)) {
		const state: NewCleanupJob = {
			companyId: contract.companyId,
			contractId: contract._id,
			invalidation: { maxContentRevision, changeSet: chunk, cursor: null, done: false },
			threadIds: [],
			generation: 0,
			dueAt: Date.now()
		};
		const id = await ctx.db.insert('discussionCleanupJobs', state);
		await scheduleCleanup(ctx, { _id: id, ...state });
	}
}
