import type { WorkId } from '@convex-dev/workpool';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { deleteCredentials } from './credentials';
import { lifecycle, otherAttachments } from './installation';
import { disableQuotes } from './quoteSettings';
import { backgroundPool } from './pools';

export const REQUEST_RESERVE = 30_000;
export const PROVIDER_LEASE = 90_000;

export async function scheduleRemoval(ctx: MutationCtx, id: Id<'hubspotRemovals'>, delay = 0) {
	const dueAt = Date.now() + delay;
	await ctx.db.patch('hubspotRemovals', id, { dueAt });
	await ctx.scheduler.runAt(dueAt, internal.hubspot.uninstall.progress, { id, dueAt });
}

export async function retireInstallation(
	ctx: MutationCtx,
	connection: Doc<'hubspotConnections'>,
	actorId: Id<'profiles'>
) {
	const prior = await ctx.db
		.query('hubspotRemovals')
		.withIndex('by_connectionId', (q) => q.eq('connectionId', connection._id))
		.unique();
	if (prior) return prior._id;
	const state = await lifecycle(ctx, connection.companyId);
	const shared = await otherAttachments(ctx, connection.accountId, connection.companyId);
	const id = await ctx.db.insert('hubspotRemovals', {
		companyId: connection.companyId,
		connectionId: connection._id,
		accountId: connection.accountId,
		actorId,
		createdAt: Date.now(),
		provider: shared ? 'shared' : 'pending',
		blocking: !shared,
		detached: false,
		done: false,
		phase: 'quotes',
		cursor: null
	});
	await ctx.db.patch('hubspotConnections', connection._id, { status: 'retiring' });
	await disableQuotes(ctx, connection);
	// INVARIANT: Uninstall invalidates OAuth immediately; no worker can reconnect the old installation.
	await ctx.db.patch('companies', connection.companyId, {
		hubspot: { version: (state?.version ?? 0) + 1, removalId: id }
	});
	await scheduleRemoval(ctx, id);
	return id;
}

/** Recovery never dispatches a second DELETE; detached account evidence has no tenant authority. */
export async function advanceProvider(ctx: MutationCtx, removal: Doc<'hubspotRemovals'>) {
	const elapsed = (removal.dispatchedAt ?? 0) + PROVIDER_LEASE <= Date.now();
	if (removal.provider === 'dispatched' && elapsed) {
		const started = removal.deleteStartedAt !== undefined;
		const changes = {
			provider: started ? ('unknown' as const) : ('attention' as const),
			...(!started ? { settledAt: Date.now() } : {}),
			diagnostic: 'Provider removal did not complete; verify the installation in HubSpot'
		};
		await ctx.db.patch('hubspotRemovals', removal._id, changes);
		removal = { ...removal, ...changes };
	}
	const terminal = removal.provider !== 'pending' && removal.provider !== 'dispatched';
	const settled = removal.settledAt !== undefined || removal.dispatchedAt === undefined || elapsed;
	if (terminal && settled && (removal.detached || removal.done)) {
		if (removal.detached && removal.provider !== 'unknown') {
			await ctx.db.delete('hubspotRemovals', removal._id);
		} else {
			await ctx.db.patch('hubspotRemovals', removal._id, {
				blocking: removal.provider === 'unknown',
				dueAt: undefined
			});
		}
		return;
	}
	await scheduleRemoval(
		ctx,
		removal._id,
		removal.provider === 'dispatched' || !settled
			? Math.max(0, (removal.dispatchedAt ?? 0) + PROVIDER_LEASE - Date.now())
			: 0
	);
}

/** Serialize tenant erasure with final DELETE authorization and detach the same durable row in place. */
export async function detachRemoval(ctx: MutationCtx, removal: Doc<'hubspotRemovals'>) {
	if (removal.workId) await backgroundPool.cancel(ctx, removal.workId as WorkId);
	const changes = {
		companyId: undefined,
		connectionId: undefined,
		actorId: undefined,
		detached: true,
		done: true,
		phase: 'provider' as const,
		cursor: null,
		...(removal.deleteStartedAt === undefined
			? {
					provider:
						removal.provider === 'pending' || removal.provider === 'dispatched'
							? ('attention' as const)
							: removal.provider,
					settledAt: Date.now()
				}
			: {})
	};
	await ctx.db.patch('hubspotRemovals', removal._id, changes);
	await advanceProvider(ctx, { ...removal, ...changes });
}

export async function finishRemoval(ctx: MutationCtx, removal: Doc<'hubspotRemovals'>) {
	const connection = removal.connectionId
		? await ctx.db.get('hubspotConnections', removal.connectionId)
		: null;
	if (connection?.status === 'retiring') {
		await deleteCredentials(ctx, connection._id);
		await ctx.db.delete('hubspotConnections', connection._id);
	}
	const changes = { done: true, finishedAt: Date.now() };
	await ctx.db.patch('hubspotRemovals', removal._id, changes);
	await advanceProvider(ctx, { ...removal, ...changes });
}
