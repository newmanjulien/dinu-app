import { apiError } from '../../platform/lib/apiErrors';
import { ConvexError, type Infer } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Id } from '../../_generated/dataModel';
import type { ActionCtx } from '../../_generated/server';
import { workBlockMessage } from '../../../lib/contracts/work-policy';
import { connectionToken, readDeal } from './api';
import { sameDestination } from './destinations';
import type { CredentialConnection } from './credentials';
import type { hubspotDestination, hubspotLink } from './validators';

type Request = { membershipId: Id<'memberships'>; contractId: Id<'contracts'> };
type Health = {
	status: 'available' | 'unavailable' | 'indeterminate';
	generation?: number;
};

export async function checkDealHealth(
	ctx: ActionCtx,
	args: Request,
	target: { connection: CredentialConnection; link: Infer<typeof hubspotLink> } | null
): Promise<Health> {
	if (!target) return { status: 'indeterminate' };
	const generation = target.link.generation;
	if (target.link.availability === 'unavailable') return { status: 'unavailable', generation };
	let connection = target.connection;
	try {
		connection = await connectionToken(ctx, connection);
		if (await readDeal(ctx, connection, target.link.dealId))
			return { status: 'available', generation };
	} catch {
		// Credential, scope and transport failures never establish object loss.
		return { status: 'indeterminate', generation };
	}
	const marked = await ctx.runMutation(internal.hubspot.deals.unavailable, {
		...args,
		link: target.link,
		credentialGeneration: connection.generation
	});
	return { status: marked ? 'unavailable' : 'indeterminate', generation };
}

export async function preflightDeal(
	ctx: ActionCtx,
	args: Request,
	destination: Infer<typeof hubspotDestination> | undefined
) {
	if (!destination) return;
	const target = await ctx.runQuery(internal.hubspot.deals.checkTarget, args);
	// INVARIANT: Preflight checks only the prepared link; the final mutation fences it again.
	if (target && !sameDestination(target.link, destination))
		throw apiError('CONFLICT', 'The linked HubSpot deal changed. Prepare a new request.');
	const health = await checkDealHealth(ctx, args, target);
	if (health.status === 'unavailable')
		throw new ConvexError({
			code: 'deal-unavailable',
			message: workBlockMessage('deal-unavailable')
		});
}
