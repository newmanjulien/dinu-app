import { apiError } from '../../platform/lib/apiErrors';
import type { Infer } from 'convex/values';
import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { accessibleContract, requireMembership, type CompanyAccess } from '../../accounts/lib/auth';
import { hubspotLink } from '../../hubspot/lib/validators';
import { writeDirectory } from './directory';
import { canonicalJson } from '../../../lib/utils/canonical-json';
import { syncBuyerLinkMetadata } from '../../buyer/links';

export type ContractHubspotLink = Infer<typeof hubspotLink>;

/** Provider association lives on the business root; listings retain their own compact projection. */
export type Contract = {
	root: Doc<'contracts'>;
	hubspot?: ContractHubspotLink;
};

export function contractFromRoot(root: Doc<'contracts'>): Contract {
	return { root, hubspot: root.hubspot };
}

export async function accessibleContractState(
	ctx: QueryCtx,
	id: Id<'contracts'>,
	access: CompanyAccess
) {
	const root = accessibleContract(await ctx.db.get('contracts', id), access);
	return root ? contractFromRoot(root) : null;
}

/** Generic seller authorization belongs to the contract domain, independent of buyer links. */
export async function seller(
	ctx: QueryCtx,
	args: { membershipId?: Id<'memberships'>; contractId: Id<'contracts'> }
) {
	const access = await requireMembership(ctx, args.membershipId);
	const contract = await accessibleContractState(ctx, args.contractId, access);
	if (!contract) throw apiError('UNAVAILABLE', 'This contract is unavailable.');
	return { access, contract };
}

export async function hasOtherHubspotAssociation(
	ctx: QueryCtx,
	companyId: Id<'companies'>,
	link: Pick<ContractHubspotLink, 'connectionId' | 'dealId'>,
	contractId?: Id<'contracts'>
) {
	const owners = await ctx.db
		.query('contracts')
		.withIndex('by_companyId_and_hubspot_connectionId_and_hubspot_dealId', (q) =>
			q
				.eq('companyId', companyId)
				.eq('hubspot.connectionId', link.connectionId)
				.eq('hubspot.dealId', link.dealId)
		)
		.take(2);
	return owners.some((owner) => owner._id !== contractId);
}

export async function assertHubspotAssociationAvailable(
	ctx: QueryCtx,
	companyId: Id<'companies'>,
	contractId: Id<'contracts'>,
	link: ContractHubspotLink
) {
	if (await hasOtherHubspotAssociation(ctx, companyId, link, contractId))
		throw new ConvexError({
			code: 'hubspot-deal-already-linked',
			message: 'This deal is already linked to another contract.'
		});
}

type ContractChanges = Partial<
	Omit<
		Doc<'contracts'>,
		'_id' | '_creationTime' | 'companyId' | 'creatorId' | 'templateVersionId' | 'metadataRevision'
	>
>;

/** One root write and only changed listing/link metadata fields. */
export async function patchContract(
	ctx: MutationCtx,
	contract: Contract,
	changes: ContractChanges,
	options: {
		hasUnreadComment?: boolean;
		directoryRow?: Doc<'contractDirectory'>;
	} = {}
): Promise<Contract> {
	const { hubspot, ...fields } = changes;
	const rootChanges = Object.fromEntries(
		Object.entries(fields).filter(
			([key, value]) =>
				canonicalJson(value ?? null) !==
				canonicalJson(contract.root[key as keyof Doc<'contracts'>] ?? null)
		)
	) as typeof fields;
	const associationChanged =
		'hubspot' in changes &&
		canonicalJson(hubspot ?? null) !== canonicalJson(contract.hubspot ?? null);
	if (associationChanged || fields.buyer?.kind === 'manual')
		await clearBuyerRefresh(ctx, contract.root._id);
	if (associationChanged && hubspot)
		await assertHubspotAssociationAvailable(
			ctx,
			contract.root.companyId,
			contract.root._id,
			hubspot
		);
	if (Object.keys(rootChanges).length || associationChanged) {
		const nextRootChanges = {
			...rootChanges,
			...(associationChanged ? { hubspot } : {}),
			metadataRevision: contract.root.metadataRevision + 1
		};
		await ctx.db.patch('contracts', contract.root._id, nextRootChanges);
		contract.root = { ...contract.root, ...nextRootChanges };
		contract.hubspot = contract.root.hubspot;
	}
	if ('title' in rootChanges || 'buyer' in rootChanges)
		await syncBuyerLinkMetadata(ctx, contract.root);
	if (
		associationChanged ||
		'title' in rootChanges ||
		'savedAt' in rootChanges ||
		options.hasUnreadComment !== undefined
	)
		await writeDirectory(ctx, contract, options);
	return contract;
}

/** Mutation-only lifecycle hook; stable contract reads never depend on refresh bookkeeping. */
export async function clearBuyerRefresh(ctx: MutationCtx, contractId: Id<'contracts'>) {
	const row = await ctx.db
		.query('contractBuyerRefreshes')
		.withIndex('by_contractId', (q) => q.eq('contractId', contractId))
		.unique();
	if (row) await ctx.db.delete('contractBuyerRefreshes', row._id);
}
