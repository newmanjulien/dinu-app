import { RateLimiter } from '@convex-dev/rate-limiter';
import { v, type Infer } from 'convex/values';
import { components, internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import {
	internalAction,
	internalMutation,
	mutation,
	type MutationCtx,
	type QueryCtx
} from '../_generated/server';
import { accessibleContract, availableCompany, requireMembership } from '../accounts/lib/auth';
import { resolveAccess, syncBuyerLinkMetadata } from '../buyer/links';
import { contractBuyerRefresh } from '../contracts/lib/validators';
import { connectionToken, HubSpotError, resolveRecipient } from './lib/api';
import { hubspotConfigured } from './lib/config';
import type { CredentialConnection } from './lib/credentials';
import { interactivePool } from './lib/pools';
import { attachCredentials, connectionWithCredentials } from './lib/credentials';
import { activeDestination } from './lib/installation';

const LEASE_MS = 240_000;
const buyerLimiter = new RateLimiter(components.rateLimiter, {
	buyerRefresh: { kind: 'fixed window', rate: 1, period: 45_000 }
});
const target = contractBuyerRefresh.omit('leaseUntil', 'dueAt', 'suppressed');
type Target = Infer<typeof target>;
const company = v.union(v.object({ id: v.string(), name: v.string() }), v.null());
const outcome = v.union(
	v.literal('resolved'),
	v.literal('empty'),
	v.literal('missing-capability'),
	v.literal('indeterminate')
);

async function eligible(ctx: QueryCtx, root: Doc<'contracts'>) {
	if (
		!hubspotConfigured() ||
		root.buyer.kind !== 'hubspot' ||
		root.hubspot?.availability !== 'available'
	)
		return null;
	const company = await availableCompany(ctx, root.companyId);
	if (!company) return null;
	const connection = await activeDestination(ctx, root.companyId, root.hubspot);
	if (!connection || connection.status !== 'connected') return null;
	return {
		connection,
		connectionVersion: company.hubspot?.version ?? 0,
		dealId: root.hubspot.dealId,
		generation: root.hubspot.generation
	};
}

function coordinator(ctx: QueryCtx, root: Doc<'contracts'>) {
	return ctx.db
		.query('contractBuyerRefreshes')
		.withIndex('by_contractId', (q) => q.eq('contractId', root._id))
		.unique();
}

/** Demand is coalesced without writing contract content; OAuth version resets capability suppression. */
export async function requestBuyerRefresh(
	ctx: MutationCtx,
	root: Doc<'contracts'>,
	leaseMs = LEASE_MS
) {
	const current = await eligible(ctx, root);
	if (!current) return;
	const { connection, connectionVersion, generation } = current;
	const now = Date.now();
	const prior = await coordinator(ctx, root);
	const sameDestination =
		prior?.connectionVersion === connectionVersion && prior.generation === generation;
	if (sameDestination && (prior.suppressed || prior.leaseUntil > now || prior.dueAt > now)) return;
	const expected: Target = {
		contractId: root._id,
		connectionVersion,
		generation,
		attempt: crypto.randomUUID()
	};
	const suppressed = !connection.scopes.includes('crm.objects.companies.read');
	const value = { ...expected, leaseUntil: suppressed ? 0 : now + leaseMs, dueAt: now, suppressed };
	if (prior) await ctx.db.replace('contractBuyerRefreshes', prior._id, value);
	else await ctx.db.insert('contractBuyerRefreshes', value);
	if (!suppressed)
		await interactivePool.enqueueAction(ctx, internal.hubspot.recipients.refresh, expected, {
			retry: false
		});
}

export const request = mutation({
	args: { membershipId: v.id('memberships'), contractId: v.id('contracts') },
	returns: v.null(),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx, args.membershipId);
		const root = accessibleContract(await ctx.db.get('contracts', args.contractId), access);
		if (root) await requestBuyerRefresh(ctx, root);
		return null;
	}
});

/** Public token demand is rate limited and coalesced; destinations stay server-owned. */
export const requestBuyer = mutation({
	args: { token: v.string() },
	returns: v.null(),
	handler: async (ctx, { token }) => {
		const found = await resolveAccess(ctx, token);
		if (found && (await buyerLimiter.limit(ctx, 'buyerRefresh', { key: token })).ok)
			await requestBuyerRefresh(ctx, found.contract, 45_000);
		return null;
	}
});

async function currentAttempt(ctx: QueryCtx, expected: Target) {
	const root = await ctx.db.get('contracts', expected.contractId);
	if (!root || root.hubspot?.generation !== expected.generation) return null;
	const current = await eligible(ctx, root);
	if (!current || current.connectionVersion !== expected.connectionVersion) return null;
	const refresh = await coordinator(ctx, root);
	if (
		!refresh ||
		!(Object.keys(target.fields) as (keyof Target)[]).every((key) => refresh[key] === expected[key])
	)
		return null;
	return { root, ...current, refresh };
}

const refreshInput = v.object({ connection: connectionWithCredentials, dealId: v.string() });
export const start = internalMutation({
	args: target.fields,
	returns: v.union(refreshInput, v.null()),
	handler: async (ctx, expected) => {
		const current = await currentAttempt(ctx, expected);
		if (!current || current.refresh.leaseUntil <= Date.now()) return null;
		const connection = await attachCredentials(ctx, current.connection);
		if (!connection) return null;
		await ctx.db.patch('contractBuyerRefreshes', current.refresh._id, {
			leaseUntil: Date.now() + LEASE_MS
		});
		return { connection, dealId: current.dealId };
	}
});

export const commit = internalMutation({
	args: { target, outcome, company, retryAfter: v.number() },
	returns: v.null(),
	handler: async (ctx, args) => {
		const current = await currentAttempt(ctx, args.target);
		if (!current || current.refresh.leaseUntil <= Date.now()) return null;
		let nextRoot: Doc<'contracts'> | null = null;
		if (args.outcome === 'resolved' || args.outcome === 'empty') {
			if ((args.outcome === 'resolved') !== (args.company !== null))
				throw new Error('Invalid buyer observation.');
			if (
				args.company &&
				(!args.company.name.trim() || new TextEncoder().encode(args.company.name).length > 4096)
			)
				throw new Error('Invalid buyer name.');
			const buyer = { kind: 'hubspot' as const, company: args.company };
			const prior = current.root.buyer;
			if (
				prior.kind === 'hubspot' &&
				(prior.company?.id !== args.company?.id || prior.company?.name !== args.company?.name)
			) {
				nextRoot = {
					...current.root,
					buyer,
					metadataRevision: current.root.metadataRevision + 1
				};
			}
		}
		const successful = args.outcome === 'resolved' || args.outcome === 'empty';
		const refreshPatch = {
			leaseUntil: 0,
			dueAt:
				Date.now() + (successful ? 45_000 : Math.min(300_000, Math.max(2000, args.retryAfter))),
			suppressed: args.outcome === 'missing-capability'
		};
		if (nextRoot) {
			await ctx.db.patch('contracts', nextRoot._id, {
				buyer: nextRoot.buyer,
				metadataRevision: nextRoot.metadataRevision
			});
			await syncBuyerLinkMetadata(ctx, nextRoot);
		}
		await ctx.db.patch('contractBuyerRefreshes', current.refresh._id, refreshPatch);
		return null;
	}
});

export const refresh = internalAction({
	args: target.fields,
	returns: v.null(),
	handler: async (ctx, expected) => {
		const initial: { connection: CredentialConnection; dealId: string } | null =
			await ctx.runMutation(internal.hubspot.recipients.start, expected);
		if (!initial) return null;
		let observed: Infer<typeof company> = null;
		let result: Infer<typeof outcome> = 'indeterminate',
			retryAfter = 15_000;
		try {
			const signal = AbortSignal.timeout(180_000);
			const connection = await connectionToken(ctx, initial.connection, signal);
			observed = await resolveRecipient(ctx, connection, initial.dealId, signal);
			result = observed ? 'resolved' : 'empty';
		} catch (error) {
			if (error instanceof HubSpotError && error.status === 403) result = 'missing-capability';
			if (error instanceof HubSpotError) retryAfter = error.retryAfter;
		}
		await ctx.runMutation(internal.hubspot.recipients.commit, {
			target: expected,
			outcome: result,
			company: observed,
			retryAfter
		});
		return null;
	}
});
