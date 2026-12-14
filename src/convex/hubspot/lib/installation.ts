import { apiError } from '../../platform/lib/apiErrors';
import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';

export async function installation(ctx: QueryCtx, companyId: Id<'companies'>) {
	const row = await ctx.db
		.query('hubspotConnections')
		.withIndex('by_companyId', (q) => q.eq('companyId', companyId))
		.unique();
	return row?.status === 'retiring' ? null : row;
}

export async function lifecycle(ctx: QueryCtx, companyId: Id<'companies'>) {
	return (await ctx.db.get('companies', companyId))?.hubspot;
}

export async function activeDestination(
	ctx: QueryCtx,
	companyId: Id<'companies'>,
	destination:
		import('convex/values').Infer<typeof import('./validators').hubspotDestination> | undefined
) {
	if (!destination) return null;
	const row = await ctx.db.get('hubspotConnections', destination.connectionId);
	return row &&
		row.status !== 'retiring' &&
		row.companyId === companyId &&
		row.accountId === destination.accountId
		? row
		: null;
}

export async function otherAttachments(
	ctx: QueryCtx,
	accountId: string,
	companyId: Id<'companies'>
) {
	// Two rows suffice: at most one current connection belongs to this company.
	for (const status of ['connected', 'reconnect'] as const) {
		const rows = await ctx.db
			.query('hubspotConnections')
			.withIndex('by_accountId_and_status', (q) =>
				q.eq('accountId', accountId).eq('status', status)
			)
			.take(2);
		if (rows.some((row) => row.companyId !== companyId)) return true;
	}
	return false;
}

export async function requireInstallAllowed(
	ctx: QueryCtx,
	companyId: Id<'companies'>,
	accountId?: string
) {
	const state = await lifecycle(ctx, companyId);
	const removal = state?.removalId ? await ctx.db.get('hubspotRemovals', state.removalId) : null;
	if (removal && (!removal.done || removal.blocking))
		throw apiError(
			'PRECONDITION',
			'HubSpot removal is still being resolved. Check its status before installing.'
		);
	if (accountId) {
		const locked = await ctx.db
			.query('hubspotRemovals')
			.withIndex('by_accountId_and_blocking', (q) =>
				q.eq('accountId', accountId).eq('blocking', true)
			)
			.first();
		if (locked)
			throw apiError('VALIDATION', 'HubSpot removal is still being resolved for this account.');
	}
	return state;
}
