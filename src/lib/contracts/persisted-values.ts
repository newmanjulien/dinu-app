import type { ContractState, ReadyContract } from './saved';
import type { ContractWorkBlock } from './work-policy';
import { MAX_PLAYBOOK_ITEMS } from '$lib/playbook/limits';
import { validTemplate } from '$lib/templates/content-validation';
import { object, text, finite, natural, hasEnumKey, array } from '$lib/utils/value-predicates';

// Compile-time exhaustive literal unions; no backend runtime validators.
const WORK_BLOCKS: Record<ContractWorkBlock, true> = {
	'association-required': true,
	'deal-unavailable': true
};
const HUBSPOT_AVAILABILITIES: Record<NonNullable<ContractState['hubspot']>['availability'], true> =
	{
		available: true,
		unavailable: true
	};
const CONCESSION_STATUSES: Record<ContractState['concessions'][number]['status'], true> = {
	pending: true,
	approved: true,
	rejected: true
};
function validReviewRequest(value: unknown) {
	return (
		value === undefined ||
		(object(value) &&
			natural(value.generation) &&
			text(value.deliveryId) &&
			text(value.requesterId) &&
			finite(value.requestedAt))
	);
}
function validReviewCompletion(value: unknown) {
	return (
		value === undefined ||
		(object(value) &&
			natural(value.generation) &&
			((value.kind === 'awaitingConfirmation' &&
				text(value.reviewerId) &&
				finite(value.decidedAt)) ||
				(value.kind === 'queued' && text(value.deliveryId))))
	);
}
function validReview(value: unknown) {
	return (
		object(value) &&
		natural(value.generation) &&
		validReviewRequest(value.request) &&
		validReviewCompletion(value.completion)
	);
}
function validHubSpot(value: unknown) {
	return (
		value === undefined ||
		(object(value) &&
			text(value.connectionId) &&
			text(value.accountId) &&
			text(value.dealId) &&
			natural(value.generation) &&
			value.generation > 0 &&
			hasEnumKey(HUBSPOT_AVAILABILITIES, value.availability))
	);
}
export function validContractState(value: unknown): value is ContractState {
	return (
		object(value) &&
		text(value.title) &&
		validReview(value.review) &&
		natural(value.stateRevision) &&
		natural(value.metadataRevision) &&
		validHubSpot(value.hubspot) &&
		(value.workBlock === undefined ||
			value.workBlock === null ||
			hasEnumKey(WORK_BLOCKS, value.workBlock)) &&
		(value.lastOperationId === null || text(value.lastOperationId)) &&
		array(
			value.concessions,
			(entry) =>
				object(entry) &&
				text(entry.itemId) &&
				text(entry.optionId) &&
				hasEnumKey(CONCESSION_STATUSES, entry.status) &&
				(entry.reviewedBy === undefined || text(entry.reviewedBy)) &&
				(entry.reviewedAt === undefined || finite(entry.reviewedAt)),
			MAX_PLAYBOOK_ITEMS
		)
	);
}

type Metadata = ReadyContract['contract'];
export function validContractMetadata(value: unknown, id: string): value is Metadata {
	return (
		object(value) &&
		value._id === id &&
		text(value.creatorId) &&
		text(value.companyId) &&
		text(value.templateVersionId) &&
		finite(value._creationTime) &&
		finite(value.savedAt) &&
		validContractState(value)
	);
}

export function validSnapshot(value: unknown, id: string): value is ReadyContract {
	return (
		object(value) &&
		value.status === 'ready' &&
		value.id === id &&
		validContractMetadata(value.contract, id) &&
		validTemplate(value.snapshot, value.contract.companyId)
	);
}
