import { apiError } from '../platform/lib/apiErrors';
import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import {
	action,
	internalMutation,
	internalQuery,
	query,
	type MutationCtx,
	type QueryCtx
} from '../_generated/server';
import { accessibleContract, requireMembership, type CompanyAccess } from '../accounts/lib/auth';
import { markDealUnavailable } from '../contracts/lib/policy';
import { hubspotConfigured } from './lib/config';
import { installation } from './lib/installation';
import { createContract, metadataOf } from '../contracts/contracts';
import {
	accessibleContractState,
	hasOtherHubspotAssociation,
	patchContract,
	type Contract
} from '../contracts/lib/state';
import {
	connectionToken,
	nextCursor as decodeNextCursor,
	hubspot,
	HubSpotError,
	objectId,
	record,
	resolveDeal
} from './lib/api';
import {
	attachCredentials,
	connectionWithCredentials,
	credentialConnection
} from './lib/credentials';
import { requestBuyerRefresh } from './recipients';
import { activity } from './lib/records';
import { hubspotLink } from './lib/validators';
import { checkDealHealth } from './lib/dealHealth';
import { requireRateLimit } from '../platform/lib/rateLimits';
import {
	actionKey,
	actorOf,
	receipt,
	remember,
	validateOperationId
} from '../platform/operationReceipts';
import { contractMetadata } from '../contracts/lib/savedValidators';

const DEAL_PAGE_SIZE = 12;
const MAX_DEAL_PAGES = 5;
const encoder = new TextEncoder();

const operationArgs = {
	membershipId: v.id('memberships'),
	operationId: v.string(),
	dealId: v.string(),
	expectedConnectionId: v.id('hubspotConnections'),
	contractId: v.optional(v.id('contracts')),
	expectedGeneration: v.optional(v.union(v.number(), v.null()))
};
const result = v.union(
	v.object({
		status: v.literal('created'),
		id: v.id('contracts'),
		contract: contractMetadata
	}),
	v.object({ status: v.literal('deleted') })
);
const linkOutcome = v.union(
	result,
	v.object({ status: v.literal('deal-already-linked') }),
	v.object({ status: v.literal('installation-retired') })
);
const occupiedReceipt = 'hubspot:deal-already-linked:v1';
const retiredReceipt = 'hubspot:installation-retired:v1';
async function receiptOutcome(ctx: QueryCtx, value: string, access: CompanyAccess) {
	if (value === occupiedReceipt) return { status: 'deal-already-linked' as const };
	if (value === retiredReceipt) return { status: 'installation-retired' as const };
	const id = ctx.db.normalizeId('contracts', value);
	const contract = id ? await accessibleContractState(ctx, id, access) : null;
	return contract
		? {
				status: 'created' as const,
				id: contract.root._id,
				contract: metadataOf(contract)
			}
		: { status: 'deleted' as const };
}
function publicOutcome(outcome: import('convex/values').Infer<typeof linkOutcome>) {
	if (outcome.status === 'installation-retired')
		throw new ConvexError({
			code: 'hubspot-installation-retired',
			message: 'This HubSpot installation was removed. Start a new request.'
		});
	if (outcome.status === 'deal-already-linked')
		throw new ConvexError({
			code: 'hubspot-deal-already-linked',
			message: 'This deal is already linked to another contract.'
		});
	return outcome;
}
function input(args: {
	dealId: string;
	contractId?: string;
	expectedGeneration?: number | null;
	expectedConnectionId: string;
}) {
	return JSON.stringify([
		args.dealId,
		args.contractId ?? null,
		args.expectedGeneration ?? null,
		args.expectedConnectionId
	]);
}
/** Receipt read/refusal write serializes against every competing final commit. */
async function operationOutcome(
	ctx: MutationCtx,
	args: import('convex/values').Infer<typeof operationValidator>,
	access: CompanyAccess
) {
	validateOperationId(args.operationId);
	const key = actionKey(access, args.contractId ? 'relink' : 'create', args.operationId);
	const inputs = input(args);
	const prior = await receipt(ctx, key, inputs);
	if (prior) return receiptOutcome(ctx, prior.result, access);
	const target = await credentialConnection(ctx, args.expectedConnectionId);
	if (target && target.companyId !== access.companyId)
		throw apiError('CONFLICT', 'HubSpot changed. Reload before linking a deal.');
	if (
		args.contractId &&
		!accessibleContract(await ctx.db.get('contracts', args.contractId), access)
	)
		throw apiError('NOT_FOUND', 'This contract was deleted.');
	const retired = !target || target.status === 'retiring';
	if (!retired) return null;
	await remember(ctx, access.companyId, key, inputs, retiredReceipt);
	return { status: 'installation-retired' as const };
}
const operationValidator = v.object(operationArgs);
export const prepare = internalMutation({
	args: operationArgs,
	returns: v.union(
		linkOutcome,
		v.object({ status: v.literal('ready'), connection: connectionWithCredentials })
	),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx, args.membershipId);
		const outcome = await operationOutcome(ctx, args, access);
		if (outcome) return outcome;
		const connection = await attachCredentials(ctx, await installation(ctx, access.companyId));
		if (!connection || connection.status !== 'connected')
			throw apiError('VALIDATION', 'HubSpot is not connected.');
		return { status: 'ready' as const, connection };
	}
});
export const commit = internalMutation({
	args: {
		...operationArgs,
		connectionId: v.id('hubspotConnections'),
		credentialGeneration: v.number(),
		name: v.string()
	},
	returns: linkOutcome,
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx, args.membershipId);
		const key = actionKey(access, args.contractId ? 'relink' : 'create', args.operationId),
			inputs = input(args);
		const prior = await operationOutcome(ctx, args, access);
		if (prior) return prior;
		if (args.expectedConnectionId !== args.connectionId)
			throw apiError('CONFLICT', 'HubSpot changed. Reload before linking a deal.');
		const connection = await credentialConnection(ctx, args.connectionId);
		if (
			!connection ||
			connection.companyId !== access.companyId ||
			connection.status !== 'connected' ||
			connection.generation !== args.credentialGeneration
		)
			throw apiError('CONFLICT', 'HubSpot changed. Try again.');
		const current = args.contractId
			? await accessibleContractState(ctx, args.contractId, access)
			: null;
		if (args.contractId) {
			if (!current) throw apiError('NOT_FOUND', 'This contract was deleted.');
			if (current.hubspot) {
				const sameInstallation =
					current.hubspot.connectionId === connection._id &&
					current.hubspot.accountId === connection.accountId;
				if (
					(sameInstallation && current.hubspot.availability !== 'unavailable') ||
					current.hubspot.generation !== args.expectedGeneration
				)
					throw apiError('CONFLICT', 'This HubSpot link changed. Reload before trying again.');
			} else if (args.expectedGeneration !== null) {
				throw apiError('CONFLICT', 'This HubSpot link changed. Reload before trying again.');
			}
		} else if (args.expectedGeneration !== undefined) {
			throw apiError('VALIDATION', 'Invalid HubSpot creation request.');
		}
		if (
			await hasOtherHubspotAssociation(
				ctx,
				access.companyId,
				{ connectionId: connection._id, dealId: args.dealId },
				current?.root._id
			)
		) {
			await remember(ctx, access.companyId, key, inputs, occupiedReceipt);
			return { status: 'deal-already-linked' as const };
		}
		let contract: Contract;
		if (current) {
			const changes = {
				title: args.name,
				buyer: { kind: 'hubspot' as const, company: null },
				hubspot: {
					connectionId: connection._id,
					accountId: connection.accountId,
					dealId: args.dealId,
					generation: (current.hubspot?.generation ?? 0) + 1,
					availability: 'available' as const
				}
			};
			contract = await patchContract(ctx, current, changes);
		} else {
			contract = await createContract(ctx, access, args.name, {
				connectionId: connection._id,
				accountId: connection.accountId,
				dealId: args.dealId,
				generation: 1,
				availability: 'available'
			});
			await activity(ctx, contract, actorOf(access.profile), key, 'created');
		}
		await requestBuyerRefresh(ctx, contract.root);
		await remember(ctx, access.companyId, key, inputs, contract.root._id, contract.root._id);
		return {
			status: 'created' as const,
			id: contract.root._id,
			contract: metadataOf(contract)
		};
	}
});
export const link = action({
	args: operationArgs,
	returns: result,
	handler: async (ctx, args): Promise<import('convex/values').Infer<typeof result>> => {
		const previous = await ctx.runMutation(internal.hubspot.deals.prepare, args);
		if (previous.status !== 'ready') return publicOutcome(previous);
		try {
			const connection = await connectionToken(ctx, previous.connection);
			if (args.expectedConnectionId !== connection._id)
				throw apiError('CONFLICT', 'HubSpot changed. Reload before linking a deal.');
			const deal = await resolveDeal(ctx, connection, args.dealId);
			const outcome = await ctx.runMutation(internal.hubspot.deals.commit, {
				...args,
				name: deal.name,
				connectionId: connection._id,
				credentialGeneration: connection.generation
			});
			return publicOutcome(outcome);
		} catch (cause) {
			// Resolve retirement/accepted work atomically even if token/provider work failed first.
			const final = await ctx.runMutation(internal.hubspot.deals.prepare, args);
			if (final.status !== 'ready') return publicOutcome(final);
			throw cause;
		}
	}
});

/** Live local ownership, separate from the cached provider metadata. */
export const eligibility = query({
	args: {
		dealIds: v.array(v.string()),
		accountId: v.string(),
		installedAt: v.number(),
		requestIdentity: v.string(),
		contractId: v.optional(v.id('contracts'))
	},
	returns: v.union(
		v.object({
			linkedDealIds: v.array(v.string()),
			accountId: v.string(),
			installedAt: v.number(),
			requestIdentity: v.string()
		}),
		v.null()
	),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx);
		if (
			args.dealIds.length > 13 ||
			args.dealIds.some((id) => !id.trim() || id.length > 200) ||
			args.requestIdentity.length > 2000
		)
			throw apiError('VALIDATION', 'Invalid HubSpot eligibility request.');
		if (
			args.contractId &&
			!accessibleContract(await ctx.db.get('contracts', args.contractId), access)
		)
			throw apiError('NOT_FOUND', 'This contract was deleted.');
		const connection = await attachCredentials(ctx, await installation(ctx, access.companyId));
		if (
			!connection ||
			connection.status !== 'connected' ||
			!hubspotConfigured() ||
			connection.accountId !== args.accountId ||
			connection.installedAt !== args.installedAt
		)
			return null;
		const ids = [...new Set(args.dealIds)];
		const occupied = await Promise.all(
			ids.map((id) =>
				hasOtherHubspotAssociation(
					ctx,
					access.companyId,
					{ connectionId: connection._id, dealId: id },
					args.contractId
				)
			)
		);
		return {
			linkedDealIds: ids.filter((_, index) => occupied[index]),
			accountId: connection.accountId,
			installedAt: connection.installedAt,
			requestIdentity: args.requestIdentity
		};
	}
});
/** Bound each provider page's local ownership reads to its twelve candidates. */
export const pageEligibility = internalQuery({
	args: {
		membershipId: v.id('memberships'),
		connectionId: v.id('hubspotConnections'),
		dealIds: v.array(v.string())
	},
	returns: v.array(v.string()),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx, args.membershipId);
		if (args.dealIds.length > DEAL_PAGE_SIZE)
			throw apiError('VALIDATION', 'Invalid HubSpot deal page.');
		const connection = await installation(ctx, access.companyId);
		if (
			!connection ||
			connection._id !== args.connectionId ||
			connection.status !== 'connected' ||
			!hubspotConfigured()
		)
			throw apiError('CONFLICT', 'HubSpot changed. Reload before choosing a deal.');
		const occupied = await Promise.all(
			args.dealIds.map((dealId) =>
				hasOtherHubspotAssociation(ctx, access.companyId, { connectionId: connection._id, dealId })
			)
		);
		return args.dealIds.filter((_, index) => occupied[index]);
	}
});

export const list = action({
	args: {
		membershipId: v.id('memberships'),
		expectedConnectionId: v.id('hubspotConnections'),
		search: v.string(),
		// An empty cursor begins the full objects list, independent of search indexing.
		cursor: v.optional(v.string())
	},
	returns: v.object({
		deals: v.array(v.object({ id: v.string(), name: v.string() })),
		hasMore: v.boolean(),
		nextCursor: v.union(v.string(), v.null())
	}),
	handler: async (
		ctx,
		args
	): Promise<{
		deals: { id: string; name: string }[];
		hasMore: boolean;
		nextCursor: string | null;
	}> => {
		const search = args.search.trim().slice(0, 200);
		if (args.cursor !== undefined && (search || args.cursor.length > 2048))
			throw apiError('VALIDATION', 'Invalid HubSpot browse cursor.');
		const initial = await ctx.runQuery(internal.hubspot.connections.forMember, {
			membershipId: args.membershipId
		});
		if (initial._id !== args.expectedConnectionId)
			throw apiError('CONFLICT', 'HubSpot changed. Reload before choosing a deal.');
		await requireRateLimit(
			ctx,
			'hubspotDealRead',
			initial.companyId,
			'Too many HubSpot deal requests. Wait a moment and try again.'
		);
		const signal = AbortSignal.timeout(12_000);
		const connection = await connectionToken(ctx, initial, signal);
		const limit = search ? 3 : DEAL_PAGE_SIZE;
		let browsing = !search && args.cursor !== undefined;
		let cursor = args.cursor;
		const cursors = new Set<string>(cursor ? [cursor] : []);
		const seen = new Set<string>();
		// INVARIANT: Five pages/60 ownership probes at most; provider I/O shares one 12s deadline.
		for (let pageNumber = 0; pageNumber < MAX_DEAL_PAGES; pageNumber++) {
			const params = new URLSearchParams({ limit: String(limit), properties: 'dealname' });
			if (cursor) params.set('after', cursor);
			const data = await hubspot(
				ctx,
				connection,
				browsing ? `/crm/v3/objects/deals?${params}` : '/crm/v3/objects/deals/search',
				browsing
					? { method: 'GET', signal }
					: {
							method: 'POST',
							signal,
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({
								...(search ? { query: search } : {}),
								properties: ['dealname'],
								sorts: [{ propertyName: 'createdate', direction: 'DESCENDING' }],
								limit
							})
						},
				!browsing
			);
			const page = record(data);
			if (!Array.isArray(page.results) || page.results.length > limit) throw new HubSpotError(502);
			const candidates: { id: string; name: string }[] = [];
			for (const value of page.results) {
				const deal = record(value);
				const id = objectId(deal.id);
				if (deal.archived !== undefined && typeof deal.archived !== 'boolean')
					throw new HubSpotError(502);
				const name = record(deal.properties).dealname;
				if (name != null && typeof name !== 'string') throw new HubSpotError(502);
				if (typeof name === 'string' && encoder.encode(name).length > 256 * 1024)
					throw new HubSpotError(502);
				if (deal.archived || typeof name !== 'string' || !name.trim() || seen.has(id)) continue;
				seen.add(id);
				candidates.push({ id, name });
			}
			const next = decodeNextCursor(page);
			if (browsing && next !== null) {
				if (cursors.has(next))
					throw apiError('VALIDATION', 'HubSpot couldn’t load the next deals. Try again.');
				cursors.add(next);
			}
			const linked: string[] = await ctx.runQuery(internal.hubspot.deals.pageEligibility, {
				membershipId: args.membershipId,
				connectionId: connection._id,
				dealIds: candidates.map((deal) => deal.id)
			});
			// Search retains linked matches for the picker's live disabled-state explanation.
			const occupied = new Set(linked);
			const deals = search ? candidates : candidates.filter((deal) => !occupied.has(deal.id));
			if (search) return { deals, hasMore: next !== null, nextCursor: null };
			// Search exhaustion never proves objects-list exhaustion: fall back even when next is null.
			const nextCursor = browsing ? next : '';
			if (deals.length || nextCursor === null || pageNumber === MAX_DEAL_PAGES - 1)
				return { deals, hasMore: nextCursor !== null, nextCursor };
			cursor = nextCursor;
			browsing = true;
		}
		throw new Error('HubSpot page bound was exceeded');
	}
});

// Only the authenticated snapshot and commit touch authorization; provider failures are indeterminate.
export const checkTarget = internalQuery({
	args: { membershipId: v.id('memberships'), contractId: v.id('contracts') },
	returns: v.union(
		v.object({ connection: connectionWithCredentials, link: hubspotLink }),
		v.null()
	),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx, args.membershipId);
		const contract = await accessibleContractState(ctx, args.contractId, access);
		if (!contract) throw apiError('NOT_FOUND', 'This contract was deleted.');
		const connection = await attachCredentials(ctx, await installation(ctx, access.companyId));
		if (
			!contract.hubspot ||
			!connection ||
			connection._id !== contract.hubspot.connectionId ||
			connection.accountId !== contract.hubspot.accountId ||
			connection.status !== 'connected' ||
			!hubspotConfigured()
		)
			return null;
		return { connection, link: contract.hubspot };
	}
});
export const unavailable = internalMutation({
	args: {
		membershipId: v.id('memberships'),
		contractId: v.id('contracts'),
		link: hubspotLink,
		credentialGeneration: v.number()
	},
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx, args.membershipId);
		const contract = await accessibleContractState(ctx, args.contractId, access);
		if (!contract) return false;
		const connection = await attachCredentials(ctx, await installation(ctx, access.companyId));
		const link = contract.hubspot;
		if (
			!link ||
			!connection ||
			connection._id !== args.link.connectionId ||
			connection.accountId !== args.link.accountId ||
			connection.status !== 'connected' ||
			connection.generation !== args.credentialGeneration ||
			link.connectionId !== connection._id ||
			link.accountId !== connection.accountId ||
			link.dealId !== args.link.dealId ||
			link.generation !== args.link.generation
		)
			return false;
		await markDealUnavailable(ctx, contract);
		return true;
	}
});
export const check = action({
	args: { membershipId: v.id('memberships'), contractId: v.id('contracts') },
	returns: v.object({
		status: v.union(v.literal('available'), v.literal('unavailable'), v.literal('indeterminate')),
		generation: v.optional(v.number())
	}),
	handler: async (
		ctx,
		args
	): Promise<{ status: 'available' | 'unavailable' | 'indeterminate'; generation?: number }> => {
		const target = await ctx.runQuery(internal.hubspot.deals.checkTarget, args);
		if (target)
			await requireRateLimit(
				ctx,
				'hubspotDealRead',
				target.connection.companyId,
				'Too many HubSpot deal requests. Wait a moment and try again.'
			);
		return checkDealHealth(ctx, args, target);
	}
});
