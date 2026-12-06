import { credentialConnection } from './credentials';
import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { sameDestination } from './destinations';

export const CLAIM_MS = 5 * 60_000;
export const OBSERVATION_MS = 24 * 60 * 60_000;
export function observationExpired(event: Doc<'hubspotEvents'>, now: number) {
	return Boolean(
		event.dispatch && now >= (event.dispatchedAt ?? event._creationTime) + OBSERVATION_MS
	);
}
/** Projection absence is not deletion. All readers run in the caller's transaction. */
export async function deliveryFacts(ctx: QueryCtx, event: Doc<'hubspotEvents'>) {
	const directory = await ctx.db
		.query('contractDirectory')
		.withIndex('by_contractId', (q) => q.eq('contractId', event.contractId))
		.unique();
	const root = directory ? null : await ctx.db.get('contracts', event.contractId);
	const current = directory ?? (root ? { companyId: root.companyId, hubspot: root.hubspot } : null);
	const connection = await credentialConnection(ctx, event.destination.connectionId);
	const accountValid = Boolean(
		connection &&
		connection.companyId === event.companyId &&
		connection.accountId === event.destination.accountId
	);
	const linkValid =
		(!current ||
			(current.companyId === event.companyId &&
				sameDestination(current.hubspot, event.destination) &&
				current.hubspot?.availability === 'available')) &&
		!event.linkUnavailable;
	return { connection, accountValid, linkValid };
}
export function deliveryMode(
	event: Doc<'hubspotEvents'>,
	facts: Awaited<ReturnType<typeof deliveryFacts>>,
	now: number
) {
	if (!facts.connection || facts.connection.status === 'retiring') return 'retired';
	if (observationExpired(event, now) && !event.operatorObservation) return 'attention';
	if (!event.dispatch && !facts.linkValid) return 'paused';
	if (!facts.accountValid || facts.connection?.status !== 'connected') return 'blocked';
	return event.dispatch ? 'observe' : 'fresh';
}
