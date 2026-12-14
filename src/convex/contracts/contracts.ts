import { apiError } from '../platform/lib/apiErrors';
import { paginationOptsValidator, paginationResultValidator } from 'convex/server';
import { v, type Infer } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import { mutation, query, type MutationCtx, type QueryCtx } from '../_generated/server';
import { requireMembership, type CompanyAccess } from '../accounts/lib/auth';
import { liveLinkFor } from '../buyer/links';
import { buyerName } from './lib/buyer';
import { ensureContractCleanup } from './lib/cleanup';
import { readDirectory, writeDirectory } from './lib/directory';
import { blockForConnection, requireContractWork } from './lib/policy';
import { installation } from '../hubspot/lib/installation';
import { saveSelections } from './lib/saving';
import { savedReadIdentity } from './lib/startupValidators';
import {
	accessibleContractState,
	assertHubspotAssociationAvailable,
	clearBuyerRefresh,
	patchContract,
	contractFromRoot,
	type Contract,
	type ContractHubspotLink
} from './lib/state';
import { requestDeliveryStatus, selections } from './lib/validators';
import { UNCERTAIN_COOLDOWN } from '../email/deliveries';
import { actionKey, receipt, remember, validateOperationId } from '../platform/operationReceipts';
import {
	contractCard,
	contractMetadata,
	liveContractMetadata,
	saveResult
} from './lib/savedValidators';
import { currentPointer } from '../templates/lib/pointer';
import { frozenVersionIdentity } from '../templates/lib/validators';

function contractTitle(value: string) {
	const name = value.trim();
	if (!name) throw apiError('VALIDATION', 'Enter a contract name.');
	if (name.length > 200)
		throw apiError('PAYLOAD_TOO_LARGE', 'Contract names must be 200 characters or fewer.');
	return name;
}

export function stateOf(contract: Contract) {
	return {
		title: contract.root.title,
		stateRevision: contract.root.stateRevision,
		metadataRevision: contract.root.metadataRevision,
		concessions: contract.root.concessions,
		review: contract.root.review,
		hubspot: contract.hubspot,
		lastOperationId: contract.root.lastOperation?.id ?? null
	};
}

export function metadataOf(contract: Contract) {
	return {
		...stateOf(contract),
		id: contract.root._id,
		createdAt: contract.root._creationTime,
		companyId: contract.root.companyId,
		creatorId: contract.root.creatorId,
		templateVersionId: contract.root.templateVersionId,
		savedAt: contract.root.savedAt
	};
}

export function deliveryStatusOf(
	request: NonNullable<Doc<'contracts'>['review']['request']>,
	delivery: Doc<'emailDeliveries'> | null
): Infer<typeof requestDeliveryStatus> | null {
	if (!delivery || delivery.event.kind !== 'approval') return null;
	const state = delivery.state;
	if (state.kind === 'skipped') return null;
	if (state.kind === 'sending') {
		return {
			generation: request.generation,
			requestedAt: request.requestedAt,
			status: 'sending',
			retryEligible: false
		};
	}
	if (state.kind === 'sent') {
		return {
			generation: request.generation,
			requestedAt: request.requestedAt,
			status: 'sent',
			completedAt: state.completedAt,
			retryEligible: false
		};
	}
	if (state.kind === 'uncertain') {
		return {
			generation: request.generation,
			requestedAt: request.requestedAt,
			status: 'uncertain',
			completedAt: state.completedAt,
			error: state.error,
			retryAt: state.completedAt + UNCERTAIN_COOLDOWN,
			retryEligible: state.retryEligible
		};
	}
	return {
		generation: request.generation,
		requestedAt: request.requestedAt,
		status: 'failed',
		completedAt: state.completedAt,
		error: state.error,
		retryEligible: true
	};
}

async function requestDeliveryOf(ctx: QueryCtx, root: Doc<'contracts'>) {
	const request = root.review.request;
	if (!request || request.generation !== root.review.generation) return null;
	const delivery = await ctx.db.get('emailDeliveries', request.deliveryId);
	return deliveryStatusOf(request, delivery);
}

export const browse = query({
	args: {
		search: v.string(),
		paginationOpts: paginationOptsValidator
	},
	returns: paginationResultValidator(contractCard),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx);
		return readDirectory(ctx, access.company, args.search, args.paginationOpts);
	}
});

export function startupIdentity(
	access: CompanyAccess,
	contract: { id: Id<'contracts'>; stateRevision: number; metadataRevision: number },
	version: Infer<typeof frozenVersionIdentity>
): Infer<typeof savedReadIdentity> {
	return {
		...version,
		profileId: access.profile._id,
		membershipId: access.membershipId,
		companyId: access.companyId,
		role: access.membership.role,
		isOwner: access.isOwner,
		contractId: contract.id,
		stateRevision: contract.stateRevision,
		metadataRevision: contract.metadataRevision
	};
}

/** Shared live read lets batch and SSR callers reuse authorization and installation. */
export async function readLiveContract(
	ctx: QueryCtx,
	access: CompanyAccess,
	id: string,
	connection: Doc<'hubspotConnections'> | null
) {
	const contractId = ctx.db.normalizeId('contracts', id);
	const contract = contractId ? await accessibleContractState(ctx, contractId, access) : null;
	if (!contract) return null;
	const pushId = contract.root.quoteRequests?.latest?.pushId;
	const [requestDelivery, link, directory, quote] = await Promise.all([
		requestDeliveryOf(ctx, contract.root),
		liveLinkFor(ctx, contract.root._id),
		ctx.db
			.query('contractDirectory')
			.withIndex('by_contractId', (q) => q.eq('contractId', contract.root._id))
			.unique(),
		pushId ? ctx.db.get('hubspotQuotePushes', pushId) : null
	]);
	return {
		...metadataOf(contract),
		buyerName: buyerName(contract.root),
		workBlock: blockForConnection(connection, contract.hubspot),
		requestDelivery,
		buyerLink: link
			? {
					id: link._id,
					token: link.token,
					createdAt: link.createdAt,
					contentRevision: link.currentView.contentRevision,
					concessions: link.currentView.concessions
				}
			: null,
		hasUnreadComment: Boolean(link && directory?.hasUnreadComment),
		latestQuote:
			quote?.companyId === access.companyId && quote.contractId === contract.root._id
				? {
						id: quote._id,
						state: quote.state,
						canonicalKey: quote.canonicalKey,
						url: quote.url ?? null,
						message: quote.message ?? null
					}
				: null
	};
}
export const state = query({
	args: { contractId: v.string() },
	returns: v.union(liveContractMetadata, v.null()),
	handler: async (ctx, { contractId }) => {
		const access = await requireMembership(ctx);
		return readLiveContract(ctx, access, contractId, await installation(ctx, access.companyId));
	}
});
export const batchState = query({
	args: { contractIds: v.array(v.string()) },
	returns: v.array(
		v.object({
			contractId: v.string(),
			contract: v.union(liveContractMetadata, v.null())
		})
	),
	handler: async (ctx, { contractIds }) => {
		if (contractIds.length > 8) throw apiError('VALIDATION', 'Request at most 8 contracts.');
		const access = await requireMembership(ctx);
		const connection = await installation(ctx, access.companyId);
		return Promise.all(
			[...new Set(contractIds)].map(async (contractId) => ({
				contractId,
				contract: await readLiveContract(ctx, access, contractId, connection)
			}))
		);
	}
});
export const home = query({
	args: {},
	returns: paginationResultValidator(contractCard),
	handler: async (ctx) => {
		const access = await requireMembership(ctx);
		return readDirectory(ctx, access.company, '', { numItems: 24, cursor: null });
	}
});

export const create = mutation({
	args: {
		membershipId: v.id('memberships'),
		title: v.string(),
		operationId: v.string()
	},
	returns: v.union(
		v.object({
			status: v.literal('created'),
			id: v.id('contracts'),
			contract: contractMetadata
		}),
		v.object({ status: v.literal('deleted') }),
		v.object({ status: v.literal('association-required') })
	),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx, args.membershipId);
		validateOperationId(args.operationId);
		const key = actionKey(access, 'create', args.operationId);
		const inputs = JSON.stringify([args.title]);
		const prior = await receipt(ctx, key, inputs);
		if (prior) {
			if (prior.companyId !== access.companyId)
				throw new Error('Create receipt ownership is invalid.');
			const contractId = ctx.db.normalizeId('contracts', prior.result);
			const contract = contractId ? await accessibleContractState(ctx, contractId, access) : null;
			if (!contract) return { status: 'deleted' as const };
			return {
				status: 'created' as const,
				id: contract.root._id,
				contract: metadataOf(contract)
			};
		}
		if (await installation(ctx, access.companyId))
			return { status: 'association-required' as const };
		const name = contractTitle(args.title);
		const contract = await createContract(ctx, access, name);
		await remember(ctx, access.companyId, key, inputs, contract.root._id, contract.root._id);
		return {
			status: 'created' as const,
			id: contract.root._id,
			contract: metadataOf(contract)
		};
	}
});

export const save = mutation({
	args: {
		membershipId: v.id('memberships'),
		contractId: v.id('contracts'),
		operationId: v.string(),
		expectedStateRevision: v.number(),
		selections
	},
	returns: saveResult,
	handler: async (
		ctx,
		{ contractId, membershipId, operationId, expectedStateRevision, selections }
	) => {
		const access = await requireMembership(ctx, membershipId);
		validateOperationId(operationId);
		const contract = await accessibleContractState(ctx, contractId, access);
		if (!contract) return { status: 'deleted' as const };
		return saveSelections(ctx, access, contract, {
			operationId,
			expectedStateRevision,
			selections
		});
	}
});

export const rename = mutation({
	args: {
		membershipId: v.id('memberships'),
		contractId: v.id('contracts'),
		title: v.string()
	},
	returns: v.null(),
	handler: async (ctx, { contractId, membershipId, title: value }) => {
		const access = await requireMembership(ctx, membershipId);
		const contract = await accessibleContractState(ctx, contractId, access);
		if (!contract) throw apiError('NOT_FOUND', 'This contract was deleted.');
		if (await installation(ctx, access.companyId))
			throw apiError('CONFLICT', 'Contract names are controlled by the linked HubSpot deal.');
		const name = contractTitle(value);
		if (name === contract.root.title) return null;
		const savedAt = Math.max(Date.now(), contract.root.savedAt + 1);
		await patchContract(ctx, contract, {
			title: name,
			buyer: { kind: 'manual' as const },
			savedAt
		});
		return null;
	}
});

export const remove = mutation({
	args: { membershipId: v.id('memberships'), contractId: v.id('contracts') },
	returns: v.null(),
	handler: async (ctx, { contractId, membershipId }) => {
		const access = await requireMembership(ctx, membershipId);
		const contract = await accessibleContractState(ctx, contractId, access);
		await ensureContractCleanup(ctx, access.companyId, contractId, Boolean(contract));
		if (!contract) return null;
		await clearBuyerRefresh(ctx, contractId);
		await ctx.db.delete('contracts', contractId);
		return null;
	}
});

export async function createContract(
	ctx: MutationCtx,
	access: CompanyAccess,
	name: string,
	hubspot?: ContractHubspotLink
) {
	await requireContractWork(ctx, { root: { companyId: access.companyId }, hubspot });
	const pointer = await currentPointer(ctx, access.companyId);
	const version = pointer?.versionId
		? await ctx.db.get('templateVersions', pointer.versionId)
		: null;
	if (!version || version.companyId !== access.companyId)
		throw apiError('VALIDATION', 'The contract template is not available.');
	const id = await ctx.db.insert('contracts', {
		companyId: access.companyId,
		title: name,
		hubspot,
		buyer: hubspot ? { kind: 'hubspot', company: null } : { kind: 'manual' },
		creatorId: access.profile._id,
		templateVersionId: version._id,
		stateRevision: 0,
		metadataRevision: 0,
		concessions: [],
		review: { generation: 0 },
		savedAt: Date.now()
	});
	if (hubspot) await assertHubspotAssociationAvailable(ctx, access.companyId, id, hubspot);
	if (version.mutability === 'mutable')
		await ctx.db.patch('templateVersions', version._id, { mutability: 'frozen' as const });
	const contract = contractFromRoot((await ctx.db.get('contracts', id))!);
	await writeDirectory(ctx, contract);
	return contract;
}
