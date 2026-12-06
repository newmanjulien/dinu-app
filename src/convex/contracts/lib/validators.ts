import { v } from 'convex/values';
import { contractConcession, contractReview } from './changeValidators';
import { hubspotLink } from '../../hubspot/lib/validators';

export const selections = v.record(v.id('playbookItems'), v.string());

export const contractBuyer = v.union(
	v.object({ kind: v.literal('manual') }),
	v.object({
		kind: v.literal('hubspot'),
		company: v.union(v.object({ id: v.string(), name: v.string() }), v.null())
	})
);

export const storedContract = v.object({
	companyId: v.id('companies'),
	creatorId: v.id('profiles'),
	templateVersionId: v.id('templateVersions'),
	title: v.string(),
	buyer: contractBuyer,
	hubspot: v.optional(hubspotLink),
	savedAt: v.number(),
	stateRevision: v.number(),
	metadataRevision: v.number(),
	lastOperation: v.optional(v.object({ id: v.string(), callerId: v.id('profiles') })),
	concessions: v.array(contractConcession),
	review: contractReview,
	quoteRequests: v.optional(
		v.object({
			watermark: v.number(),
			latest: v.optional(v.object({ requestedAt: v.number(), pushId: v.id('hubspotQuotePushes') }))
		})
	)
});

// INVARIANT: Refresh bookkeeping owns only attempt timing; the contract owns its destination.
export const contractBuyerRefresh = v.object({
	contractId: v.id('contracts'),
	connectionVersion: v.number(),
	generation: v.number(),
	attempt: v.string(),
	leaseUntil: v.number(),
	dueAt: v.number(),
	suppressed: v.boolean()
});

export const requestDeliveryStatus = v.object({
	generation: v.number(),
	requestedAt: v.number(),
	status: v.union(
		v.literal('sending'),
		v.literal('sent'),
		v.literal('failed'),
		v.literal('uncertain')
	),
	completedAt: v.optional(v.number()),
	error: v.optional(v.string()),
	retryAt: v.optional(v.number()),
	retryEligible: v.boolean()
});
