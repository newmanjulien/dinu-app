import { internal } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import { env, type MutationCtx } from '../../_generated/server';
import { availableCompany } from '../../accounts/lib/auth';
import { CLAIM_MS, deliveryFacts, deliveryMode } from './deliveryPolicy';
import { backgroundPool } from './pools';

/** INVARIANT: Completion owns continuation; queued work has no running lease. */
export async function enqueueDelivery(ctx: MutationCtx, row: Doc<'hubspotEvents'>) {
	if (
		row.workId ||
		!['pending', 'uncertain', 'working', 'blocked'].includes(row.status) ||
		env.HUBSPOT_ENABLED !== 'true' ||
		env.HUBSPOT_DELIVERY_ENABLED !== 'true' ||
		!(await availableCompany(ctx, row.companyId))
	)
		return;
	const now = Date.now();
	const mode = deliveryMode(row, await deliveryFacts(ctx, row), now);
	if (mode !== 'fresh' && mode !== 'observe') {
		await ctx.db.patch('hubspotEvents', row._id, {
			status: mode,
			dueAt: now + CLAIM_MS,
			diagnostic:
				mode === 'paused'
					? 'Linked HubSpot deal unavailable or replaced'
					: mode === 'attention'
						? 'Original write observation horizon ended'
						: 'Reconnect HubSpot'
		});
		return;
	}
	const execution = crypto.randomUUID();
	const runAt = Math.max(now, row.dueAt);
	const workId = await backgroundPool.enqueueAction(
		ctx,
		internal.hubspot.sender.send,
		{ id: row._id, execution },
		{
			runAt,
			retry: false,
			onComplete: internal.hubspot.delivery.completed,
			context: { id: row._id, execution }
		}
	);
	await ctx.db.patch('hubspotEvents', row._id, {
		execution,
		workId,
		claim: undefined,
		leaseUntil: undefined,
		status: row.dispatch ? 'uncertain' : 'pending',
		dueAt: runAt + CLAIM_MS
	});
}
