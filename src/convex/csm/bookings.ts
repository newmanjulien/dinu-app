import { apiError } from '../platform/lib/apiErrors';
import { RateLimiter } from '@convex-dev/rate-limiter';
import { v, type Infer } from 'convex/values';
import { BOOKING_WINDOW_MS, withinBookingWindow } from '../../lib/csm/booking-window';
import { readTextBody } from '../../lib/utils/http-body';
import { components, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import {
	action,
	env,
	httpAction,
	internalAction,
	internalMutation,
	internalQuery,
	mutation,
	query,
	type ActionCtx,
	type MutationCtx
} from '../_generated/server';
import {
	availableCompany,
	liveProfile,
	membershipForProfile,
	requirePermission,
	verifiedIdentity
} from '../accounts/lib/auth';
import { permissionsForRole } from '../accounts/lib/permissions';
import schema from '../schema';
import {
	availabilityData,
	cachedAvailabilityResult,
	CONFIG_TTL_MS,
	MAX_CACHED_SLOTS,
	ownedAvailabilityRefresh,
	queueAvailabilityRefresh,
	readAvailabilityCache,
	REFRESH_LEASE_MS,
	refreshOwner,
	SLOTS_TTL_MS
} from './lib/availability';
import {
	bookingAck,
	bookingMode,
	bookingView,
	providerBooking,
	reconcileResult
} from './lib/bookingValidators';
import {
	activeBooking,
	assertBookingAccess,
	bookingReceipt,
	ownedBooking,
	setupBooking,
	type Booking
} from './lib/bookings';
import {
	bookingMetadata,
	calFailureDetails,
	calRead,
	calRequest,
	configuration,
	creationScope,
	iso,
	matchesBookingMetadata,
	noncreatingRejection,
	object,
	parseBooking,
	sameProviderScope,
	slots,
	validBookingUid,
	validTimeZone,
	verifySignature,
	type ProviderBooking
} from './lib/cal';

const bookingArgs = { bookingId: v.id('csmBookings') };
const memberArgs = { membershipId: v.id('memberships') };
const SYNC_TTL_MS = 5 * 60_000;
const MANUAL_SYNC_TTL_MS = 15_000;
const SEND_RECOVERY_DELAY_MS = 60_000;
const limiter = new RateLimiter(components.rateLimiter, {
	calendar: { kind: 'token bucket', rate: 12, period: 60_000, capacity: 8 },
	status: { kind: 'token bucket', rate: 4, period: 60_000, capacity: 2 },
	book: { kind: 'token bucket', rate: 3, period: 60_000, capacity: 3 }
});
// INVARIANT: Reactive reads contain no wall clock or provider work. Display clocks filter stale slots.
export const cachedAvailability = query({
	args: {},
	returns: cachedAvailabilityResult,
	handler: async (ctx) => {
		await verifiedIdentity(ctx);
		const cache = await readAvailabilityCache(ctx);
		const scope = creationScope();
		if (!scope)
			return {
				status: 'unavailable' as const,
				duration: 0,
				minimumBookingNotice: 0,
				slots: [],
				slotsFetchedAt: 0,
				refreshing: false
			};
		if (!cache || !cache.scope || !sameProviderScope(cache.scope, scope))
			return {
				status: 'cold' as const,
				duration: 0,
				minimumBookingNotice: 0,
				slots: [],
				slotsFetchedAt: 0,
				refreshing: !!cache && cache.refreshingSince !== undefined
			};
		return {
			status: cache.status,
			duration: cache.duration,
			minimumBookingNotice: cache.minimumBookingNotice,
			slots: cache.slots,
			slotsFetchedAt: cache.slotsFetchedAt,
			refreshing: cache.refreshingSince !== undefined
		};
	}
});

export const claimAvailabilityRefresh = internalMutation({
	args: {},
	returns: v.union(schema.doc('calAvailabilityCache'), v.null()),
	handler: async (ctx) => {
		let cache = await readAvailabilityCache(ctx);
		const now = Date.now();
		if (cache?.refreshingSince !== undefined && now < cache.refreshingSince + REFRESH_LEASE_MS) {
			return null;
		}
		const scope = creationScope();
		if (
			cache &&
			!cache.refreshRequested &&
			((!scope && !cache.scope) ||
				(scope && cache.scope && sameProviderScope(scope, cache.scope))) &&
			now < cache.slotsFetchedAt + SLOTS_TTL_MS &&
			now < cache.configFetchedAt + CONFIG_TTL_MS
		)
			return null;
		if (!cache) {
			const cacheId = await ctx.db.insert('calAvailabilityCache', {
				key: 'default',
				status: 'unavailable',
				duration: 0,
				minimumBookingNotice: 0,
				configFetchedAt: 0,
				slots: [],
				slotsFetchedAt: 0,
				refreshGeneration: 0
			});
			cache = (await ctx.db.get('calAvailabilityCache', cacheId))!;
		}
		const generation = cache.refreshGeneration + 1;
		await ctx.db.patch('calAvailabilityCache', cache._id, {
			refreshGeneration: generation,
			refreshingSince: now,
			refreshRequested: undefined
		});
		// A terminated action cannot leave the reactive query reporting a permanent refresh.
		await ctx.scheduler.runAfter(
			REFRESH_LEASE_MS,
			internal.csm.bookings.expireAvailabilityRefresh,
			{
				cacheId: cache._id,
				generation
			}
		);
		return ctx.db.get('calAvailabilityCache', cache._id);
	}
});

export const commitAvailabilityRefresh = internalMutation({
	args: { ...refreshOwner, data: availabilityData },
	returns: v.boolean(),
	handler: async (ctx, { cacheId, generation, data }) => {
		const cache = await ownedAvailabilityRefresh(ctx, cacheId, generation);
		// A booking change queued during this read makes its provider snapshot obsolete.
		if (!cache || cache.refreshRequested) return false;
		const scope = creationScope();
		if ((scope && (!data.scope || !sameProviderScope(scope, data.scope))) || (!scope && data.scope))
			return false;
		if (data.slots.length > MAX_CACHED_SLOTS)
			throw apiError('VALIDATION', 'Invalid calendar response.');
		const now = Date.now();
		await ctx.db.patch('calAvailabilityCache', cacheId, {
			...data,
			location: data.location,
			scope: data.scope,
			slots: data.slots.filter((slot) =>
				withinBookingWindow(slot.start, now, data.minimumBookingNotice)
			),
			refreshingSince: undefined,
			refreshRequested: undefined
		});
		return true;
	}
});

export const releaseAvailabilityRefresh = internalMutation({
	args: refreshOwner,
	returns: v.null(),
	handler: async (ctx, { cacheId, generation }) => {
		const cache = await ownedAvailabilityRefresh(ctx, cacheId, generation);
		if (!cache) return null;
		await ctx.db.patch('calAvailabilityCache', cacheId, {
			refreshingSince: undefined
		});
		if (cache.refreshRequested)
			await ctx.scheduler.runAfter(0, internal.csm.bookings.refreshAvailabilityInBackground, {});
		return null;
	}
});

export const expireAvailabilityRefresh = internalMutation({
	args: refreshOwner,
	returns: v.null(),
	handler: async (ctx, { cacheId, generation }) => {
		const cache = await ctx.db.get('calAvailabilityCache', cacheId);
		if (
			cache?.refreshGeneration === generation &&
			cache.refreshingSince !== undefined &&
			Date.now() >= cache.refreshingSince + REFRESH_LEASE_MS
		) {
			await ctx.db.patch('calAvailabilityCache', cacheId, {
				refreshingSince: undefined
			});
			if (cache.refreshRequested)
				await ctx.scheduler.runAfter(0, internal.csm.bookings.refreshAvailabilityInBackground, {});
		}
		return null;
	}
});

async function refreshCalendar(ctx: ActionCtx, identityKey?: string): Promise<null> {
	const cache: Doc<'calAvailabilityCache'> | null = await ctx.runMutation(
		internal.csm.bookings.claimAvailabilityRefresh,
		{}
	);
	if (!cache) return null;
	const owner = { cacheId: cache._id, generation: cache.refreshGeneration };
	try {
		const scope = creationScope();
		let duration = 0;
		let minimumBookingNotice = 0;
		let location: Infer<typeof availabilityData>['location'];
		let configFetchedAt = Date.now();
		if (scope) {
			if (identityKey) await limiter.limit(ctx, 'calendar', { key: identityKey, throws: true });
			if (
				cache.location &&
				cache.scope &&
				sameProviderScope(scope, cache.scope) &&
				cache.duration > 0 &&
				Date.now() < cache.configFetchedAt + CONFIG_TTL_MS
			) {
				duration = cache.duration;
				minimumBookingNotice = cache.minimumBookingNotice;
				location = cache.location;
				configFetchedAt = cache.configFetchedAt;
			} else {
				const config = await configuration(ctx, scope);
				configFetchedAt = Date.now();
				// Locked ops decision: Google Meet is configured natively in Cal, never patched afterward.
				if (config) {
					duration = config.duration;
					minimumBookingNotice = config.minimumBookingNotice;
					location = { type: 'integration', integration: 'google-meet' };
				}
			}
		}
		let availableSlots: Infer<typeof availabilityData>['slots'] = [];
		if (scope && location) {
			const now = Date.now();
			const dayMs = 24 * 60 * 60_000;
			// Cover complete UTC dates so a provider date boundary cannot truncate the rolling window.
			const start = new Date(Math.floor(now / dayMs) * dayMs).toISOString();
			const end = new Date(Math.ceil((now + BOOKING_WINDOW_MS) / dayMs) * dayMs).toISOString();
			availableSlots = await slots(ctx, start, end, duration, scope, minimumBookingNotice);
		}
		const committed: boolean = await ctx.runMutation(
			internal.csm.bookings.commitAvailabilityRefresh,
			{
				...owner,
				data: {
					status: location ? 'ready' : 'unavailable',
					duration,
					minimumBookingNotice,
					...(location ? { location } : {}),
					...(scope ? { scope } : {}),
					configFetchedAt,
					slots: availableSlots,
					slotsFetchedAt: Date.now()
				}
			}
		);
		if (!committed) await ctx.runMutation(internal.csm.bookings.releaseAvailabilityRefresh, owner);
		return null;
	} catch (error) {
		await ctx.runMutation(internal.csm.bookings.releaseAvailabilityRefresh, owner);
		throw error;
	}
}

export const refreshAvailability = action({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		const identity = await verifiedIdentity(ctx);
		return refreshCalendar(ctx, identity.tokenIdentifier);
	}
});

/** Transactional booking invalidation bypasses slot freshness through the queued-refresh marker. */
export const refreshAvailabilityInBackground = internalAction({
	args: {},
	returns: v.null(),
	handler: (ctx) => refreshCalendar(ctx)
});

export const book = mutation({
	args: {
		...memberArgs,
		mode: bookingMode,
		operationId: v.string(),
		start: v.string(),
		timeZone: v.string()
	},
	returns: bookingAck,
	handler: async (ctx, args) => {
		const owner = await requirePermission(ctx, 'manageTemplate', args.membershipId);
		if (!/^[a-zA-Z0-9-]{16,100}$/.test(args.operationId))
			throw apiError('OPERATION_INVALID', 'Invalid booking operation.');
		const replay = await ctx.db
			.query('csmBookings')
			.withIndex('by_operationId', (q) => q.eq('operationId', args.operationId))
			.unique();
		if (replay) {
			if (
				replay.companyId !== owner.companyId ||
				replay.profileId !== owner.profile._id ||
				replay.mode !== args.mode ||
				replay.timeZone !== args.timeZone
			)
				throw apiError('OPERATION_INVALID', 'Invalid booking operation.');
			return { bookingId: replay._id, operationId: replay.operationId };
		}
		const active = await activeBooking(ctx, owner.companyId, owner.profile._id, args.mode);
		if (active) {
			if (active.companyId !== owner.companyId || active.profileId !== owner.profile._id)
				throw apiError('CONFLICT', 'A setup call is already being booked for your company.');
			return { bookingId: active._id, operationId: active.operationId };
		}
		assertBookingAccess(owner, args.mode);
		if (args.mode === 'setup' && (await setupBooking(ctx, owner.companyId))?.status === 'completed')
			throw apiError('CONFLICT', 'Your setup call is already booked.');
		const start = iso(args.start);
		const scope = creationScope();
		const cache = await readAvailabilityCache(ctx);
		const notice =
			cache && scope && cache.scope && sameProviderScope(cache.scope, scope)
				? cache.minimumBookingNotice
				: 0;
		if (!start || !withinBookingWindow(start, Date.now(), notice) || !validTimeZone(args.timeZone))
			throw apiError('VALIDATION', 'Choose an available time.');
		if (!scope) throw apiError('UNAVAILABLE', 'Booking is unavailable.');
		await limiter.limit(ctx, 'book', { key: owner.profile._id, throws: true });
		const bookingId = await ctx.db.insert('csmBookings', {
			companyId: owner.companyId,
			profileId: owner.profile._id,
			mode: args.mode,
			operationId: args.operationId,
			start,
			timeZone: args.timeZone,
			status: 'submitting',
			updatedAt: Date.now()
		});
		await ctx.scheduler.runAfter(0, internal.csm.bookings.send, { bookingId });
		// A terminated sender can still be recovered without another POST.
		await ctx.scheduler.runAfter(
			SEND_RECOVERY_DELAY_MS,
			internal.csm.bookings.reconcileInBackground,
			{
				bookingId
			}
		);
		// Once the requested start passes, a clean empty provider read can release an unresolved block.
		await ctx.scheduler.runAt(Date.parse(start), internal.csm.bookings.reconcileInBackground, {
			bookingId
		});
		return { bookingId, operationId: args.operationId };
	}
});

export const current = query({
	args: { mode: bookingMode, bookingId: v.optional(v.id('csmBookings')) },
	returns: v.union(bookingView, v.null()),
	handler: async (ctx, args) => {
		const owner = await requirePermission(ctx, 'manageTemplate');
		const row = args.bookingId
			? await ownedBooking(ctx, owner, args.bookingId)
			: await activeBooking(ctx, owner.companyId, owner.profile._id, args.mode);
		return row?.mode === args.mode &&
			row.companyId === owner.companyId &&
			row.profileId === owner.profile._id
			? bookingReceipt(row)
			: null;
	}
});

async function eligibleSender(ctx: MutationCtx, row: Booking) {
	const [company, profile, member] = await Promise.all([
		availableCompany(ctx, row.companyId),
		liveProfile(ctx, row.profileId),
		membershipForProfile(ctx, row.profileId)
	]);
	if (
		!company ||
		!profile ||
		member?.companyId !== row.companyId ||
		!permissionsForRole(member.role).manageTemplate ||
		(row.mode === 'setup' ? !!company.templateSourceId : !company.templateSourceId)
	)
		return null;
	const active = await activeBooking(ctx, row.companyId, row.profileId, row.mode);
	if (active?._id !== row._id) return null;
	if (row.mode === 'setup' && (await setupBooking(ctx, row.companyId))?.status === 'completed')
		return null;
	return profile;
}

const sendClaim = v.union(
	v.object({
		row: schema.doc('csmBookings'),
		name: v.string(),
		email: v.string(),
		cache: v.union(schema.doc('calAvailabilityCache'), v.null())
	}),
	v.null()
);
export const claimSend = internalMutation({
	args: bookingArgs,
	returns: sendClaim,
	handler: async (ctx, { bookingId }) => {
		const row = await ctx.db.get('csmBookings', bookingId);
		if (!row || row.status !== 'submitting' || row.sendClaimedAt !== undefined) return null;
		const [profile, cache] = await Promise.all([
			eligibleSender(ctx, row),
			readAvailabilityCache(ctx)
		]);
		const scope = creationScope();
		const notice =
			cache && scope && cache.scope && sameProviderScope(cache.scope, scope)
				? cache.minimumBookingNotice
				: 0;
		const inWindow = withinBookingWindow(row.start, Date.now(), notice);
		if (!profile || !inWindow) {
			await ctx.db.patch('csmBookings', bookingId, {
				status: 'failed',
				error: profile ? 'conflict' : 'access',
				updatedAt: Math.max(Date.now(), row.updatedAt + 1)
			});
			if (profile && !inWindow) await queueAvailabilityRefresh(ctx);
			return null;
		}
		await ctx.db.patch('csmBookings', bookingId, {
			sendClaimedAt: Date.now(),
			updatedAt: Math.max(Date.now(), row.updatedAt + 1)
		});
		// The first watchdog covers an unclaimed job; this one covers a late or terminated sender.
		await ctx.scheduler.runAfter(
			SEND_RECOVERY_DELAY_MS,
			internal.csm.bookings.reconcileInBackground,
			{
				bookingId
			}
		);
		return {
			row: (await ctx.db.get('csmBookings', bookingId))!,
			name: profile.name.trim() || profile.email.split('@')[0] || 'Attendee',
			email: profile.email,
			cache
		};
	}
});
export const authorizeSend = internalMutation({
	args: {
		...bookingArgs,
		expectedUpdatedAt: v.number(),
		expectedProfileId: v.id('profiles'),
		minimumBookingNotice: v.number()
	},
	returns: v.boolean(),
	handler: async (
		ctx,
		{ bookingId, expectedUpdatedAt, expectedProfileId, minimumBookingNotice }
	) => {
		const [row, cache] = await Promise.all([
			ctx.db.get('csmBookings', bookingId),
			readAvailabilityCache(ctx)
		]);
		const scope = creationScope();
		const cachedNotice =
			cache && scope && cache.scope && sameProviderScope(cache.scope, scope)
				? cache.minimumBookingNotice
				: 0;
		const notice = Math.max(cachedNotice, minimumBookingNotice);
		return (
			!!row &&
			row.status === 'submitting' &&
			row.updatedAt === expectedUpdatedAt &&
			row.profileId === expectedProfileId &&
			withinBookingWindow(row.start, Date.now(), notice) &&
			!!(await eligibleSender(ctx, row))
		);
	}
});
export const failSend = internalMutation({
	args: {
		...bookingArgs,
		expectedUpdatedAt: v.number(),
		error: v.string(),
		uncertain: v.boolean()
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const row = await ctx.db.get('csmBookings', args.bookingId);
		if (!row || row.status !== 'submitting' || row.updatedAt !== args.expectedUpdatedAt)
			return null;
		await ctx.db.patch('csmBookings', row._id, {
			status: args.uncertain ? 'submitting' : 'failed',
			error: args.error,
			updatedAt: Math.max(Date.now(), row.updatedAt + 1)
		});
		if (args.error === 'conflict') await queueAvailabilityRefresh(ctx);
		return null;
	}
});
function confirmedStatus(booking: ProviderBooking, now: number): Booking['status'] {
	return booking.status === 'accepted'
		? Date.parse(booking.end) <= now
			? 'completed'
			: 'scheduled'
		: 'cancelled';
}
/** POST/GET confirmation and webhooks publish the same facts, expiry and optimistic slot pruning. */
async function commitBooking(ctx: MutationCtx, row: Booking, booking: ProviderBooking) {
	const now = Date.now();
	const status = confirmedStatus(booking, now);
	await ctx.db.patch('csmBookings', row._id, {
		calUid: booking.uid,
		start: booking.start,
		end: booking.end,
		status,
		error: undefined,
		providerUpdatedAt: booking.updatedAt,
		lastSyncedAt: now,
		updatedAt: Math.max(now, row.updatedAt + 1)
	});
	if (
		status === 'scheduled' &&
		(row.status !== 'scheduled' || row.calUid !== booking.uid || row.end !== booking.end)
	)
		await ctx.scheduler.runAt(Date.parse(booking.end), internal.csm.bookings.completeBooking, {
			bookingId: row._id,
			calUid: booking.uid,
			end: booking.end
		});
	if (booking.status === 'accepted') {
		const cache = await readAvailabilityCache(ctx);
		const start = Date.parse(booking.start),
			end = Date.parse(booking.end);
		if (cache)
			await ctx.db.patch('calAvailabilityCache', cache._id, {
				slots: cache.slots.filter(
					(slot) => Date.parse(slot.end) <= start || Date.parse(slot.start) >= end
				)
			});
	}
}
export const settle = internalMutation({
	args: { ...bookingArgs, expectedUpdatedAt: v.number(), booking: providerBooking },
	returns: v.boolean(),
	handler: async (ctx, { bookingId, expectedUpdatedAt, booking }) => {
		const row = await ctx.db.get('csmBookings', bookingId);
		if (
			!row ||
			row.updatedAt !== expectedUpdatedAt ||
			!(await availableCompany(ctx, row.companyId))
		)
			return false;
		// Direct/list reads cannot replace an unrelated UID or resurrect a cancelled current UID.
		if (row.calUid && row.calUid !== booking.uid && row.calUid !== booking.fromUid) return false;
		if (row.status === 'cancelled' && row.calUid === booking.uid && booking.status === 'accepted')
			return false;
		if (
			row.calUid === booking.uid &&
			row.providerUpdatedAt !== undefined &&
			booking.updatedAt < row.providerUpdatedAt
		)
			return false;
		if (booking.status === 'pending') return false;
		await commitBooking(ctx, row, booking);
		await queueAvailabilityRefresh(ctx);
		return true;
	}
});
export const send = internalAction({
	args: bookingArgs,
	returns: v.null(),
	handler: async (ctx, { bookingId }) => {
		const claimed: Infer<typeof sendClaim> = await ctx.runMutation(
			internal.csm.bookings.claimSend,
			{ bookingId }
		);
		if (!claimed) return null;
		const { row, cache, name, email } = claimed;
		let dispatched = false;
		try {
			const scope = creationScope();
			if (!scope) throw new Error('Booking is unavailable.');
			const config =
				cache?.location &&
				cache.scope &&
				sameProviderScope(cache.scope, scope) &&
				Date.now() < cache.configFetchedAt + CONFIG_TTL_MS
					? {
							duration: cache.duration,
							minimumBookingNotice: cache.minimumBookingNotice,
							location: cache.location
						}
					: await configuration(ctx, scope);
			if (!config) throw new Error('Booking is unavailable.');
			if (!withinBookingWindow(row.start, Date.now(), config.minimumBookingNotice)) {
				await ctx.runMutation(internal.csm.bookings.failSend, {
					bookingId,
					expectedUpdatedAt: row.updatedAt,
					error: 'conflict',
					uncertain: false
				});
				return null;
			}
			// Cal's atomic POST decides slot availability. There is no serial slots preflight or retry.
			const result = await calRequest(
				ctx,
				'bookings',
				'2026-02-25',
				'POST',
				{
					eventTypeId: scope.eventTypeId,
					start: row.start,
					lengthInMinutes: config.duration,
					attendee: { name, email, timeZone: row.timeZone, language: 'en' },
					location: config.location,
					metadata: bookingMetadata(row, scope)
				},
				async () => {
					// Check after provider quota admission, immediately before dispatch, including owner transfer.
					const authorized: boolean = await ctx.runMutation(internal.csm.bookings.authorizeSend, {
						bookingId,
						expectedUpdatedAt: row.updatedAt,
						expectedProfileId: row.profileId,
						minimumBookingNotice: config.minimumBookingNotice
					});
					if (!authorized) throw new Error('Booking access changed.');
					dispatched = true;
				}
			);
			const rejection = noncreatingRejection(result.status, result.body);
			if (rejection) {
				console.warn('csm.booking.rejected', {
					bookingId,
					rejection,
					status: result.status,
					requestId: result.details.requestId
				});
				await ctx.runMutation(internal.csm.bookings.failSend, {
					bookingId,
					expectedUpdatedAt: row.updatedAt,
					error: rejection,
					uncertain: false
				});
				return null;
			}
			const raw =
				result.ok && object(result.body) && result.body.status === 'success'
					? result.body.data
					: null;
			const booking = parseBooking(raw, scope);
			if (
				!booking ||
				!matchesBookingMetadata(raw, row, scope) ||
				booking.status === 'pending' ||
				booking.start !== row.start ||
				Date.parse(booking.end) - Date.parse(booking.start) !== config.duration * 60_000 ||
				!object(raw) ||
				!Array.isArray(raw.attendees) ||
				!raw.attendees.some(
					(a) =>
						object(a) &&
						typeof a.email === 'string' &&
						a.email.toLowerCase() === email.toLowerCase()
				)
			) {
				console.error('csm.booking.uncertain', {
					bookingId,
					status: result.status,
					requestId: result.details.requestId
				});
				throw new Error('Uncertain calendar response.');
			}
			await ctx.runMutation(internal.csm.bookings.settle, {
				bookingId,
				expectedUpdatedAt: row.updatedAt,
				booking
			});
		} catch (error) {
			const details = calFailureDetails(error);
			if (details) console.error('csm.booking.error', { bookingId, dispatched, ...details });
			await ctx.runMutation(internal.csm.bookings.failSend, {
				bookingId,
				expectedUpdatedAt: row.updatedAt,
				error: dispatched ? 'uncertain' : 'unavailable',
				uncertain: dispatched
			});
			if (dispatched) await reconcileCalendar(ctx, bookingId, 'post-send');
		}
		return null;
	}
});

const reconcileTrigger = v.union(
	v.literal('background'),
	v.literal('manual'),
	v.literal('post-send')
);
const reconciliationClaim = v.union(
	v.object({ kind: v.literal('claimed'), row: schema.doc('csmBookings') }),
	v.object({ kind: v.literal('throttled') }),
	v.object({ kind: v.literal('expired') }),
	v.object({ kind: v.literal('skipped') })
);
export const claimReconciliation = internalMutation({
	args: { ...bookingArgs, trigger: reconcileTrigger },
	returns: reconciliationClaim,
	handler: async (ctx, { bookingId, trigger }) => {
		const row = await ctx.db.get('csmBookings', bookingId);
		if (
			!row ||
			!['scheduled', 'submitting', 'cancelled', 'completed'].includes(row.status) ||
			!(await availableCompany(ctx, row.companyId))
		)
			return { kind: 'skipped' as const };
		const now = Date.now();
		const startAt = Date.parse(row.start);
		const pastStart = row.status === 'submitting' && now >= startAt;
		const needsStartExpiryCheck =
			pastStart && (row.lastSyncedAt === undefined || row.lastSyncedAt < startAt);
		if (trigger === 'manual') {
			if (row.lastManualSyncAt !== undefined && now < row.lastManualSyncAt + MANUAL_SYNC_TTL_MS)
				return { kind: 'throttled' as const };
			if (
				row.status === 'submitting' &&
				!pastStart &&
				row.error !== 'uncertain' &&
				now < (row.sendClaimedAt ?? row._creationTime) + SEND_RECOVERY_DELAY_MS
			)
				return { kind: 'throttled' as const };
		} else if (trigger === 'background') {
			if (
				!needsStartExpiryCheck &&
				row.lastSyncedAt !== undefined &&
				now < row.lastSyncedAt + SYNC_TTL_MS
			)
				return { kind: 'throttled' as const };
			// Normal revisits must not invalidate a sender that is still configuring/dispatching.
			if (
				row.status === 'submitting' &&
				!pastStart &&
				now < (row.sendClaimedAt ?? row._creationTime) + SEND_RECOVERY_DELAY_MS
			)
				return { kind: 'skipped' as const };
		}
		if (row.status === 'submitting' && row.sendClaimedAt === undefined) {
			// An unclaimed job could not have sent a POST, so it is safe to release its block.
			await ctx.db.patch('csmBookings', bookingId, {
				status: 'failed',
				error: pastStart ? 'expired' : 'interrupted',
				updatedAt: Math.max(now, row.updatedAt + 1)
			});
			return { kind: 'expired' as const };
		}
		await ctx.db.patch('csmBookings', bookingId, {
			lastSyncedAt: now,
			...(trigger === 'manual' ? { lastManualSyncAt: now } : {}),
			...(row.status === 'submitting' ? { error: 'uncertain' } : {}),
			updatedAt: Math.max(now, row.updatedAt + 1)
		});
		return { kind: 'claimed' as const, row: (await ctx.db.get('csmBookings', bookingId))! };
	}
});
export const expireSubmitting = internalMutation({
	args: { ...bookingArgs, expectedUpdatedAt: v.number() },
	returns: v.boolean(),
	handler: async (ctx, { bookingId, expectedUpdatedAt }) => {
		const row = await ctx.db.get('csmBookings', bookingId);
		if (
			!row ||
			row.status !== 'submitting' ||
			row.calUid !== undefined ||
			row.updatedAt !== expectedUpdatedAt ||
			Date.now() < Date.parse(row.start)
		)
			return false;
		await ctx.db.patch('csmBookings', bookingId, {
			status: 'failed',
			error: 'expired',
			updatedAt: Math.max(Date.now(), row.updatedAt + 1)
		});
		return true;
	}
});
async function reconcileCalendar(
	ctx: ActionCtx,
	bookingId: Booking['_id'],
	trigger: Infer<typeof reconcileTrigger>
): Promise<Infer<typeof reconcileResult>> {
	const claim: Infer<typeof reconciliationClaim> = await ctx.runMutation(
		internal.csm.bookings.claimReconciliation,
		{ bookingId, trigger }
	);
	if (claim.kind === 'throttled') return 'throttled';
	if (claim.kind === 'expired') return 'expired';
	const scope = creationScope();
	if (claim.kind !== 'claimed' || !scope) return 'unchanged';
	const { row } = claim;
	try {
		let raw: unknown;
		if (row.calUid) {
			raw = await calRead(ctx, `bookings/${encodeURIComponent(row.calUid)}`, '2026-02-25');
			const previous = parseBooking(raw, scope);
			if (previous?.uid === row.calUid && previous.toUid)
				raw = await calRead(ctx, `bookings/${encodeURIComponent(previous.toUid)}`, '2026-02-25');
		} else {
			const q = new URLSearchParams({
				eventTypeId: String(scope.eventTypeId),
				afterStart: new Date(Date.parse(row.start) - 1000).toISOString(),
				beforeEnd: new Date(Date.parse(row.start) + 86_400_000).toISOString(),
				limit: '100'
			});
			const result = await calRequest(ctx, `bookings?${q}`, '2026-05-01', 'GET');
			if (
				!result.ok ||
				!object(result.body) ||
				result.body.status !== 'success' ||
				!Array.isArray(result.body.data) ||
				result.body.data.length > 100
			)
				return 'unchanged';
			const matches = result.body.data.filter((data) => matchesBookingMetadata(data, row, scope));
			if (matches.length === 0) {
				const truncated =
					result.body.data.length >= 100 ||
					(object(result.body.pagination) && result.body.pagination.hasMore === true);
				if (row.status === 'submitting' && !truncated && Date.now() >= Date.parse(row.start)) {
					const expired: boolean = await ctx.runMutation(internal.csm.bookings.expireSubmitting, {
						bookingId,
						expectedUpdatedAt: row.updatedAt
					});
					return expired ? 'expired' : 'unchanged';
				}
				return 'unchanged';
			}
			if (matches.length !== 1) return 'unchanged';
			raw = matches[0];
		}
		const booking = parseBooking(raw, scope);
		if (
			!booking ||
			!matchesBookingMetadata(raw, row, scope) ||
			(!row.calUid && booking.start !== row.start)
		)
			return 'unchanged';
		const settled: boolean = await ctx.runMutation(internal.csm.bookings.settle, {
			bookingId,
			expectedUpdatedAt: row.updatedAt,
			booking
		});
		return settled ? 'settled' : 'unchanged';
	} catch (error) {
		const details = calFailureDetails(error);
		if (details) console.warn('csm.booking.reconcile_failed', { bookingId, ...details });
		// A failed/empty GET before start proves no non-creation. Retain the block; another POST is forbidden.
		return 'unchanged';
	}
}
export const reconcileInBackground = internalAction({
	args: bookingArgs,
	returns: v.null(),
	handler: async (ctx, { bookingId }) => {
		await reconcileCalendar(ctx, bookingId, 'background');
		return null;
	}
});
export const reconcileSetupBooking = action({
	args: { ...memberArgs, manual: v.optional(v.boolean()) },
	returns: reconcileResult,
	handler: async (ctx, { membershipId, manual }): Promise<Infer<typeof reconcileResult>> => {
		const identity = await verifiedIdentity(ctx);
		const bookingId: Id<'csmBookings'> | null = await ctx.runQuery(
			internal.csm.bookings.reconciliationTarget,
			{ membershipId }
		);
		if (!bookingId) return 'unchanged';
		if (manual) await limiter.limit(ctx, 'status', { key: identity.tokenIdentifier, throws: true });
		return reconcileCalendar(ctx, bookingId, manual ? 'manual' : 'background');
	}
});
export const reconciliationTarget = internalQuery({
	args: memberArgs,
	returns: v.union(v.id('csmBookings'), v.null()),
	handler: async (ctx, { membershipId }) => {
		const owner = await requirePermission(ctx, 'manageTemplate', membershipId);
		if (owner.company.templateSourceId) return null;
		return (await setupBooking(ctx, owner.companyId))?._id ?? null;
	}
});
export const authorizeReconciliation = internalQuery({
	args: { ...memberArgs, ...bookingArgs },
	returns: v.null(),
	handler: async (ctx, { membershipId, bookingId }) => {
		const owner = await requirePermission(ctx, 'manageTemplate', membershipId);
		await ownedBooking(ctx, owner, bookingId);
		return null;
	}
});
export const reconcileBooking = action({
	args: { ...memberArgs, ...bookingArgs },
	returns: reconcileResult,
	handler: async (ctx, args): Promise<Infer<typeof reconcileResult>> => {
		const identity = await verifiedIdentity(ctx);
		await ctx.runQuery(internal.csm.bookings.authorizeReconciliation, args);
		await limiter.limit(ctx, 'status', { key: identity.tokenIdentifier, throws: true });
		return reconcileCalendar(ctx, args.bookingId, 'manual');
	}
});

const calendarEvent = v.union(
	v.literal('BOOKING_CREATED'),
	v.literal('BOOKING_RESCHEDULED'),
	v.literal('BOOKING_CANCELLED')
);
export const applyWebhook = internalMutation({
	args: {
		event: calendarEvent,
		uid: v.string(),
		previousUid: v.optional(v.string()),
		bookingId: v.optional(v.string()),
		signature: v.optional(v.string()),
		start: v.string(),
		end: v.string(),
		providerUpdatedAt: v.number()
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		// Refresh even an unrelated booking: it changes this shared event's available slots.
		await queueAvailabilityRefresh(ctx);
		let row = await ctx.db
			.query('csmBookings')
			.withIndex('by_calUid', (q) =>
				q.eq(
					'calUid',
					args.event === 'BOOKING_RESCHEDULED' && args.previousUid ? args.previousUid : args.uid
				)
			)
			.unique();
		if (!row && args.bookingId) {
			const id = ctx.db.normalizeId('csmBookings', args.bookingId);
			const candidate = id ? await ctx.db.get('csmBookings', id) : null;
			const scope = creationScope();
			if (candidate && scope && args.signature === bookingMetadata(candidate, scope).dinuSignature)
				row = candidate;
		}
		if (!row || !(await availableCompany(ctx, row.companyId))) return null;
		const rescheduled = args.event === 'BOOKING_RESCHEDULED';
		// The old UID's cancellation cannot cancel the successor, regardless of delivery order.
		if (row.calUid && row.calUid !== args.uid && (!rescheduled || row.calUid !== args.previousUid))
			return null;
		const linkedSuccessor =
			rescheduled && row.calUid !== args.uid && row.calUid === args.previousUid;
		if (
			!linkedSuccessor &&
			row.providerUpdatedAt !== undefined &&
			args.providerUpdatedAt < row.providerUpdatedAt
		)
			return null;
		if (!linkedSuccessor && row.status === 'cancelled' && args.event !== 'BOOKING_CANCELLED')
			return null;
		const booking: ProviderBooking = {
			uid: args.uid,
			start: args.start,
			end: args.end,
			status: args.event === 'BOOKING_CANCELLED' ? 'cancelled' : 'accepted',
			updatedAt: args.providerUpdatedAt
		};
		if (
			row.calUid === args.uid &&
			row.providerUpdatedAt === args.providerUpdatedAt &&
			row.start === args.start &&
			row.end === args.end &&
			row.status === confirmedStatus(booking, Date.now())
		)
			return null;
		// A linked reschedule restores cancelled -> scheduled after an early cancellation delivery.
		await commitBooking(ctx, row, booking);
		return null;
	}
});
export const webhook = httpAction(async (ctx, request): Promise<Response> => {
	const secret = env.CAL_WEBHOOK_SECRET;
	if (!secret) return new Response('Webhook is not configured', { status: 503 });
	const max = 256 * 1024;
	if (Number(request.headers.get('content-length')) > max)
		return new Response('Webhook payload too large', { status: 413 });
	const reader = request.body?.getReader();
	if (!reader) return new Response('Invalid event', { status: 400 });
	let body: string | null;
	try {
		body = await readTextBody(reader, max);
	} catch {
		return new Response('Invalid event', { status: 400 });
	}
	if (body === null) return new Response('Webhook payload too large', { status: 413 });
	if (!(await verifySignature(secret, body, request.headers.get('x-cal-signature-256') ?? '')))
		return new Response('Invalid signature', { status: 400 });
	let event: unknown;
	try {
		event = JSON.parse(body);
	} catch {
		return new Response('Invalid event', { status: 400 });
	}
	if (!object(event) || typeof event.triggerEvent !== 'string')
		return new Response('Invalid event', { status: 400 });
	if (!['BOOKING_CREATED', 'BOOKING_RESCHEDULED', 'BOOKING_CANCELLED'].includes(event.triggerEvent))
		return new Response(null, { status: 204 });
	const payload = event.payload;
	if (!object(payload) || !validBookingUid(payload.uid))
		return new Response('Invalid booking', { status: 400 });
	const scope = creationScope();
	if (!scope) return new Response('Booking is not configured', { status: 503 });
	if (
		payload.eventTypeId !== scope.eventTypeId ||
		!object(payload.organizer) ||
		payload.organizer.id !== scope.organizerId
	)
		return new Response(null, { status: 204 });
	const start = iso(payload.startTime),
		end = iso(payload.endTime),
		updated = iso(payload.updatedAt) ?? iso(event.createdAt);
	if (!start || !end || end <= start || !updated)
		return new Response('Invalid booking', { status: 400 });
	const metadata = object(payload.metadata) ? payload.metadata : {};
	if (
		(metadata.dinuBookingId !== undefined &&
			(typeof metadata.dinuBookingId !== 'string' || metadata.dinuBookingId.length > 200)) ||
		(metadata.dinuSignature !== undefined &&
			(typeof metadata.dinuSignature !== 'string' ||
				!/^[a-f\d]{64}$/i.test(metadata.dinuSignature)))
	)
		return new Response('Invalid booking reference', { status: 400 });
	if (event.triggerEvent === 'BOOKING_RESCHEDULED' && !validBookingUid(payload.rescheduleUid))
		return new Response('Invalid booking', { status: 400 });
	try {
		await ctx.runMutation(internal.csm.bookings.applyWebhook, {
			event: event.triggerEvent as Infer<typeof calendarEvent>,
			uid: payload.uid,
			start,
			end,
			providerUpdatedAt: Date.parse(updated),
			...(event.triggerEvent === 'BOOKING_RESCHEDULED'
				? { previousUid: payload.rescheduleUid as string }
				: {}),
			...(typeof metadata.dinuBookingId === 'string' ? { bookingId: metadata.dinuBookingId } : {}),
			...(typeof metadata.dinuSignature === 'string' ? { signature: metadata.dinuSignature } : {})
		});
	} catch {
		return new Response('Booking could not be updated', { status: 503 });
	}
	return new Response(null, { status: 204 });
});

// INVARIANT: Clock-free active queries rely on a UID/end-fenced terminal transition.
export const completeBooking = internalMutation({
	args: { ...bookingArgs, calUid: v.string(), end: v.string() },
	returns: v.null(),
	handler: async (ctx, { bookingId, calUid, end }) => {
		const row = await ctx.db.get('csmBookings', bookingId);
		if (
			row?.status === 'scheduled' &&
			row.calUid === calUid &&
			row.end === end &&
			Date.parse(end) <= Date.now()
		)
			await ctx.db.patch('csmBookings', bookingId, {
				status: 'completed',
				updatedAt: Math.max(Date.now(), row.updatedAt + 1)
			});
		return null;
	}
});
