import type { Id } from '../../convex/_generated/dataModel';

export type ConcessionStatus = 'approved' | 'pending' | 'rejected';

export type ContractConcession = {
	itemId: Id<'playbookItems'>;
	optionId: string;
	status: ConcessionStatus;
	reviewedBy?: Id<'profiles'>;
	reviewedAt?: number;
};

export type DecisionAction = 'approve' | 'decline';

export type WorkBlock = null | 'association-required' | 'deal-unavailable';

export type ContractReview = {
	generation: number;
	request?: {
		generation: number;
		deliveryId: Id<'emailDeliveries'>;
		requesterId: Id<'profiles'>;
		requestedAt: number;
	};
	completion?:
		| {
				generation: number;
				kind: 'awaitingConfirmation';
				reviewerId: Id<'profiles'>;
				decidedAt: number;
		  }
		| {
				generation: number;
				kind: 'queued';
				deliveryId: Id<'emailDeliveries'>;
		  };
};

export function concessionSelectionMap(
	concessions: readonly ContractConcession[]
): Record<string, string> {
	const result: Record<string, string> = {};
	for (const entry of concessions) result[entry.itemId] = entry.optionId;
	return result;
}

export function approvedConcessionMap(
	concessions: readonly ContractConcession[]
): Record<string, string> {
	const result: Record<string, string> = {};
	for (const entry of concessions)
		if (entry.status === 'approved') result[entry.itemId] = entry.optionId;
	return result;
}

export function contractReadiness(
	concessions: readonly ContractConcession[],
	block: WorkBlock = null
) {
	let pendingCount = 0;
	let rejectedCount = 0;
	let approvedCount = 0;
	for (const entry of concessions) {
		if (entry.status === 'pending') pendingCount++;
		else if (entry.status === 'rejected') rejectedCount++;
		else approvedCount++;
	}
	return {
		pendingCount,
		rejectedCount,
		approvedCount,
		ready: pendingCount === 0 && rejectedCount === 0 && !block,
		workBlock: block
	};
}
