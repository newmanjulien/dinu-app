import { v } from 'convex/values';

export const deletionIdentity = v.object({ issuer: v.string(), clerkId: v.string() });

export const deletingCompanyRecord = v.object({
	id: v.id('companies'),
	executionId: v.string(),
	requestedAt: v.number(),
	issuer: v.string(),
	clerkId: v.string()
});
// INVARIANT: Reversible pre-Clerk holds live on companies; cleanup starts only after confirmed erasure.
const holdIdentity = v.object({ issuer: v.string(), clerkId: v.string() });
export const companyDeletionHold = v.union(
	holdIdentity.extend({
		status: v.literal('deleting'),
		inFlight: v.boolean(),
		executionId: v.string(),
		requestedAt: v.number()
	}),
	holdIdentity.extend({ status: v.literal('cleaning') })
);
