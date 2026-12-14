import { apiError } from '../platform/lib/apiErrors';
import { vOnCompleteArgs, type WorkId } from '@convex-dev/workpool';
import { v, type Infer } from 'convex/values';
import { internal } from '../_generated/api';
import { internalAction, internalMutation, mutation } from '../_generated/server';
import { availableCompany, requirePermission } from '../accounts/lib/auth';
import { tokenExchange } from './lib/api';
import type { CredentialConnection } from './lib/credentials';
import { connectionWithCredentials, credentialConnection, credentialsFor } from './lib/credentials';
import { releaseAttachment } from './lib/attachments';
import { otherAttachments } from './lib/installation';
import { conclusiveQuote, scheduleQuoteFailureExpiry } from './lib/quoteDiagnostics';
import { quoteRunningUntil } from './lib/quoteValidators';
import { hubspotRemovalOutcome } from './lib/validators';
import { backgroundPool, interactivePool } from './lib/pools';
import {
	REQUEST_RESERVE,
	PROVIDER_LEASE,
	scheduleRemoval,
	advanceProvider,
	finishRemoval,
	retireInstallation
} from './lib/removals';

export const uninstall = mutation({
	args: { membershipId: v.id('memberships'), connectionId: v.id('hubspotConnections') },
	returns: v.id('hubspotRemovals'),
	handler: async (ctx, args) => {
		const access = await requirePermission(ctx, 'manageIntegrations', args.membershipId);
		const connection = await ctx.db.get('hubspotConnections', args.connectionId);
		if (connection) {
			if (connection.companyId !== access.companyId)
				throw apiError('CONFLICT', 'This HubSpot connection changed. Reload to see its status.');
			return retireInstallation(ctx, connection, access.profile._id);
		}
		const previous = await ctx.db
			.query('hubspotRemovals')
			.withIndex('by_connectionId', (q) => q.eq('connectionId', args.connectionId))
			.unique();
		if (previous?.companyId === access.companyId) return previous._id;
		throw apiError('CONFLICT', 'This HubSpot connection changed. Reload to see its status.');
	}
});

export const progress = internalMutation({
	args: { id: v.id('hubspotRemovals'), dueAt: v.optional(v.number()) },
	returns: v.null(),
	handler: async (ctx, { id, dueAt }) => {
		let removal = await ctx.db.get('hubspotRemovals', id);
		if (!removal || (dueAt !== undefined && (removal.dueAt !== dueAt || dueAt > Date.now())))
			return null;
		if (removal.done || removal.detached) {
			await advanceProvider(ctx, removal);
			return null;
		}
		if (!removal.companyId || !removal.connectionId)
			throw new Error('Attached HubSpot removal is missing its tenant identity');
		const connectionId = removal.connectionId;
		if (removal.phase === 'quotes') {
			const page = await ctx.db
				.query('hubspotQuotePushes')
				.withIndex('by_destination_connectionId', (q) =>
					q.eq('destination.connectionId', connectionId)
				)
				.paginate({ cursor: removal.cursor, numItems: 25, maximumBytesRead: 2 * 1024 * 1024 });
			let wait = 0;
			for (const row of page.page) {
				if (row.workId) await interactivePool.cancel(ctx, row.workId as WorkId);
				const remaining = quoteRunningUntil(row) - Date.now();
				if (remaining > 0) {
					wait = Math.max(wait, remaining);
					continue;
				}
				if (['queued', 'dispatched', 'verifying'].includes(row.state)) {
					const state =
						row.state === 'dispatched'
							? ('unknown' as const)
							: row.quoteId
								? ('attention' as const)
								: ('retired' as const);
					const changes = {
						state,
						updatedAt: Date.now(),
						...(conclusiveQuote({ state }) ? { settledAt: Date.now() } : {}),
						dueAt: undefined,
						leaseUntil: undefined,
						workId: undefined,
						claim: row.state === 'dispatched' ? row.claim : undefined,
						message:
							row.state === 'dispatched'
								? 'HubSpot may have created this quote. Contact Dinu support before pushing this version again.'
								: 'HubSpot was removed. Existing quotes stay in HubSpot.'
					};
					await ctx.db.patch('hubspotQuotePushes', row._id, changes);
					await scheduleQuoteFailureExpiry(ctx, { ...row, ...changes });
				}
			}
			if (!wait)
				await ctx.db.patch('hubspotRemovals', id, {
					cursor: page.isDone ? null : page.continueCursor,
					phase: page.isDone ? 'events' : 'quotes'
				});
			await scheduleRemoval(ctx, id, wait);
			return null;
		}
		if (removal.phase === 'events') {
			const page = await ctx.db
				.query('hubspotEvents')
				.withIndex('by_destination_connectionId', (q) =>
					q.eq('destination.connectionId', connectionId)
				)
				.paginate({ cursor: removal.cursor, numItems: 25, maximumBytesRead: 2 * 1024 * 1024 });
			let wait = 0;
			for (const row of page.page) {
				if (row.workId) await backgroundPool.cancel(ctx, row.workId as WorkId);
				const remaining = (row.leaseUntil ?? 0) + REQUEST_RESERVE - Date.now();
				if (remaining > 0) {
					wait = Math.max(wait, remaining);
					continue;
				}
				await releaseAttachment(ctx, row);
				await ctx.db.patch('hubspotEvents', row._id, {
					status: row.status === 'sent' ? 'sent' : 'retired',
					workId: undefined,
					execution: undefined,
					claim: undefined,
					leaseUntil: undefined,
					operatorObservation: undefined,
					...(row.status !== 'sent'
						? {
								diagnostic: 'HubSpot installation removed; activity will not be replayed'
							}
						: {})
				});
			}
			// Revisit pages containing active requests before advancing the cursor.
			if (!wait)
				await ctx.db.patch('hubspotRemovals', id, {
					cursor: page.isDone ? null : page.continueCursor,
					phase: page.isDone ? 'provider' : 'events'
				});
			await scheduleRemoval(ctx, id, wait);
			return null;
		}
		if (removal.provider === 'pending') {
			const connection = await credentialConnection(ctx, removal.connectionId);
			const wait = (connection?.refreshUntil ?? 0) + REQUEST_RESERVE - Date.now();
			if (wait > 0) {
				await scheduleRemoval(ctx, id, wait);
				return null;
			}
			if (!removal.workId) {
				const workId = await backgroundPool.enqueueAction(
					ctx,
					internal.hubspot.uninstall.removeProvider,
					{ id },
					{
						retry: false,
						onComplete: internal.hubspot.uninstall.providerCompleted,
						context: { id }
					}
				);
				await ctx.db.patch('hubspotRemovals', id, { workId });
			}
			await scheduleRemoval(ctx, id, PROVIDER_LEASE);
			return null;
		}
		if (removal.provider === 'dispatched') {
			await advanceProvider(ctx, removal);
			removal = await ctx.db.get('hubspotRemovals', id);
			if (!removal || removal.provider === 'dispatched') return null;
		}
		const reserve = (removal.dispatchedAt ?? 0) + PROVIDER_LEASE - Date.now();
		if (reserve > 0 && removal.settledAt === undefined) {
			await scheduleRemoval(ctx, id, reserve);
			return null;
		}
		await finishRemoval(ctx, removal);
		return null;
	}
});

export const claimProvider = internalMutation({
	args: { id: v.id('hubspotRemovals') },
	returns: v.union(connectionWithCredentials, v.null()),
	handler: async (ctx, { id }) => {
		const removal = await ctx.db.get('hubspotRemovals', id);
		if (
			!removal ||
			removal.detached ||
			removal.done ||
			removal.provider !== 'pending' ||
			removal.phase !== 'provider' ||
			!removal.companyId ||
			!removal.connectionId
		)
			return null;
		const connection = await credentialConnection(ctx, removal.connectionId);
		if (
			!connection ||
			connection.status !== 'retiring' ||
			!(await availableCompany(ctx, removal.companyId))
		) {
			await ctx.db.patch('hubspotRemovals', id, { provider: 'attention', settledAt: Date.now() });
			await scheduleRemoval(ctx, id);
			return null;
		}
		if (await otherAttachments(ctx, removal.accountId, removal.companyId)) {
			await ctx.db.patch('hubspotRemovals', id, { provider: 'shared' });
			await scheduleRemoval(ctx, id);
			return null;
		}
		if ((connection.refreshUntil ?? 0) + REQUEST_RESERVE > Date.now()) {
			await scheduleRemoval(ctx, id, 60_000);
			return null;
		}
		await ctx.db.patch('hubspotRemovals', id, { provider: 'dispatched', dispatchedAt: Date.now() });
		await scheduleRemoval(ctx, id, PROVIDER_LEASE);
		return connection;
	}
});

export const authorizeDelete = internalMutation({
	args: {
		id: v.id('hubspotRemovals'),
		tokens: v.optional(
			v.object({ accessToken: v.string(), refreshToken: v.string(), expiresAt: v.number() })
		)
	},
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const removal = await ctx.db.get('hubspotRemovals', args.id);
		if (
			!removal ||
			removal.detached ||
			removal.done ||
			removal.provider !== 'dispatched' ||
			removal.deleteStartedAt !== undefined ||
			(removal.dispatchedAt ?? 0) + 50_000 < Date.now() ||
			!removal.companyId ||
			!removal.connectionId
		)
			return false;
		const connection = await credentialConnection(ctx, removal.connectionId);
		if (
			!connection ||
			connection.status !== 'retiring' ||
			!(await availableCompany(ctx, removal.companyId))
		)
			return false;
		if (await otherAttachments(ctx, removal.accountId, removal.companyId)) {
			await ctx.db.patch('hubspotRemovals', removal._id, {
				provider: 'shared',
				settledAt: Date.now()
			});
			await scheduleRemoval(ctx, removal._id);
			return false;
		}
		if (args.tokens) {
			const credentials = await credentialsFor(ctx, connection._id);
			if (!credentials) return false;
			await ctx.db.patch('hubspotCredentials', credentials._id, {
				...args.tokens,
				generation: connection.generation + 1
			});
		}
		// INVARIANT: This one-shot admission is serialized with detach; a lost response is never retried.
		await ctx.db.patch('hubspotRemovals', removal._id, { deleteStartedAt: Date.now() });
		return true;
	}
});

export const providerResult = internalMutation({
	args: {
		id: v.id('hubspotRemovals'),
		provider: hubspotRemovalOutcome,
		diagnostic: v.optional(v.string())
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const removal = await ctx.db.get('hubspotRemovals', args.id);
		if (!removal || removal.provider === 'shared' || removal.dispatchedAt === undefined)
			return null;
		// An operator confirmation cannot be downgraded by a late transport failure.
		if (removal.provider === 'confirmed' && args.provider !== 'confirmed') return null;
		if (!['dispatched', 'unknown', 'confirmed'].includes(removal.provider)) return null;
		const changes = {
			provider: args.provider,
			diagnostic: args.diagnostic,
			...(args.provider === 'confirmed' || args.provider === 'attention'
				? { settledAt: Date.now() }
				: {})
		};
		await ctx.db.patch('hubspotRemovals', removal._id, changes);
		await advanceProvider(ctx, { ...removal, ...changes });
		return null;
	}
});

export const providerCompleted = internalMutation({
	args: vOnCompleteArgs(v.object({ id: v.id('hubspotRemovals') })).fields,
	returns: v.null(),
	handler: async (ctx, args) => {
		const removal = await ctx.db.get('hubspotRemovals', args.context.id);
		if (!removal || removal.workId !== args.workId) return null;
		const changes = {
			workId: undefined,
			...(removal.provider === 'pending' && args.result.kind !== 'success'
				? { provider: 'attention' as const, settledAt: Date.now() }
				: {})
		};
		await ctx.db.patch('hubspotRemovals', removal._id, changes);
		if (removal.provider === 'pending' && args.result.kind === 'success')
			await scheduleRemoval(
				ctx,
				removal._id,
				Math.max(0, (removal.dueAt ?? Date.now()) - Date.now())
			);
		else await advanceProvider(ctx, { ...removal, ...changes });
		return null;
	}
});
export const removeProvider = internalAction({
	args: { id: v.id('hubspotRemovals') },
	returns: v.null(),
	handler: async (ctx, { id }): Promise<null> => {
		const connection: CredentialConnection | null = await ctx.runMutation(
			internal.hubspot.uninstall.claimProvider,
			{ id }
		);
		if (!connection) return null;
		let provider: Infer<typeof hubspotRemovalOutcome> = 'attention';
		let diagnostic = 'Finish removing Dinu Contracts in HubSpot Connected Apps';
		let started = false;
		try {
			const tokens =
				connection.expiresAt <= Date.now() + 30_000
					? await tokenExchange({
							grant_type: 'refresh_token',
							refresh_token: connection.refreshToken
						})
					: undefined;
			if (!(await ctx.runMutation(internal.hubspot.uninstall.authorizeDelete, { id, tokens })))
				return null;
			started = true;
			const response = await fetch('https://api.hubapi.com/appinstalls/2026-09/external-install', {
				method: 'DELETE',
				headers: { Authorization: `Bearer ${tokens?.accessToken ?? connection.accessToken}` },
				signal: AbortSignal.timeout(25_000)
			});
			provider =
				response.status === 204
					? 'confirmed'
					: [400, 401, 403, 404, 429].includes(response.status)
						? 'attention'
						: 'unknown';
			diagnostic =
				provider === 'confirmed'
					? 'HubSpot confirmed app removal'
					: `HubSpot removal returned ${response.status}; finish in Connected Apps`;
		} catch {
			provider = started ? 'unknown' : 'attention';
		}
		await ctx.runMutation(internal.hubspot.uninstall.providerResult, { id, provider, diagnostic });
		return null;
	}
});

// One indexed bounded recovery family includes attached cleanup and detached provider evidence.
export const resumeOne = internalMutation({
	args: { id: v.id('hubspotRemovals'), cutoff: v.number() },
	returns: v.null(),
	handler: async (ctx, { id, cutoff }) => {
		const row = await ctx.db.get('hubspotRemovals', id);
		if (row?.dueAt !== undefined && row.dueAt <= cutoff) await scheduleRemoval(ctx, row._id);
		return null;
	}
});
export const resume = internalMutation({
	args: { cursor: v.optional(v.string()), cutoff: v.optional(v.number()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		const cutoff = args.cutoff ?? Date.now();
		const page = await ctx.db
			.query('hubspotRemovals')
			.withIndex('by_dueAt', (q) => q.gte('dueAt', 0).lte('dueAt', cutoff))
			.paginate({
				cursor: args.cursor ?? null,
				numItems: 10,
				maximumRowsRead: 10,
				maximumBytesRead: 1024 * 1024
			});
		for (const row of page.page) {
			try {
				await ctx.runMutation(internal.hubspot.uninstall.resumeOne, { id: row._id, cutoff });
			} catch (error) {
				console.error('Unable to resume HubSpot removal', row._id, error);
			}
		}
		if (!page.isDone)
			await ctx.scheduler.runAfter(0, internal.hubspot.uninstall.resume, {
				cutoff,
				cursor: page.continueCursor
			});
		return null;
	}
});

/** Operator-only after verifying the account in HubSpot; never dispatches another DELETE. */
export const reconcile = internalMutation({
	args: { id: v.id('hubspotRemovals'), evidence: v.string() },
	returns: v.null(),
	handler: async (ctx, args) => {
		if (!args.evidence.trim() || args.evidence.length > 2000)
			throw apiError('VALIDATION', 'Provide an evidence reference.');
		const operation = await ctx.db.get('hubspotRemovals', args.id);
		if (
			!operation ||
			!operation.blocking ||
			operation.provider !== 'unknown' ||
			(operation.dispatchedAt ?? 0) + PROVIDER_LEASE > Date.now()
		)
			throw apiError('UNAVAILABLE', 'This removal is not ready for reconciliation.');
		const changes = {
			provider: 'confirmed' as const,
			diagnostic: `Operator verified removal: ${args.evidence}`
		};
		await ctx.db.patch('hubspotRemovals', operation._id, changes);
		await advanceProvider(ctx, { ...operation, ...changes });
		return null;
	}
});
