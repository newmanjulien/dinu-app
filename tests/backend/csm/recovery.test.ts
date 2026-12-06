// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import rateLimiter from '@convex-dev/rate-limiter/test';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { api, internal } from '../../../src/convex/_generated/api';
import schema from '../../../src/convex/schema';
import { bookingMetadata } from '../../../src/convex/csm/lib/cal';
import { identity, initializeViewer } from '../../support/contract-data';
const modules = import.meta.glob('../../../src/convex/**/*.*s');
const now = Date.parse('2026-11-06T12:00:00Z');
const start = '2026-11-07T12:00:00.000Z',
	end = '2026-11-07T12:30:00.000Z';
const scope = { eventTypeId: 101, organizerId: 202 },
	uid = 'synthetic-recovery-booking';
const event = {
	id: 101,
	users: [{ id: 202 }],
	lengthInMinutes: 30,
	price: 0,
	bookingFields: [],
	locations: [{ type: 'integration', integration: 'google-meet' }]
};
const response = (data: unknown) => new Response(JSON.stringify({ status: 'success', data }));
const listing = (data: unknown[]) =>
	new Response(JSON.stringify({ status: 'success', data, pagination: { hasMore: false } }));
function booking(metadata: Record<string, string>, status: 'accepted' | 'cancelled') {
	return {
		uid,
		eventTypeId: 101,
		hosts: [{ id: 202 }],
		attendees: [{ email: identity.email }],
		start,
		end,
		updatedAt: new Date(now).toISOString(),
		status,
		metadata
	};
}
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((yes) => {
		resolve = yes;
	});
	return { promise, resolve };
}
async function fixture() {
	const root = convexTest(schema, modules);
	rateLimiter.register(root);
	const t = root.withIdentity(identity),
		owner = await t.run(initializeViewer);
	const args = {
		membershipId: owner.membershipId,
		mode: 'setup' as const,
		start,
		timeZone: 'UTC',
		operationId: 'synthetic-recovery-operation'
	};
	return { t, owner, args };
}
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
	vi.stubEnv('CAL_API_KEY', 'synthetic');
	vi.stubEnv('CAL_WEBHOOK_SECRET', 'synthetic');
	vi.stubEnv('CAL_EVENT_TYPE_ID', '101');
	vi.stubEnv('CAL_ORGANIZER_ID', '202');
	vi.stubEnv('CAL_METADATA_SIGNING_SECRET', 'synthetic-metadata-key');
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

it('recovers an ambiguous create by GET only and never releases the block on an empty read or repeats the POST', async () => {
	const { t, args } = await fixture();
	const ack = await t.mutation(api.csm.bookings.book, args);
	let recovered: unknown[] = [];
	const fetcher = vi.fn(async (input: string, init: RequestInit) => {
		if (input.includes('event-types')) return response(event);
		if (init.method === 'POST') throw new TypeError('Response lost after dispatch');
		return listing(recovered);
	});
	vi.stubGlobal('fetch', fetcher);
	await t.action(internal.csm.bookings.send, { bookingId: ack.bookingId });
	const read = () => t.run((ctx) => ctx.db.get('csmBookings', ack.bookingId));
	expect(await read()).toMatchObject({ status: 'submitting', error: 'uncertain' });
	expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'POST', 'GET']);
	expect(
		await t.mutation(api.csm.bookings.book, { ...args, operationId: 'synthetic-second-operation' })
	).toEqual(ack);
	await t.action(internal.csm.bookings.send, { bookingId: ack.bookingId });
	vi.setSystemTime(now + 5 * 60_000);
	await t.action(api.csm.bookings.reconcileBooking, {
		membershipId: args.membershipId,
		bookingId: ack.bookingId
	});
	expect(await read()).toMatchObject({ status: 'submitting', error: 'uncertain' });
	recovered = [booking(bookingMetadata((await read())!, scope), 'accepted')];
	vi.setSystemTime(now + 10 * 60_000);
	await t.action(api.csm.bookings.reconcileBooking, {
		membershipId: args.membershipId,
		bookingId: ack.bookingId
	});
	expect(await read()).toMatchObject({ status: 'scheduled', calUid: uid });
	expect(fetcher.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
	expect(fetcher.mock.calls.slice(3).map(([, init]) => init.method)).toEqual(['GET', 'GET']);
	expect(await t.run((ctx) => ctx.db.query('csmBookings').take(2))).toHaveLength(1);
});
it('deduplicates booking facts and fences a stale recovery before publishing a newer cancellation', async () => {
	const { t, args } = await fixture();
	const { bookingId } = await t.mutation(api.csm.bookings.book, args);
	await t.run((ctx) =>
		ctx.db.patch('csmBookings', bookingId, { error: 'uncertain', sendClaimedAt: now - 60_000 })
	);
	const read = () => t.run((ctx) => ctx.db.get('csmBookings', bookingId));
	const metadata = bookingMetadata((await read())!, scope);
	const reached = deferred<void>(),
		staleResponse = deferred<Response>();
	const fetcher = vi.fn(() => {
		reached.resolve();
		return staleResponse.promise;
	});
	vi.stubGlobal('fetch', fetcher);
	const recovering = t.action(api.csm.bookings.reconcileBooking, {
		membershipId: args.membershipId,
		bookingId
	});
	await reached.promise;
	const hint = {
		uid,
		start,
		end,
		event: 'BOOKING_CANCELLED' as const,
		bookingId,
		signature: metadata.dinuSignature,
		providerUpdatedAt: now
	};
	await t.mutation(internal.csm.bookings.applyWebhook, hint);
	const beforeDuplicate = await read();
	await t.mutation(internal.csm.bookings.applyWebhook, hint);
	expect(await read()).toEqual(beforeDuplicate);
	staleResponse.resolve(listing([booking(metadata, 'accepted')]));
	await recovering;
	expect(await read()).toMatchObject({ status: 'cancelled', calUid: uid });
	await t.mutation(internal.csm.bookings.applyWebhook, { ...hint, event: 'BOOKING_CREATED' });
	expect(await read()).toEqual(beforeDuplicate);
	expect(fetcher).toHaveBeenCalledTimes(1);
});
it('preserves an ambiguous company setup block and immutable provider association through account cleanup', async () => {
	const { t, owner, args } = await fixture();
	const fetcher = vi.fn(() => {
		throw new Error('Deletion must not contact Cal');
	});
	vi.stubGlobal('fetch', fetcher);
	const { bookingId, jobId, departingId } = await t.run(async (ctx) => {
		const departingId = await ctx.db.insert('profiles', {
			identity: 'synthetic-departing',
			issuer: identity.issuer,
			clerkId: 'departing',
			email: 'departing@example.com',
			name: 'Departing'
		});
		await ctx.db.insert('memberships', {
			companyId: owner.companyId,
			profileId: departingId,
			role: 'admin'
		});
		const bookingId = await ctx.db.insert('csmBookings', {
			companyId: owner.companyId,
			profileId: departingId,
			mode: 'setup',
			operationId: 'synthetic-ambiguous-operation',
			start,
			timeZone: 'UTC',
			status: 'submitting',
			error: 'uncertain',
			sendClaimedAt: now,
			updatedAt: now
		});
		const tombstoneId = await ctx.db.insert('deletionTombstones', {
			kind: 'user',
			key: JSON.stringify([identity.issuer, 'departing']),
			deletedAt: now
		});
		const jobId = await ctx.db.insert('cleanupJobs', {
			kind: 'account',
			tombstoneId,
			profileId: departingId,
			generation: 0,
			successorCursor: null
		});
		return { bookingId, jobId, departingId };
	});
	const read = () => t.run((ctx) => ctx.db.get('csmBookings', bookingId));
	const before = bookingMetadata((await read())!, scope);
	expect((await t.query(api.templates.setup.status, {})).progress).toEqual({ state: 'uncertain' });
	await expect(t.mutation(api.csm.bookings.book, args)).rejects.toThrow('already being booked');
	await t.mutation(internal.platform.cleanup.clean, { jobId, generation: 0 });
	expect(await read()).toMatchObject({
		status: 'submitting',
		error: 'uncertain',
		profileId: owner.profileId
	});
	expect(bookingMetadata((await read())!, scope)).toEqual(before);
	expect(await t.run((ctx) => ctx.db.get('profiles', departingId))).toBeNull();
	expect((await t.query(api.templates.setup.status, {})).progress).toEqual({ state: 'uncertain' });
	expect(await t.mutation(api.csm.bookings.book, args)).toEqual({
		bookingId,
		operationId: 'synthetic-ambiguous-operation'
	});
	expect(fetcher).not.toHaveBeenCalled();
});

it.each(['cancel-first', 'reschedule-first'] as const)(
	'keeps the successor scheduled through signed %s delivery, duplicates and old completion work',
	async (order) => {
		const { t, args } = await fixture();
		const { bookingId } = await t.mutation(api.csm.bookings.book, args);
		const read = () => t.run((ctx) => ctx.db.get('csmBookings', bookingId));
		const metadata = bookingMetadata((await read())!, scope);
		const nextUid = 'synthetic-successor';
		const nextStart = '2026-11-07T13:00:00.000Z',
			nextEnd = '2026-11-07T13:30:00.000Z';
		async function deliver(triggerEvent: string, payload: object) {
			const body = JSON.stringify({
				triggerEvent,
				payload: {
					eventTypeId: 101,
					organizer: { id: 202 },
					metadata,
					...payload
				}
			});
			const encoder = new TextEncoder();
			const signature = bytesToHex(hmac(sha256, encoder.encode('synthetic'), encoder.encode(body)));
			expect(
				(
					await t.fetch('/cal/webhook', {
						method: 'POST',
						headers: { 'x-cal-signature-256': signature },
						body
					})
				).status
			).toBe(204);
		}
		await deliver('BOOKING_CREATED', {
			uid,
			startTime: start,
			endTime: end,
			updatedAt: new Date(now).toISOString()
		});
		const cancel = () =>
			deliver('BOOKING_CANCELLED', {
				uid,
				startTime: start,
				endTime: end,
				updatedAt: new Date(now + 2_000).toISOString()
			});
		// The successor's provider timestamp can precede the predecessor cancellation.
		const reschedule = () =>
			deliver('BOOKING_RESCHEDULED', {
				uid: nextUid,
				rescheduleUid: uid,
				startTime: nextStart,
				endTime: nextEnd,
				updatedAt: new Date(now + 1_000).toISOString()
			});
		for (const step of order === 'cancel-first' ? [cancel, reschedule] : [reschedule, cancel])
			await step();
		const confirmed = await read();
		expect(confirmed).toMatchObject({
			status: 'scheduled',
			calUid: nextUid,
			start: nextStart,
			end: nextEnd
		});
		await reschedule();
		await cancel();
		expect(await read()).toEqual(confirmed);
		vi.setSystemTime(Date.parse(end));
		await t.mutation(internal.csm.bookings.completeBooking, { bookingId, calUid: uid, end });
		expect(await read()).toEqual(confirmed);
		vi.setSystemTime(Date.parse(nextEnd));
		await t.mutation(internal.csm.bookings.completeBooking, {
			bookingId,
			calUid: nextUid,
			end: nextEnd
		});
		expect(await read()).toMatchObject({ status: 'completed', calUid: nextUid });
		expect((await t.query(api.templates.setup.status, {})).progress).toEqual({
			state: 'completed'
		});
	}
);

it.each([false, true])(
	'retains delayed reschedule facts alongside a retry (already dispatched: %s)',
	async (dispatched) => {
		const { t, args } = await fixture();
		const original = await t.mutation(api.csm.bookings.book, args);
		const hint = { bookingId: original.bookingId, uid, start, end, providerUpdatedAt: now };
		const row = await t.run((ctx) => ctx.db.get('csmBookings', original.bookingId));
		const signature = bookingMetadata(row!, scope).dinuSignature;
		await t.mutation(internal.csm.bookings.applyWebhook, {
			...hint,
			signature,
			event: 'BOOKING_CREATED'
		});
		await t.mutation(internal.csm.bookings.applyWebhook, {
			...hint,
			event: 'BOOKING_CANCELLED',
			providerUpdatedAt: now + 2_000
		});
		vi.setSystemTime(now + 3_000);
		const retry = await t.mutation(api.csm.bookings.book, {
			...args,
			operationId: 'synthetic-retry-operation'
		});
		const reached = deferred<void>(),
			createResponse = deferred<Response>();
		let metadata: Record<string, string> = {};
		const fetcher = vi.fn(async (input: string, init: RequestInit) => {
			if (input.includes('event-types')) return response(event);
			metadata = JSON.parse(init.body as string).metadata;
			reached.resolve();
			return createResponse.promise;
		});
		vi.stubGlobal('fetch', fetcher);
		const sending = dispatched
			? t.action(internal.csm.bookings.send, { bookingId: retry.bookingId })
			: null;
		if (sending) await reached.promise;
		await t.mutation(internal.csm.bookings.applyWebhook, {
			...hint,
			signature,
			event: 'BOOKING_RESCHEDULED',
			uid: 'synthetic-delayed-successor',
			previousUid: uid,
			providerUpdatedAt: now + 1_000
		});
		if (sending) {
			// A real outcome from an already dispatched retry must remain visible as another provider fact.
			createResponse.resolve(
				response({
					...booking(metadata, 'accepted'),
					uid: 'synthetic-confirmed-retry',
					updatedAt: new Date(now + 3_000).toISOString()
				})
			);
			await sending;
			expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'POST']);
		} else {
			await t.action(internal.csm.bookings.send, { bookingId: retry.bookingId });
			expect(fetcher).not.toHaveBeenCalled();
		}
		expect(await t.run((ctx) => ctx.db.get('csmBookings', original.bookingId))).toMatchObject({
			status: 'scheduled',
			calUid: 'synthetic-delayed-successor'
		});
		expect(await t.run((ctx) => ctx.db.get('csmBookings', retry.bookingId))).toMatchObject({
			status: dispatched ? 'scheduled' : 'failed'
		});
		expect((await t.query(api.templates.setup.status, {})).progress).toEqual({
			state: 'completed'
		});
		await expect(t.query(api.csm.bookings.current, { mode: 'setup' })).resolves.toMatchObject({
			status: 'scheduled'
		});
		await expect(
			t.mutation(api.csm.bookings.book, { ...args, operationId: 'synthetic-third-operation' })
		).resolves.toMatchObject({ bookingId: dispatched ? retry.bookingId : original.bookingId });
	}
);

it('recovers a missed reschedule from a cancelled predecessor using only two linked GETs', async () => {
	const { t, args } = await fixture();
	const { bookingId } = await t.mutation(api.csm.bookings.book, args);
	const read = () => t.run((ctx) => ctx.db.get('csmBookings', bookingId));
	const metadata = bookingMetadata((await read())!, scope);
	await t.mutation(internal.csm.bookings.applyWebhook, {
		bookingId,
		signature: metadata.dinuSignature,
		event: 'BOOKING_CANCELLED',
		uid,
		start,
		end,
		providerUpdatedAt: now + 2_000
	});
	const nextUid = 'synthetic-missed-successor';
	const fetcher = vi.fn(async (input: string, _init: RequestInit) =>
		response(
			input.endsWith(`/${uid}`)
				? {
						...booking(metadata, 'cancelled'),
						rescheduledToUid: nextUid,
						updatedAt: new Date(now + 2_000).toISOString()
					}
				: {
						...booking(metadata, 'accepted'),
						uid: nextUid,
						rescheduledFromUid: uid,
						updatedAt: new Date(now + 1_000).toISOString()
					}
		)
	);
	vi.stubGlobal('fetch', fetcher);
	vi.setSystemTime(now + 5 * 60_000);
	await t.action(api.csm.bookings.reconcileBooking, { membershipId: args.membershipId, bookingId });
	expect(await read()).toMatchObject({ status: 'scheduled', calUid: nextUid });
	expect(fetcher.mock.calls.map(([input]) => new URL(input).pathname)).toEqual([
		`/v2/bookings/${uid}`,
		`/v2/bookings/${nextUid}`
	]);
	expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'GET']);
});
