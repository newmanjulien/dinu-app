import { deleteCredentials } from './lib/credentials';
import { quoteRunningUntil } from './lib/quoteValidators';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { MutationCtx } from '../_generated/server';
import { internalMutation } from '../_generated/server';
import type { Id } from '../_generated/dataModel';
import { cleanupBudget } from '../platform/lib/cleanup';
import { backgroundPool, interactivePool } from './lib/pools';
import type { WorkId } from '@convex-dev/workpool';
import { detachRemoval } from './lib/removals';

export async function retireCompanyHubSpot(
	ctx: MutationCtx,
	companyId: Id<'companies'>,
	budget = cleanupBudget(ctx)
) {
	let retryDelay = 0;
	if (
		!(await budget.drain(
			'hubspotQuotePushes',
			ctx.db
				.query('hubspotQuotePushes')
				.withIndex('by_companyId', (q) => q.eq('companyId', companyId)),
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
		return { drained: false, retryDelay };
	// Detach in place: late provider results keep this ID, while tenant-indexed cleanup advances.
	if (await budget.exhausted()) return { drained: false, retryDelay };
	const removals = await ctx.db
		.query('hubspotRemovals')
		.withIndex('by_companyId', (q) => q.eq('companyId', companyId))
		.take(25);
	for (const removal of removals) {
		await detachRemoval(ctx, removal);
		if (await budget.exhausted()) return { drained: false, retryDelay };
	}
	if (removals.length === 25) return { drained: false, retryDelay };
	// Removing credentials first fences every subsequent provider request. In-progress requests have a fixed timeout.
	if (
		!(await budget.drain(
			'hubspotConnections',
			ctx.db
				.query('hubspotConnections')
				.withIndex('by_companyId', (q) => q.eq('companyId', companyId)),
			{
				beforeDelete: async (row) => {
					await deleteCredentials(ctx, row._id);
					return true;
				}
			}
		))
	)
		return { drained: false, retryDelay };
	if (
		!(await budget.drain(
			'hubspotEvents',
			ctx.db.query('hubspotEvents').withIndex('by_companyId', (q) => q.eq('companyId', companyId)),
			{
				beforeDelete: async (row) => {
					if (row.workId) await backgroundPool.cancel(ctx, row.workId as WorkId);
					if (row.leaseUntil && row.leaseUntil + 30_000 > Date.now()) {
						retryDelay = Math.max(1, row.leaseUntil + 30_000 - Date.now());
						return false;
					}
					return true;
				}
			}
		))
	)
		return { drained: false, retryDelay };
	if (
		!(await budget.drain(
			'hubspotOAuthStates',
			ctx.db
				.query('hubspotOAuthStates')
				.withIndex('by_companyId', (q) => q.eq('companyId', companyId))
		))
	)
		return { drained: false, retryDelay };
	return { drained: true, retryDelay: 0 };
}
export const expireStates = internalMutation({
	args: { until: v.optional(v.number()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		const until = args.until ?? Date.now();
		const done = await cleanupBudget(ctx).drain(
			'hubspotOAuthStates',
			ctx.db.query('hubspotOAuthStates').withIndex('by_expiresAt', (q) => q.lte('expiresAt', until))
		);
		if (!done) await ctx.scheduler.runAfter(0, internal.hubspot.cleanup.expireStates, { until });
		return null;
	}
});
