import type { Infer } from 'convex/values';
import type {
	contractMetadata,
	liveContractMetadata,
	contractState,
	saveResult
} from '../../convex/contracts/lib/savedValidators';
import type { Id } from '../../convex/_generated/dataModel';
import type { TemplateContent } from '../templates/model';

export type ReadyContract = {
	id: string;
	status: 'ready';
	snapshot: TemplateContent;
	contract: Infer<typeof contractMetadata>;
};
export type ContractState = Infer<typeof contractState>;
export type LiveContractMetadata = Infer<typeof liveContractMetadata>;
export type ContractBuyerLink = NonNullable<LiveContractMetadata['buyerLink']>;
export type LiveContractState = Omit<
	LiveContractMetadata,
	'buyerName' | 'requestDelivery' | 'buyerLink' | 'hasUnreadComment' | 'latestQuote'
>;

export function persistedContractMetadata({
	buyerName: _buyerName,
	requestDelivery: _requestDelivery,
	buyerLink: _buyerLink,
	hasUnreadComment: _hasUnreadComment,
	latestQuote: _latestQuote,
	...metadata
}: LiveContractMetadata): LiveContractState {
	return metadata;
}
export type ContractSaveResult = Infer<typeof saveResult>;
export type ContractDestination = { kind: 'new' } | { kind: 'saved'; id: string };
export type ContractSnapshotResult =
	ReadyContract | { id: string; status: 'loading' | 'missing' | 'error' };

/** Canonical metadata has one freshness version, independent of business revisions. */
export function olderContractState(next: ContractState, current: ContractState) {
	return next.metadataRevision < current.metadataRevision;
}

export type ContractCreationInput =
	| { kind: 'manual'; name: string }
	| { kind: 'deal'; dealId: string; connectionId: Id<'hubspotConnections'> };
