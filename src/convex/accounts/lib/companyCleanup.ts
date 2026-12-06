import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { cleanupBudget } from '../../platform/lib/cleanup';
import { companyCleanupPhases as phases } from '../../platform/lib/cleanupValidators';
import { CLEANUP_RECOVERY_DELAY, type CompanyCleanupJob } from '../../platform/lib/cleanupJobs';
import { cancelScheduledJob } from '../../platform/lib/scheduledJobs';
import { RETIRED_DELIVERY_RECHECK, retireDelivery } from '../../email/deliveries';
import { retireCompanyHubSpot } from '../../hubspot/cleanup';
import { cleanupCompanyOperations } from '../../platform/operationReceipts';
import { cleanupCompanyExports } from '../../exports/contracts';
import { clearBuyerRefresh } from '../../contracts/lib/state';
import { drainContractTree } from '../../contracts/lib/cleanup';
import { removeDirectoryEntry } from '../../contracts/lib/directory';
import { drainPendingUploads } from '../../platform/lib/storage';

// Deep contract leaves are traversed by the shared tree, never by tenant-wide scans.
type Budget = ReturnType<typeof cleanupBudget>;
type Phase = CompanyCleanupJob['phase'];
type PhaseResult = { drained: boolean; retryDelay?: number };
const templateQueries = {
	playbookItems: (ctx: MutationCtx, id: Id<'companies'>) =>
		ctx.db
			.query('playbookItems')
			.withIndex('by_companyId_and_audience', (q) => q.eq('companyId', id)),
	templateVersions: (ctx: MutationCtx, id: Id<'companies'>) =>
		ctx.db.query('templateVersions').withIndex('by_companyId', (q) => q.eq('companyId', id)),
	currentTemplate: (ctx: MutationCtx, id: Id<'companies'>) =>
		ctx.db.query('currentTemplate').withIndex('by_companyId', (q) => q.eq('companyId', id)),
	playbookItemRevisions: (ctx: MutationCtx, id: Id<'companies'>) =>
		ctx.db.query('playbookItemRevisions').withIndex('by_companyId', (q) => q.eq('companyId', id))
};
async function drainByCompany(
	ctx: MutationCtx,
	companyId: Id<'companies'>,
	budget: Budget,
	tables: readonly (keyof typeof templateQueries)[]
) {
	for (const table of tables)
		if (!(await budget.drain(table, templateQueries[table](ctx, companyId)))) return false;
	return true;
}
const phaseHandlers: Record<
	Exclude<Phase, 'contractJobs' | 'contracts' | 'company'>,
	(ctx: MutationCtx, companyId: Id<'companies'>, budget: Budget) => Promise<PhaseResult>
> = {
	invitations: async (ctx, companyId, budget) => ({
		drained: await budget.drain(
			'invitations',
			ctx.db
				.query('invitations')
				.withIndex('by_companyId_and_status', (q) => q.eq('companyId', companyId))
		)
	}),
	pendingUploads: async (ctx, companyId, budget) => ({
		drained: await drainPendingUploads(ctx, { kind: 'company', companyId }, budget)
	}),
	hubspot: (ctx, companyId, budget) => retireCompanyHubSpot(ctx, companyId, budget),
	deliveries: async (ctx, companyId, budget) => {
		let retryDelay = 0;
		const drained = await budget.drain(
			'emailDeliveries',
			ctx.db
				.query('emailDeliveries')
				.withIndex('by_companyId', (q) => q.eq('companyId', companyId)),
			{
				beforeDelete: async (row) => {
					if ((await retireDelivery(ctx, row)) === 'ready') return true;
					retryDelay = RETIRED_DELIVERY_RECHECK;
					return false;
				}
			}
		);
		return { drained, retryDelay };
	},
	operationReceipts: async (ctx, companyId, budget) => ({
		drained: await cleanupCompanyOperations(ctx, companyId, budget)
	}),
	exports: async (ctx, companyId, budget) => ({
		drained: await cleanupCompanyExports(ctx, companyId, budget)
	}),
	templateData: async (ctx, companyId, budget) => ({
		drained:
			(await budget.drain(
				'templateSourceCertificates',
				ctx.db
					.query('templateSourceCertificates')
					.withIndex('by_companyId_and_templateSourceId', (q) => q.eq('companyId', companyId))
			)) &&
			(await budget.drain(
				'templateSourceValidationChunks',
				ctx.db
					.query('templateSourceValidationChunks')
					.withIndex('by_companyId_and_templateSourceId_and_order', (q) =>
						q.eq('companyId', companyId)
					)
			)) &&
			(await budget.drain(
				'templateSourceChunks',
				ctx.db
					.query('templateSourceChunks')
					.withIndex('by_companyId_and_templateSourceId_and_order', (q) =>
						q.eq('companyId', companyId)
					)
			)) &&
			(await drainByCompany(ctx, companyId, budget, [
				'playbookItems',
				'templateVersions',
				'currentTemplate'
			])) &&
			(await budget.drain(
				'templateSources',
				ctx.db
					.query('templateSources')
					.withIndex('by_companyId_and_state', (q) => q.eq('companyId', companyId)),
				{
					afterDelete: async (row) => {
						if (row.source === 'docx') await ctx.storage.delete(row.originalFileId);
					}
				}
			)) &&
			(await drainByCompany(ctx, companyId, budget, ['playbookItemRevisions']))
	}),
	csmBookings: async (ctx, companyId, budget) => ({
		drained: await budget.drain(
			'csmBookings',
			ctx.db
				.query('csmBookings')
				.withIndex('by_companyId_and_mode', (q) => q.eq('companyId', companyId))
		)
	}),
	memberships: async (ctx, companyId, budget) => ({
		drained: await budget.drain(
			'memberships',
			ctx.db.query('memberships').withIndex('by_companyId', (q) => q.eq('companyId', companyId))
		)
	})
};

/** Drain orphaned contract jobs before live roots; a root is always replaced atomically
 * with its contract job. Returning after a child drain prevents a second native page.
 */
export async function drainCompany(ctx: MutationCtx, job: CompanyCleanupJob) {
	const companyId = job.companyId;
	const budget = cleanupBudget(ctx);
	let phase = job.phase;
	let retryDelay = 0;
	while (!(await budget.exhausted())) {
		if (phase === 'contractJobs') {
			const child = await ctx.db
				.query('cleanupJobs')
				.withIndex('by_companyId_and_kind', (q) =>
					q.eq('companyId', companyId).eq('kind', 'contract')
				)
				.first();
			if (!child) {
				phase = 'contracts';
				continue;
			}
			if (child.kind !== 'contract') throw new Error('Invalid contract cleanup ownership.');
			await cancelScheduledJob(ctx, child.jobId);
			const result = await drainContractTree(ctx, child, budget);
			if (result.done) await ctx.db.delete('cleanupJobs', child._id);
			else
				await ctx.db.patch('cleanupJobs', child._id, {
					phase: result.phase,
					cursor: result.cursor,
					generation: child.generation + 1,
					jobId: undefined,
					dueAt: Date.now() + (result.retryDelay ?? 0) + CLEANUP_RECOVERY_DELAY
				});
			await ctx.db.patch('cleanupJobs', job._id, { phase });
			return { done: false, retryDelay: result.retryDelay ?? 0 };
		}
		if (phase === 'contracts') {
			const root = await ctx.db
				.query('contracts')
				.withIndex('by_companyId', (q) => q.eq('companyId', companyId))
				.first();
			if (root) {
				await clearBuyerRefresh(ctx, root._id);
				await removeDirectoryEntry(ctx, root._id);
				await ctx.db.delete('contracts', root._id);
				await ctx.db.insert('cleanupJobs', {
					kind: 'contract',
					companyId,
					contractId: root._id,
					phase: 'deliveries',
					generation: 0,
					dueAt: Date.now() + CLEANUP_RECOVERY_DELAY
				});
				phase = 'contractJobs';
				continue;
			}
			// Directory roots are small and tenant indexed; erase any historical dangling card.
			if (
				!(await budget.drain(
					'contractDirectory',
					ctx.db
						.query('contractDirectory')
						.withIndex('by_companyId_and_hasUnreadComment_and_savedAt_and_createdAt', (q) =>
							q.eq('companyId', companyId)
						)
				))
			)
				break;
			phase = 'operationReceipts';
			continue;
		}
		if (phase === 'company') {
			const company = await ctx.db.get('companies', companyId);
			if (company) await ctx.db.delete('companies', companyId);
			if (company?.avatarId) await ctx.storage.delete(company.avatarId);
			// The permanent tombstone was admitted at confirmed deletion, before this job.
			return { done: true, retryDelay: 0 };
		}
		const result = await phaseHandlers[phase](ctx, companyId, budget);
		if (!result.drained) {
			retryDelay = result.retryDelay ?? 0;
			break;
		}
		phase = phases[phases.indexOf(phase) + 1];
	}
	await ctx.db.patch('cleanupJobs', job._id, { phase });
	return { done: false, retryDelay };
}
