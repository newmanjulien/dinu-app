import type { Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';

export async function activeScheduledJob(ctx: QueryCtx, id?: Id<'_scheduled_functions'>) {
	const job = id ? await ctx.db.system.get('_scheduled_functions', id) : null;
	return job?.state.kind === 'pending' || job?.state.kind === 'inProgress';
}

export async function cancelScheduledJob(ctx: MutationCtx, id?: Id<'_scheduled_functions'>) {
	if (!id) return;
	const job = await ctx.db.system.get('_scheduled_functions', id);
	if (job?.state.kind === 'pending') await ctx.scheduler.cancel(id);
}
