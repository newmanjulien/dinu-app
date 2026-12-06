import { internal } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';

export const conclusiveQuote = (row: Pick<Doc<'hubspotQuotePushes'>, 'state'>) =>
	['verified', 'rejected', 'retired'].includes(row.state);

/** Unresolved evidence survives its deadline; a later conclusion schedules expiry again. */
export async function scheduleQuoteFailureExpiry(
	ctx: MutationCtx,
	row: Pick<Doc<'hubspotQuotePushes'>, '_id' | 'state' | 'providerFailure'>
) {
	if (!row.providerFailure || !conclusiveQuote(row)) return;
	await ctx.scheduler.runAt(
		Math.max(Date.now(), row.providerFailure.expiresAt),
		internal.hubspot.quotes.expireFailure,
		{ id: row._id, expiresAt: row.providerFailure.expiresAt }
	);
}
