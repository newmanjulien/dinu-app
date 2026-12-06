import { v } from 'convex/values';

export const deviceCategory = v.union(
	v.literal('computer'),
	v.literal('phone'),
	v.literal('tablet')
);
export const activityOpening = v.object({
	companyId: v.id('companies'),
	contractId: v.id('contracts'),
	linkId: v.id('buyerLinks'),
	// Domain-separated contract-scoped hash derived from the server cookie or ephemeral opening ID.
	visitorKey: v.string(),
	// Verified same-company identity; external visitors remain cookie-scoped.
	profileId: v.optional(v.id('profiles')),
	openingId: v.string(),
	// Reloads/tabs retain delivery IDs while sharing a single visible visit.
	visitId: v.optional(v.id('buyerActivityOpenings')),
	lastActivityAt: v.optional(v.number()),
	acceptedAt: v.number(),
	expiresAt: v.number(),
	visitorNumber: v.number(),
	returning: v.boolean(),
	clauseCount: v.number(),
	eventCount: v.number(),
	lastClauseAt: v.optional(v.number()),
	device: v.optional(deviceCategory),
	city: v.optional(v.string())
});
const openingChild = v.object({
	companyId: v.id('companies'),
	contractId: v.id('contracts'),
	openingId: v.id('buyerActivityOpenings'),
	expiresAt: v.number()
});
export const activityReceipt = openingChild.extend({
	eventId: v.string(),
	sequence: v.number(),
	itemId: v.string()
});
