import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';

/** Epoch invalidation fences pending OAuth callbacks and workers in the same transaction. */
export async function disableQuotes(ctx: MutationCtx, row: Doc<'hubspotConnections'>) {
	if (row.quotes)
		await ctx.db.patch('hubspotConnections', row._id, {
			quotes: { ...row.quotes, enabled: false, epoch: row.quotes.epoch + 1 }
		});
}
