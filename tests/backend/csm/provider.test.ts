// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import rateLimiter from '@convex-dev/rate-limiter/test';
import { api, internal } from '../../../src/convex/_generated/api';
import schema from '../../../src/convex/schema';
import { bookingMetadata } from '../../../src/convex/csm/lib/cal';
import { identity, initializeViewer } from '../../support/contract-data';
const modules = import.meta.glob('../../../src/convex/**/*.*s');
const now = Date.parse('2026-11-06T12:00:00Z');
const start = '2026-11-07T12:00:00.000Z';
const end = '2026-11-07T12:30:00.000Z';
const event = {
	id: 101,
	users: [{ id: 202 }],
	lengthInMinutes: 30,
	price: 0,
	bookingFields: [],
	locations: [{ type: 'integration', integration: 'google-meet' }]
};
const times = { '2026-11-07': [{ start, end }] };
const response = (data: unknown) => new Response(JSON.stringify({ status: 'success', data }));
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
		operationId: 'synthetic-provider-operation'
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

it('fetches configuration before UTC slots, then publishes the server cache reactively', async () => {
	const { t } = await fixture();
	const config = deferred<Response>(),
		slotRead = deferred<Response>(),
		reached = deferred<void>();
	const urls: URL[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn((input: string) => {
			const url = new URL(input);
			urls.push(url);
			if (urls.length === 1) reached.resolve();
			return url.pathname.includes('event-types') ? config.promise : slotRead.promise;
		})
	);
	const read = t.action(api.csm.bookings.refreshAvailability, {});
	await reached.promise;
	expect(urls).toHaveLength(1);
	config.resolve(response(event));
	await vi.waitFor(() => expect(urls).toHaveLength(2));
	expect(urls[1].searchParams.get('duration')).toBe('30');
	expect(urls[1].searchParams.get('timeZone')).toBe('UTC');
	slotRead.resolve(response(times));
	expect(await read).toBeNull();
	expect((await t.query(api.csm.bookings.cachedAvailability, {})).slots).toEqual([{ start, end }]);
});
it('returns unusable configuration promptly without requesting slots', async () => {
	const { t } = await fixture();
	const fetcher = vi.fn(async () => response({ ...event, price: 10 }));
	vi.stubGlobal('fetch', fetcher);
	await t.action(api.csm.bookings.refreshAvailability, {});
	expect((await t.query(api.csm.bookings.cachedAvailability, {})).status).toBe('unavailable');
	expect(fetcher).toHaveBeenCalledTimes(1);
});
it('rejects ranges with a different duration than the validated event', async () => {
	const { t } = await fixture();
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string) =>
			response(
				input.includes('event-types')
					? event
					: { '2026-11-07': [{ start, end: '2026-11-07T13:00:00.000Z' }] }
			)
		)
	);
	await expect(t.action(api.csm.bookings.refreshAvailability, {})).rejects.toThrow('duration');
	expect((await t.query(api.csm.bookings.cachedAvailability, {})).slots).toEqual([]);
});
it('gates setup to pre-release and support to post-release; rep bookings and foreign receipt reads stay restricted', async () => {
	const { t, owner, args } = await fixture();
	const fetcher = vi.fn();
	vi.stubGlobal('fetch', fetcher);
	await expect(t.mutation(api.csm.bookings.book, { ...args, mode: 'support' })).rejects.toThrow(
		'template'
	);
	const ack = await t.mutation(api.csm.bookings.book, args);
	await expect(
		t
			.withIdentity({ ...identity, tokenIdentifier: 'foreign' })
			.query(api.csm.bookings.current, { mode: 'setup', bookingId: ack.bookingId })
	).rejects.toThrow();
	await t.run(async (ctx) => {
		await ctx.db.patch('csmBookings', ack.bookingId, { status: 'failed' });
		const templateSourceId = await ctx.db.insert('templateSources', {
			companyId: owner.companyId,
			source: 'seed',
			state: 'active',
			bootstrapKey: 'synthetic',
			activatedAt: now,
			fingerprint: 'synthetic',
			issues: [],
			blockCount: 1,
			chunkCount: 1,
			blocksJsonBytes: 64,
			chunkReadBytes: 64
		});
		await ctx.db.patch('companies', owner.companyId, { templateSourceId });
	});
	await expect(
		t.mutation(api.csm.bookings.book, { ...args, operationId: 'synthetic-post-release-setup' })
	).rejects.toThrow('already set up');
	await expect(
		t.mutation(api.csm.bookings.book, {
			...args,
			mode: 'support',
			operationId: 'synthetic-support-operation'
		})
	).resolves.toMatchObject({ operationId: 'synthetic-support-operation' });
	await t.run((ctx) => ctx.db.patch('memberships', owner.membershipId, { role: 'rep' }));
	await expect(
		t.mutation(api.csm.bookings.book, {
			...args,
			mode: 'support',
			operationId: 'synthetic-rep-operation'
		})
	).rejects.toThrow('permission');
	expect(fetcher).not.toHaveBeenCalled();
});
it('preserves replay/adoption ahead of new eligibility and sends one cached-config POST without slots preflight', async () => {
	const { t, owner, args } = await fixture();
	const warm = vi.fn(async (input: string) =>
		response(input.includes('event-types') ? event : times)
	);
	vi.stubGlobal('fetch', warm);
	await t.action(api.csm.bookings.refreshAvailability, {});
	const ack = await t.mutation(api.csm.bookings.book, args);
	for (const operationId of [args.operationId, 'different-synthetic-operation'])
		expect(await t.mutation(api.csm.bookings.book, { ...args, operationId })).toEqual(ack);
	const fetcher = vi.fn(async (_input: string, init: RequestInit) =>
		response({
			uid: 'synthetic-booking',
			eventTypeId: 101,
			hosts: [{ id: 202 }],
			attendees: [{ email: identity.email }],
			start,
			end,
			updatedAt: new Date(now).toISOString(),
			status: 'accepted',
			metadata: JSON.parse(init.body as string).metadata
		})
	);
	vi.stubGlobal('fetch', fetcher);
	await t.action(internal.csm.bookings.send, { bookingId: ack.bookingId });
	await t.action(internal.csm.bookings.send, { bookingId: ack.bookingId });
	expect(fetcher).toHaveBeenCalledTimes(1);
	expect(fetcher.mock.calls[0][1].method).toBe('POST');
	expect(new URL(fetcher.mock.calls[0][0]).pathname).toBe('/v2/bookings');
	expect(JSON.parse(fetcher.mock.calls[0][1].body as string).lengthInMinutes).toBe(30);
	expect(await t.run((ctx) => ctx.db.get('csmBookings', ack.bookingId))).toMatchObject({
		status: 'scheduled'
	});
	await t.run((ctx) => ctx.db.patch('companies', owner.companyId, { templateSourceId: undefined }));
	expect(await t.mutation(api.csm.bookings.book, args)).toEqual(ack);
});
it('missing local credentials and deleted companies perform no provider work', async () => {
	const { t, owner, args } = await fixture();
	const fetcher = vi.fn();
	vi.stubGlobal('fetch', fetcher);
	vi.stubEnv('CAL_WEBHOOK_SECRET', '');
	await t.action(api.csm.bookings.refreshAvailability, {});
	expect((await t.query(api.csm.bookings.cachedAvailability, {})).status).toBe('unavailable');
	await expect(t.mutation(api.csm.bookings.book, args)).rejects.toThrow('unavailable');
	vi.stubEnv('CAL_WEBHOOK_SECRET', 'synthetic');
	await t.run((ctx) =>
		ctx.db.patch('companies', owner.companyId, {
			deletion: {
				status: 'deleting',
				inFlight: false,
				executionId: 'hold',
				requestedAt: Date.now(),
				issuer: identity.issuer,
				clerkId: identity.subject
			}
		})
	);
	await expect(t.mutation(api.csm.bookings.book, args)).rejects.toThrow();
	expect(fetcher).not.toHaveBeenCalled();
});
it('a sender rechecks revoked membership after configuration and never dispatches a create POST', async () => {
	const { t, owner, args } = await fixture();
	const ack = await t.mutation(api.csm.bookings.book, args);
	const reached = deferred<void>(),
		config = deferred<Response>();
	const fetcher = vi.fn(() => {
		reached.resolve();
		return config.promise;
	});
	vi.stubGlobal('fetch', fetcher);
	const send = t.action(internal.csm.bookings.send, { bookingId: ack.bookingId });
	await reached.promise;
	await t.run((ctx) => ctx.db.patch('memberships', owner.membershipId, { role: 'rep' }));
	config.resolve(response(event));
	await send;
	expect(fetcher).toHaveBeenCalledTimes(1);
	expect(await t.run((ctx) => ctx.db.get('csmBookings', ack.bookingId))).toMatchObject({
		status: 'failed'
	});
});
it('uses native Google Meet in the single create and never dispatches conferencing PATCH work', async () => {
	const { t, args } = await fixture();
	const ack = await t.mutation(api.csm.bookings.book, args);
	const fetcher = vi.fn(async (input: string, init: RequestInit) =>
		response(
			input.includes('event-types')
				? event
				: {
						uid: 'synthetic-native-meet',
						eventTypeId: 101,
						hosts: [{ id: 202 }],
						attendees: [{ email: identity.email }],
						start,
						end,
						updatedAt: new Date(now).toISOString(),
						status: 'accepted',
						metadata: JSON.parse(init.body as string).metadata
					}
		)
	);
	vi.stubGlobal('fetch', fetcher);
	await t.action(internal.csm.bookings.send, { bookingId: ack.bookingId });
	expect(await t.run((ctx) => ctx.db.get('csmBookings', ack.bookingId))).toMatchObject({
		status: 'scheduled'
	});
	const writes = fetcher.mock.calls.filter(([, init]) => init.method !== 'GET');
	expect(writes).toHaveLength(1);
	expect(writes[0][1].method).toBe('POST');
	expect(JSON.parse(writes[0][1].body as string).location).toEqual({
		type: 'integration',
		integration: 'google-meet'
	});
});
it('rejects split conferencing configuration without a POST or PATCH fallback', async () => {
	const { t, args } = await fixture();
	const ack = await t.mutation(api.csm.bookings.book, args);
	const fetcher = vi.fn(async () =>
		response({ ...event, locations: [...event.locations, { type: 'attendeeDefined' }] })
	);
	vi.stubGlobal('fetch', fetcher);
	await t.action(internal.csm.bookings.send, { bookingId: ack.bookingId });
	await t.action(internal.csm.bookings.send, { bookingId: ack.bookingId });
	expect(await t.run((ctx) => ctx.db.get('csmBookings', ack.bookingId))).toMatchObject({
		status: 'failed'
	});
	expect(fetcher).toHaveBeenCalledTimes(1);
});

it('keeps two company admins support bookings independent and their receipts private', async () => {
	const { t, owner, args } = await fixture();
	const secondIdentity = {
		...identity,
		subject: 'user_admin_b',
		tokenIdentifier: `${identity.issuer}|user_admin_b`,
		email: 'admin-b@example.com'
	};
	const secondMembershipId = await t.run(async (ctx) => {
		const profileId = await ctx.db.insert('profiles', {
			identity: secondIdentity.tokenIdentifier,
			issuer: secondIdentity.issuer,
			clerkId: secondIdentity.subject,
			email: secondIdentity.email,
			name: 'Admin B'
		});
		const membershipId = await ctx.db.insert('memberships', {
			companyId: owner.companyId,
			profileId,
			role: 'admin'
		});
		const templateSourceId = await ctx.db.insert('templateSources', {
			companyId: owner.companyId,
			source: 'seed',
			state: 'active',
			bootstrapKey: 'synthetic',
			activatedAt: now,
			fingerprint: 'synthetic',
			issues: [],
			blockCount: 1,
			chunkCount: 1,
			blocksJsonBytes: 64,
			chunkReadBytes: 64
		});
		await ctx.db.patch('companies', owner.companyId, { templateSourceId });
		return membershipId;
	});
	const second = t.withIdentity(secondIdentity);
	const firstArgs = { ...args, mode: 'support' as const };
	const firstAck = await t.mutation(api.csm.bookings.book, firstArgs);
	const firstRow = await t.run((ctx) => ctx.db.get('csmBookings', firstAck.bookingId));
	await t.mutation(internal.csm.bookings.applyWebhook, {
		event: 'BOOKING_CREATED',
		uid: 'synthetic-admin-a-support',
		bookingId: firstAck.bookingId,
		signature: bookingMetadata(firstRow!, { eventTypeId: 101, organizerId: 202 }).dinuSignature,
		start,
		end,
		providerUpdatedAt: now
	});
	const secondArgs = {
		...firstArgs,
		membershipId: secondMembershipId,
		operationId: 'synthetic-admin-b-operation'
	};
	const secondAck = await second.mutation(api.csm.bookings.book, secondArgs);
	expect(secondAck.bookingId).not.toBe(firstAck.bookingId);
	expect(await t.query(api.csm.bookings.current, { mode: 'support' })).toMatchObject({
		id: firstAck.bookingId,
		status: 'scheduled'
	});
	expect(await second.query(api.csm.bookings.current, { mode: 'support' })).toMatchObject({
		id: secondAck.bookingId,
		status: 'submitting'
	});
	await expect(
		second.query(api.csm.bookings.current, { mode: 'support', bookingId: firstAck.bookingId })
	).rejects.toThrow();
	await expect(
		t.query(api.csm.bookings.current, { mode: 'support', bookingId: secondAck.bookingId })
	).rejects.toThrow();
	await expect(
		second.mutation(api.csm.bookings.book, { ...secondArgs, operationId: firstArgs.operationId })
	).rejects.toThrow('Invalid booking operation');
	expect(
		await t.mutation(api.csm.bookings.book, {
			...firstArgs,
			operationId: 'synthetic-admin-a-revisit'
		})
	).toEqual(firstAck);
	expect(
		await second.mutation(api.csm.bookings.book, {
			...secondArgs,
			operationId: 'synthetic-admin-b-revisit'
		})
	).toEqual(secondAck);
	expect(
		await second.mutation(internal.csm.bookings.claimSend, { bookingId: secondAck.bookingId })
	).not.toBeNull();
});

it('coalesces queued refreshes and joins, rejects a pre-booking snapshot, then publishes one follow-up', async () => {
	const { t, args } = await fixture();
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string) => response(input.includes('event-types') ? event : times))
	);
	await t.action(api.csm.bookings.refreshAvailability, {});
	const { bookingId } = await t.mutation(api.csm.bookings.book, args);
	const row = await t.run((ctx) => ctx.db.get('csmBookings', bookingId));
	const hint = {
		event: 'BOOKING_CREATED' as const,
		uid: 'synthetic-cache-booking',
		bookingId,
		signature: bookingMetadata(row!, { eventTypeId: 101, organizerId: 202 }).dinuSignature,
		start,
		end,
		providerUpdatedAt: now
	};
	const queuedRefreshes = () =>
		t.run(async (ctx) =>
			(await ctx.db.system.query('_scheduled_functions').take(20)).filter(
				(job) => job.name === 'csm/bookings:refreshAvailabilityInBackground'
			)
		);
	await t.mutation(internal.csm.bookings.applyWebhook, hint);
	await t.mutation(internal.csm.bookings.applyWebhook, hint);
	expect(await queuedRefreshes()).toHaveLength(1);
	expect((await t.query(api.csm.bookings.cachedAvailability, {})).slots).toEqual([]);
	const reached = deferred<void>(),
		pendingSlots = deferred<Response>();
	const fetcher = vi.fn(() => {
		reached.resolve();
		return pendingSlots.promise;
	});
	vi.stubGlobal('fetch', fetcher);
	const refresh = t.action(api.csm.bookings.refreshAvailability, {});
	await reached.promise;
	await Promise.all([
		t.action(api.csm.bookings.refreshAvailability, {}),
		t.action(internal.csm.bookings.refreshAvailabilityInBackground, {})
	]);
	expect(fetcher).toHaveBeenCalledTimes(1);
	// A new booking notification invalidates the in-flight result and requests one follow-up.
	await t.mutation(internal.csm.bookings.applyWebhook, hint);
	pendingSlots.resolve(response(times));
	await refresh;
	expect((await t.query(api.csm.bookings.cachedAvailability, {})).slots).toEqual([]);
	expect(await queuedRefreshes()).toHaveLength(2);
	await t.mutation(internal.csm.bookings.applyWebhook, hint);
	expect(await queuedRefreshes()).toHaveLength(2);
	const followup = vi.fn(async () => response({}));
	vi.stubGlobal('fetch', followup);
	await t.action(internal.csm.bookings.refreshAvailabilityInBackground, {});
	expect(followup).toHaveBeenCalledTimes(1);
	expect(await t.query(api.csm.bookings.cachedAvailability, {})).toMatchObject({
		status: 'ready',
		slots: [],
		slotsFetchedAt: now,
		refreshing: false
	});
	await t.action(api.csm.bookings.refreshAvailability, {});
	expect(followup).toHaveBeenCalledTimes(1);
});

it('keeps a newer refresh publication when an expired owner finally returns', async () => {
	const { t } = await fixture();
	const reached = deferred<void>(),
		oldSlots = deferred<Response>();
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string) => {
			if (input.includes('event-types')) return response(event);
			reached.resolve();
			return oldSlots.promise;
		})
	);
	const older = t.action(api.csm.bookings.refreshAvailability, {});
	await reached.promise;
	// Moving the clock does not execute fake timers or finish the older response.
	vi.setSystemTime(now + 60_000);
	const newerFetch = vi.fn(async (input: string) =>
		response(input.includes('event-types') ? event : {})
	);
	vi.stubGlobal('fetch', newerFetch);
	await t.action(api.csm.bookings.refreshAvailability, {});
	const published = await t.query(api.csm.bookings.cachedAvailability, {});
	expect(published).toMatchObject({
		status: 'ready',
		slots: [],
		slotsFetchedAt: now + 60_000,
		refreshing: false
	});
	oldSlots.resolve(response(times));
	await older;
	expect(await t.query(api.csm.bookings.cachedAvailability, {})).toEqual(published);
	expect(newerFetch).toHaveBeenCalledTimes(2);
});
