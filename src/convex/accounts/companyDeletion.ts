import { paginationResultValidator } from 'convex/server';
import { v } from 'convex/values';
import type { MutationCtx } from '../_generated/server';
import { internalMutation, internalQuery } from '../_generated/server';
import { DELETING_RECOVERY_DELAY, RECONCILIATION_PAGE_SIZE } from './lib/deletionPolicy';
import { deletingCompanyRecord } from './lib/deletionValidators';
import { ensureCleanupScheduled, scheduleCleanup } from '../platform/lib/cleanupJobs';

/** Only an explicit pre-Clerk company hold authorizes irreversible tenant erasure. */
export async function confirmAccountDeletion(ctx: MutationCtx, issuer: string, clerkId: string) {
	const company = await ctx.db
		.query('companies')
		.withIndex('by_deletion_issuer_and_deletion_clerkId', (q) =>
			q.eq('deletion.issuer', issuer).eq('deletion.clerkId', clerkId)
		)
		.unique();
	if (!company) return;
	const existing = await ctx.db
		.query('cleanupJobs')
		.withIndex('by_companyId_and_kind', (q) => q.eq('companyId', company._id).eq('kind', 'company'))
		.unique();
	if (existing) {
		await ensureCleanupScheduled(ctx, existing);
		return;
	}
	if (company.deletion?.status !== 'deleting') return;
	await ctx.db.insert('deletionTombstones', {
		kind: 'company',
		key: company._id,
		deletedAt: Date.now()
	});
	const id = await ctx.db.insert('cleanupJobs', {
		kind: 'company',
		companyId: company._id,
		phase: 'invitations',
		generation: 0
	});
	await ctx.db.patch('companies', company._id, {
		deletion: { status: 'cleaning', issuer, clerkId }
	});
	await scheduleCleanup(ctx, { _id: id, generation: 0 });
}

export const pending = internalQuery({
	args: { cursor: v.union(v.string(), v.null()) },
	returns: paginationResultValidator(deletingCompanyRecord),
	handler: async (ctx, { cursor }) => {
		const result = await ctx.db
			.query('companies')
			.withIndex('by_deletion_status_and_deletion_requestedAt', (q) =>
				q.eq('deletion.status', 'deleting')
			)
			.paginate({
				cursor,
				numItems: RECONCILIATION_PAGE_SIZE,
				maximumRowsRead: RECONCILIATION_PAGE_SIZE,
				maximumBytesRead: 2 * 1024 * 1024
			});
		return {
			...result,
			page: result.page.flatMap((company) => {
				const hold = company.deletion;
				return hold?.status === 'deleting'
					? [
							{
								id: company._id,
								executionId: hold.executionId,
								requestedAt: hold.requestedAt,
								issuer: hold.issuer,
								clerkId: hold.clerkId
							}
						]
					: [];
			})
		};
	}
});
export const getDeleting = internalQuery({
	args: { id: v.id('companies') },
	returns: v.union(deletingCompanyRecord, v.null()),
	handler: async (ctx, { id }) => {
		const company = await ctx.db.get('companies', id);
		const hold = company?.deletion;
		return company && hold?.status === 'deleting'
			? {
					id: company._id,
					executionId: hold.executionId,
					requestedAt: hold.requestedAt,
					issuer: hold.issuer,
					clerkId: hold.clerkId
				}
			: null;
	}
});
export const releaseStaleDeleting = internalMutation({
	args: { id: v.id('companies'), executionId: v.string() },
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const company = await ctx.db.get('companies', args.id);
		const hold = company?.deletion;
		if (
			hold?.status !== 'deleting' ||
			hold.executionId !== args.executionId ||
			hold.requestedAt + DELETING_RECOVERY_DELAY > Date.now()
		)
			return false;
		await ctx.db.patch('companies', args.id, { deletion: undefined });
		return true;
	}
});
