import { patchContract, type Contract, type ContractHubspotLink } from './state';
import { ConvexError } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { workBlockMessage, type ContractWorkBlock } from '../../../lib/contracts/work-policy';
import { installation } from '../../hubspot/lib/installation';

export function blockForConnection(
	connection: Pick<Doc<'hubspotConnections'>, '_id' | 'accountId'> | null,
	link: ContractHubspotLink | undefined
): ContractWorkBlock | null {
	if (!connection) return null;
	if (!link || link.connectionId !== connection._id || link.accountId !== connection.accountId)
		return 'association-required';
	return link.availability === 'unavailable' ? 'deal-unavailable' : null;
}

export async function requireContractWork(
	ctx: QueryCtx,
	contract: { root: { companyId: Doc<'companies'>['_id'] }; hubspot?: ContractHubspotLink }
) {
	const connection = await installation(ctx, contract.root.companyId);
	const block = blockForConnection(connection, contract.hubspot);
	if (block) throw new ConvexError({ code: block, message: workBlockMessage(block) });
	return connection;
}

/** Callers fence provider evidence before marking the current matching destination. */
export async function markDealUnavailable(ctx: MutationCtx, contract: Contract) {
	if (!contract.hubspot) return;
	if (contract.hubspot.availability === 'unavailable') return;
	await patchContract(ctx, contract, {
		hubspot: { ...contract.hubspot, availability: 'unavailable' as const }
	});
}
