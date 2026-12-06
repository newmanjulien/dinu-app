import { credentialConnection } from './lib/credentials';
import { markDealUnavailable } from '../contracts/lib/policy';
import { vOnCompleteArgs } from '@convex-dev/workpool';
import { v } from 'convex/values';
import { paginationResultValidator, type PaginationResult } from 'convex/server';
import { internal } from '../_generated/api';
import { env, internalMutation, internalQuery } from '../_generated/server';
import { availableCompany } from '../accounts/lib/auth';
import { contractFromRoot } from '../contracts/lib/state';
import schema from '../schema';
import type { Doc } from '../_generated/dataModel';
import { requireReconnect } from './connections';
import { CLAIM_MS, deliveryFacts, deliveryMode, observationExpired } from './lib/deliveryPolicy';
import { sameDestination } from './lib/destinations';
import { releaseAttachment } from './lib/attachments';
import { backgroundPool } from './lib/pools';
import { enqueueDelivery } from './lib/deliveryQueue';

const pumpStatuses = ['pending', 'uncertain', 'working', 'blocked'] as const;
/** Native pagination has one-query-per-execution scope; the parent shares its row budget. */
export const duePage = internalQuery({
	args: {
		status: v.union(...pumpStatuses.map((status) => v.literal(status))),
		cutoff: v.number(),
		cursor: v.union(v.string(), v.null()),
		limit: v.number()
	},
	returns: paginationResultValidator(schema.doc('hubspotEvents')),
	handler: (ctx, args) =>
		ctx.db
			.query('hubspotEvents')
			.withIndex('by_status_and_dueAt', (q) =>
				q.eq('status', args.status).lte('dueAt', args.cutoff)
			)
			.paginate({
				cursor: args.cursor,
				numItems: Math.max(1, Math.min(20, args.limit)),
				maximumRowsRead: Math.max(1, Math.min(20, args.limit)),
				maximumBytesRead: 1024 * 1024
			})
});

/** Each fixed-cutoff pass advances past skipped rows before visiting the next status. */
export const pump = internalMutation({
	args: {
		status: v.optional(v.union(...pumpStatuses.map((status) => v.literal(status)))),
		cutoff: v.optional(v.number()),
		cursor: v.optional(v.string())
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		if (env.HUBSPOT_ENABLED !== 'true' || env.HUBSPOT_DELIVERY_ENABLED !== 'true') return null;
		const now = Date.now();
		const cutoff = args.cutoff ?? now;
		let remaining = 20;
		for (
			let index = pumpStatuses.indexOf(args.status ?? pumpStatuses[0]);
			index < pumpStatuses.length;
			index++
		) {
			const status = pumpStatuses[index];
			const rows = () =>
				ctx.db
					.query('hubspotEvents')
					.withIndex('by_status_and_dueAt', (q) => q.eq('status', status).lte('dueAt', cutoff));
			if (remaining === 0) {
				if (await rows().first()) {
					await ctx.scheduler.runAfter(0, internal.hubspot.delivery.pump, { status, cutoff });
					break;
				}
				continue;
			}
			const page: PaginationResult<Doc<'hubspotEvents'>> = await ctx.runQuery(
				internal.hubspot.delivery.duePage,
				{
					status,
					cutoff,
					cursor: status === args.status ? (args.cursor ?? null) : null,
					limit: remaining
				}
			);
			remaining -= page.page.length;
			for (const row of page.page) {
				// Only started work can expire. The pool owns waiting work until completion.
				if (row.workId) {
					if (!row.leaseUntil || row.leaseUntil + 30_000 > now) continue;
					await backgroundPool.cancel(ctx, row.workId as import('@convex-dev/workpool').WorkId);
					await ctx.db.patch('hubspotEvents', row._id, {
						workId: undefined,
						execution: undefined,
						claim: undefined,
						leaseUntil: undefined
					});
				}
				await enqueueDelivery(ctx, {
					...row,
					workId: undefined,
					execution: undefined,
					claim: undefined,
					leaseUntil: undefined
				});
			}
			if (!page.isDone) {
				await ctx.scheduler.runAfter(0, internal.hubspot.delivery.pump, {
					status,
					cutoff,
					cursor: page.continueCursor
				});
				break;
			}
		}

		return null;
	}
});
export const claim = internalMutation({
	args: { id: v.id('hubspotEvents'), claim: v.string(), execution: v.string() },
	returns: v.union(schema.doc('hubspotEvents'), v.null()),
	handler: async (ctx, args) => {
		const row = await ctx.db.get('hubspotEvents', args.id),
			now = Date.now();
		if (
			!row ||
			row.execution !== args.execution ||
			!row.workId ||
			row.claim !== undefined ||
			row.leaseUntil !== undefined ||
			!['pending', 'uncertain', 'blocked'].includes(row.status) ||
			!(await availableCompany(ctx, row.companyId)) ||
			env.HUBSPOT_ENABLED !== 'true' ||
			env.HUBSPOT_DELIVERY_ENABLED !== 'true'
		)
			return null;
		const mode = deliveryMode(row, await deliveryFacts(ctx, row), now);
		if (mode !== 'fresh' && mode !== 'observe') {
			await ctx.db.patch('hubspotEvents', row._id, { status: mode, dueAt: now + CLAIM_MS });
			return null;
		}
		const changes = {
			status: 'working' as const,
			claim: args.claim,
			leaseUntil: now + CLAIM_MS,
			dueAt: now + CLAIM_MS,
			tries: row.tries + 1,
			operatorObservation: undefined
		};
		await ctx.db.patch('hubspotEvents', row._id, changes);
		// Operator authority is returned once, consumed transactionally; it never resets the horizon.
		return { ...row, ...changes, operatorObservation: row.operatorObservation };
	}
});
export const data = internalQuery({
	args: { id: v.id('hubspotEvents') },
	returns: v.union(
		v.object({
			event: schema.doc('hubspotEvents'),
			attempt: v.union(schema.doc('wordExports'), v.null())
		}),
		v.null()
	),
	handler: async (ctx, { id }) => {
		const event = await ctx.db.get('hubspotEvents', id);
		if (!event || !(await availableCompany(ctx, event.companyId))) return null;
		const attempt = event.attemptId ? await ctx.db.get('wordExports', event.attemptId) : null;
		return { event, attempt };
	}
});
/** Read authority is scoped to this claim and original account, even after link repair. */
export const authorizeRead = internalQuery({
	args: { id: v.id('hubspotEvents'), claim: v.string(), generation: v.number(), now: v.number() },
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const row = await ctx.db.get('hubspotEvents', args.id);
		if (
			!row ||
			row.claim !== args.claim ||
			row.status !== 'working' ||
			(row.leaseUntil ?? 0) <= args.now ||
			!(await availableCompany(ctx, row.companyId)) ||
			env.HUBSPOT_ENABLED !== 'true' ||
			env.HUBSPOT_DELIVERY_ENABLED !== 'true'
		)
			return false;
		const c = await credentialConnection(ctx, row.destination.connectionId);
		return Boolean(
			c &&
			c.generation === args.generation &&
			c.status === 'connected' &&
			c.companyId === row.companyId &&
			c.accountId === row.destination.accountId
		);
	}
});
export const checkpoint = internalMutation({
	args: {
		id: v.id('hubspotEvents'),
		claim: v.string(),
		observation: schema.doc('hubspotEvents').fields.observation
	},
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const row = await ctx.db.get('hubspotEvents', args.id);
		if (
			!row ||
			row.claim !== args.claim ||
			row.status !== 'working' ||
			row.dispatchId !== args.observation?.dispatchId ||
			row.dispatch !== args.observation?.kind ||
			(row.leaseUntil ?? 0) <= Date.now() ||
			!(await availableCompany(ctx, row.companyId))
		)
			return false;
		const connection = await credentialConnection(ctx, row.destination.connectionId);
		if (!connection || connection.status === 'retiring') return false;
		await ctx.db.patch('hubspotEvents', row._id, { observation: args.observation });
		return true;
	}
});
export const dispatch = internalMutation({
	args: {
		id: v.id('hubspotEvents'),
		claim: v.string(),
		generation: v.number(),
		kind: v.union(v.literal('file'), v.literal('note'))
	},
	returns: v.union(v.string(), v.null()),
	handler: async (ctx, args) => {
		const row = await ctx.db.get('hubspotEvents', args.id);
		if (
			!row ||
			row.claim !== args.claim ||
			row.dispatch ||
			row.status !== 'working' ||
			(row.leaseUntil ?? 0) <= Date.now() ||
			!(await availableCompany(ctx, row.companyId)) ||
			env.HUBSPOT_ENABLED !== 'true' ||
			env.HUBSPOT_DELIVERY_ENABLED !== 'true'
		)
			return null;
		const facts = await deliveryFacts(ctx, row);
		if (
			deliveryMode(row, facts, Date.now()) !== 'fresh' ||
			facts.connection?.generation !== args.generation
		)
			return null;
		const dispatchId = `${args.claim}:${args.kind}`;
		await ctx.db.patch('hubspotEvents', row._id, {
			dispatch: args.kind,
			dispatchId,
			dispatchedAt: Date.now(),
			observation: undefined
		});
		return dispatchId;
	}
});
export const settle = internalMutation({
	args: {
		id: v.id('hubspotEvents'),
		claim: v.string(),
		generation: v.number(),
		outcome: v.union(
			v.literal('file'),
			v.literal('sent'),
			v.literal('retry'),
			v.literal('unavailable'),
			v.literal('uncertain'),
			v.literal('attention'),
			v.literal('reconnect'),
			v.literal('blocked')
		),
		remoteId: v.optional(v.string()),
		delay: v.optional(v.number()),
		diagnostic: v.optional(v.string()),
		dispatchId: v.optional(v.string()),
		definitelyUnsent: v.optional(v.boolean())
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const row = await ctx.db.get('hubspotEvents', args.id);
		if (
			!row ||
			row.claim !== args.claim ||
			row.status !== 'working' ||
			!(await availableCompany(ctx, row.companyId))
		)
			return null;
		const now = Date.now(),
			facts = await deliveryFacts(ctx, row);
		const currentCredentials =
			facts.accountValid && facts.connection?.generation === args.generation;
		const positive = args.outcome === 'file' || args.outcome === 'sent';
		if (
			positive &&
			(!row.dispatch ||
				!row.dispatchId ||
				row.dispatchId !== args.dispatchId ||
				row.dispatch !== (args.outcome === 'file' ? 'file' : 'note') ||
				!args.remoteId)
		)
			return null;
		const clear = {
			dispatch: undefined,
			dispatchId: undefined,
			dispatchedAt: undefined,
			observation: undefined
		};
		// Keep the claim until completion so a duplicate start cannot repeat settled work.
		if (positive) {
			if (args.outcome === 'sent') {
				await ctx.db.patch('hubspotEvents', row._id, {
					...clear,
					status: 'sent',
					noteId: args.remoteId,
					leaseUntil: row.workId ? row.leaseUntil : undefined,
					operatorObservation: undefined
				});
			} else {
				await releaseAttachment(ctx, row);
				const canContinue =
					facts.linkValid &&
					currentCredentials &&
					facts.connection?.status === 'connected' &&
					!observationExpired(row, now);
				await ctx.db.patch('hubspotEvents', row._id, {
					...clear,
					fileId: args.remoteId,
					status:
						!facts.connection || facts.connection.status === 'retiring'
							? 'retired'
							: canContinue
								? 'working'
								: !facts.linkValid
									? 'paused'
									: observationExpired(row, now)
										? 'attention'
										: facts.accountValid && facts.connection?.status === 'connected'
											? 'pending'
											: 'blocked',
					...(!canContinue && !row.workId ? { leaseUntil: undefined } : {}),
					diagnostic: canContinue
						? undefined
						: 'File reconciled; fresh Note requires the original live link'
				});
			}
			return null;
		}
		let linkUnavailable = row.linkUnavailable;
		// Shared link/reconnect effects require current evidence before any durable block is installed.
		if (
			currentCredentials &&
			facts.connection?.status === 'connected' &&
			(row.leaseUntil ?? 0) > now &&
			args.outcome === 'unavailable'
		) {
			const root = await ctx.db.get('contracts', row.contractId);
			const contract = root ? contractFromRoot(root) : null;
			if (
				contract?.root.companyId === row.companyId &&
				sameDestination(contract.hubspot, row.destination)
			)
				await markDealUnavailable(ctx, contract);
			linkUnavailable = true;
		}
		if (args.outcome === 'reconnect')
			await requireReconnect(ctx, {
				id: row.destination.connectionId,
				companyId: row.companyId,
				accountId: row.destination.accountId,
				generation: args.generation
			});
		const definitelyUnsent =
			args.definitelyUnsent && args.dispatchId && args.dispatchId === row.dispatchId;
		const retained = row.dispatch && !definitelyUnsent;
		const updated = { ...row, ...(!retained ? clear : {}), linkUnavailable };
		const mode = deliveryMode(updated, await deliveryFacts(ctx, updated), now);
		const status =
			mode === 'fresh'
				? args.outcome === 'attention'
					? 'attention'
					: 'pending'
				: mode === 'observe'
					? args.outcome === 'attention'
						? 'attention'
						: 'uncertain'
					: mode;
		await ctx.db.patch('hubspotEvents', row._id, {
			...(definitelyUnsent ? clear : {}),
			linkUnavailable,
			status,
			// Preserve a finishing lease until completion; the pump can recover a lost callback.
			leaseUntil: row.workId ? row.leaseUntil : undefined,
			operatorObservation: undefined,
			dueAt: now + Math.max(1000, args.delay ?? 60_000),
			diagnostic: args.diagnostic
		});
		return null;
	}
});
export const completed = internalMutation({
	args: vOnCompleteArgs(v.object({ id: v.id('hubspotEvents'), execution: v.string() })).fields,
	returns: v.null(),
	handler: async (ctx, args) => {
		const row = await ctx.db.get('hubspotEvents', args.context.id);
		if (!row || row.workId !== args.workId || row.execution !== args.context.execution) return null;
		const now = Date.now();
		const interrupted = row.status === 'working';
		const changes = {
			workId: undefined,
			execution: undefined,
			claim: undefined,
			leaseUntil: undefined,
			...(interrupted
				? {
						status: row.dispatch ? ('uncertain' as const) : ('pending' as const),
						dueAt: now + 60_000
					}
				: {})
		};
		await ctx.db.patch('hubspotEvents', row._id, changes);
		// Settled retries retain their requested delay; terminal success schedules no work.
		await enqueueDelivery(ctx, { ...row, ...changes });
		return null;
	}
});
