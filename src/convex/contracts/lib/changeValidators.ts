import { v } from 'convex/values';

const concessionStatus = v.union(
	v.literal('approved'),
	v.literal('pending'),
	v.literal('rejected')
);

export const contractConcession = v.object({
	itemId: v.id('playbookItems'),
	optionId: v.string(),
	status: concessionStatus,
	reviewedBy: v.optional(v.id('profiles')),
	reviewedAt: v.optional(v.number())
});

export const decisionAction = v.union(v.literal('approve'), v.literal('decline'));

export const workBlock = v.union(
	v.null(),
	v.literal('association-required'),
	v.literal('deal-unavailable')
);

const contractReviewRequest = v.object({
	generation: v.number(),
	deliveryId: v.id('emailDeliveries'),
	requesterId: v.id('profiles'),
	requestedAt: v.number()
});

const contractReviewCompletion = v.union(
	v.object({
		generation: v.number(),
		kind: v.literal('awaitingConfirmation'),
		reviewerId: v.id('profiles'),
		decidedAt: v.number()
	}),
	v.object({
		generation: v.number(),
		kind: v.literal('queued'),
		deliveryId: v.id('emailDeliveries')
	})
);

export const contractReview = v.object({
	generation: v.number(),
	request: v.optional(contractReviewRequest),
	completion: v.optional(contractReviewCompletion)
});
