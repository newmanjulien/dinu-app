import { v } from 'convex/values';

export const providerScope = v.object({ eventTypeId: v.number(), organizerId: v.number() });
export const bookingMode = v.union(v.literal('setup'), v.literal('support'));
export const bookingStatus = v.union(
	v.literal('submitting'),
	v.literal('scheduled'),
	v.literal('completed'),
	v.literal('cancelled'),
	v.literal('failed')
);
export const storedBooking = v.object({
	companyId: v.id('companies'),
	profileId: v.id('profiles'),
	mode: bookingMode,
	operationId: v.string(),
	calUid: v.optional(v.string()),
	start: v.string(),
	end: v.optional(v.string()),
	timeZone: v.string(),
	status: bookingStatus,
	error: v.optional(v.string()),
	lastSyncedAt: v.optional(v.number()),
	lastManualSyncAt: v.optional(v.number()),
	updatedAt: v.number(),
	sendClaimedAt: v.optional(v.number()),
	providerUpdatedAt: v.optional(v.number())
});
export const bookingView = v.object({
	id: v.id('csmBookings'),
	operationId: v.string(),
	mode: bookingMode,
	status: bookingStatus,
	start: v.string(),
	timeZone: v.string(),
	error: v.union(v.string(), v.null())
});
export const bookingAck = v.object({ bookingId: v.id('csmBookings'), operationId: v.string() });
export const reconcileResult = v.union(
	v.literal('settled'),
	v.literal('expired'),
	v.literal('unchanged'),
	v.literal('throttled')
);
export const bookingProgress = v.object({
	state: v.union(
		v.literal('ready'),
		v.literal('in-progress'),
		v.literal('uncertain'),
		v.literal('completed')
	)
});
export const setupCallView = v.union(
	v.null(),
	v.object({
		state: v.union(v.literal('scheduled'), v.literal('cancelled')),
		start: v.string(),
		end: v.string()
	})
);
export const providerBooking = v.object({
	uid: v.string(),
	start: v.string(),
	end: v.string(),
	status: v.union(
		v.literal('accepted'),
		v.literal('pending'),
		v.literal('cancelled'),
		v.literal('rejected')
	),
	fromUid: v.optional(v.string()),
	toUid: v.optional(v.string()),
	updatedAt: v.number()
});
