import { v } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { providerScope } from './bookingValidators';

export const CONFIG_TTL_MS = 30 * 60_000;
export const SLOTS_TTL_MS = 2 * 60_000;
export const REFRESH_LEASE_MS = 60_000;
export const MAX_CACHED_SLOTS = 6000;

const availabilityStatus = v.union(v.literal('ready'), v.literal('unavailable'));
export const calendarLocation = v.object({
	type: v.literal('integration'),
	integration: v.literal('google-meet')
});
export const calendarSlot = v.object({ start: v.string(), end: v.string() });
export const availabilityData = v.object({
	status: availabilityStatus,
	duration: v.number(),
	minimumBookingNotice: v.number(),
	location: v.optional(calendarLocation),
	scope: v.optional(providerScope),
	configFetchedAt: v.number(),
	slots: v.array(calendarSlot),
	slotsFetchedAt: v.number()
});
export const storedAvailabilityCache = availabilityData.extend({
	key: v.literal('default'),
	refreshGeneration: v.number(),
	refreshingSince: v.optional(v.number()),
	refreshRequested: v.optional(v.boolean())
});
export const cachedAvailabilityResult = v.object({
	status: v.union(v.literal('ready'), v.literal('cold'), v.literal('unavailable')),
	duration: v.number(),
	minimumBookingNotice: v.number(),
	slots: v.array(calendarSlot),
	slotsFetchedAt: v.number(),
	refreshing: v.boolean()
});
export const refreshOwner = {
	cacheId: v.id('calAvailabilityCache'),
	generation: v.number()
};

export function readAvailabilityCache(ctx: QueryCtx) {
	return ctx.db
		.query('calAvailabilityCache')
		.withIndex('by_key', (q) => q.eq('key', 'default'))
		.unique();
}

/** Call inside the booking/webhook commit so an older slot response cannot undo its changes. */
export async function queueAvailabilityRefresh(ctx: MutationCtx) {
	const cache = await readAvailabilityCache(ctx);
	const refreshing =
		cache?.refreshingSince !== undefined && Date.now() < cache.refreshingSince + REFRESH_LEASE_MS;
	if (cache)
		await ctx.db.patch('calAvailabilityCache', cache._id, {
			slotsFetchedAt: 0,
			refreshRequested: true
		});
	else
		await ctx.db.insert('calAvailabilityCache', {
			key: 'default',
			status: 'unavailable',
			duration: 0,
			minimumBookingNotice: 0,
			configFetchedAt: 0,
			slots: [],
			slotsFetchedAt: 0,
			refreshGeneration: 0,
			refreshRequested: true
		});
	// Coalesce notifications even before the scheduled action has claimed its lease.
	if (!refreshing && !cache?.refreshRequested)
		await ctx.scheduler.runAfter(0, internal.csm.bookings.refreshAvailabilityInBackground, {});
}

/** Only the current, unexpired owner may publish or release a refresh. */
export async function ownedAvailabilityRefresh(
	ctx: MutationCtx,
	cacheId: Id<'calAvailabilityCache'>,
	generation: number
): Promise<Doc<'calAvailabilityCache'> | null> {
	const cache = await ctx.db.get('calAvailabilityCache', cacheId);
	return cache?.refreshGeneration === generation &&
		cache.refreshingSince !== undefined &&
		Date.now() < cache.refreshingSince + REFRESH_LEASE_MS
		? cache
		: null;
}
