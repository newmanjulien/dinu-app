import { afterEach, expect, it, vi } from 'vitest';
import {
	AVAILABILITY_RETENTION_MS,
	AVAILABILITY_STALE_MS,
	AVAILABILITY_TIMEOUT_MS,
	CsmAvailability,
	type Availability,
	type AvailabilityClient
} from '../../src/lib/csm/availability';
import { withinBookingWindow } from '../../src/lib/csm/booking-window';
import { untilLabelDelay } from '../../src/lib/csm/time';

const ready = (
	slotsFetchedAt = Date.now(),
	overrides: Partial<Availability> = {}
): Availability => ({
	status: 'ready',
	slots: [],
	duration: 30,
	minimumBookingNotice: 0,
	slotsFetchedAt,
	refreshing: false,
	...overrides
});

function createFakeClient() {
	let active: {
		onUpdate: (value: Availability) => void;
		onError?: (error: Error) => void;
		released: boolean;
	}[] = [];
	const refresh = vi.fn<() => Promise<null>>(async () => null);
	const onUpdate = vi.fn(
		(
			_query: unknown,
			_args: unknown,
			callback: (value: Availability) => void,
			onError?: (error: Error) => void
		) => {
			const entry = { onUpdate: callback, onError, released: false };
			active.push(entry);
			return () => {
				entry.released = true;
			};
		}
	);
	const client: AvailabilityClient = {
		onUpdate: onUpdate as unknown as AvailabilityClient['onUpdate'],
		action: refresh as unknown as AvailabilityClient['action']
	};
	return {
		client,
		onUpdate,
		refresh,
		live: () => active.filter((entry) => !entry.released),
		push: (value: Availability) => {
			for (const entry of [...active]) if (!entry.released) entry.onUpdate(value);
		},
		fail: (error = new Error('subscription failed')) => {
			for (const entry of [...active]) if (!entry.released) entry.onError?.(error);
		}
	};
}

afterEach(() => vi.useRealTimers());

it('coalesces leases into one subscription, unsubscribes when idle, and retains ready snapshots for two minutes', () => {
	vi.useFakeTimers();
	const fake = createFakeClient();
	const store = new CsmAvailability();
	const releaseA = store.attach(fake.client);
	const releaseB = store.attach(fake.client);
	expect(fake.onUpdate).toHaveBeenCalledTimes(1);
	expect(fake.live()).toHaveLength(1);
	const snapshot = ready();
	fake.push(snapshot);
	expect(store.snapshot).toEqual(snapshot);
	expect(store.loading).toBe(false);
	releaseA();
	expect(fake.live()).toHaveLength(1);
	releaseB();
	expect(fake.live()).toHaveLength(0);
	vi.advanceTimersByTime(AVAILABILITY_RETENTION_MS - 1);
	expect(store.snapshot).toEqual(snapshot);
	vi.advanceTimersByTime(1);
	expect(store.snapshot).toBeUndefined();
});

it('refreshes stale or cold snapshots via refreshAvailability and updates reactively in place', async () => {
	vi.useFakeTimers();
	const fake = createFakeClient();
	const store = new CsmAvailability();
	const release = store.attach(fake.client);
	fake.push({
		status: 'cold',
		duration: 0,
		minimumBookingNotice: 0,
		slots: [],
		slotsFetchedAt: 0,
		refreshing: false
	});
	expect(store.loading).toBe(true);
	expect(store.snapshot).toBeUndefined();
	await vi.waitFor(() => expect(fake.refresh).toHaveBeenCalledTimes(1));
	await Promise.resolve();
	await Promise.resolve();
	const stale = ready(Date.now() - AVAILABILITY_STALE_MS - 1_000, { duration: 15 });
	fake.push(stale);
	expect(store.snapshot).toEqual(stale);
	await vi.waitFor(() => expect(fake.refresh).toHaveBeenCalledTimes(2));
	const fresh = ready(Date.now(), { duration: 15 });
	fake.push(fresh);
	expect(store.snapshot).toEqual(fresh);
	await Promise.resolve();
	await Promise.resolve();
	expect(fake.refresh).toHaveBeenCalledTimes(2);
	release();
});

it('evicts errors and unavailable snapshots on detach so explicit intent can retry', async () => {
	vi.useFakeTimers();
	const fake = createFakeClient();
	const store = new CsmAvailability();
	const release1 = store.attach(fake.client);
	fake.fail(new Error('failure'));
	expect(store.error).toBe(true);
	expect(fake.live()).toHaveLength(0);
	store.retry(fake.client);
	expect(store.error).toBe(false);
	expect(fake.onUpdate).toHaveBeenCalledTimes(2);
	fake.push(ready(Date.now(), { status: 'unavailable' }));
	expect(store.snapshot?.status).toBe('unavailable');
	release1();
	expect(store.snapshot).toBeUndefined();
	const release2 = store.attach(fake.client);
	expect(fake.onUpdate).toHaveBeenCalledTimes(3);
	fake.push(ready());
	expect(store.snapshot?.status).toBe('ready');
	release2();
});

it('prevents late callbacks from restoring invalidated, scope-replaced, or disposed stores', () => {
	vi.useFakeTimers();
	const fake = createFakeClient();
	const store = new CsmAvailability();
	store.retainScope('scope-1');
	const release = store.attach(fake.client);
	const firstSub = fake.live()[0];
	store.invalidate();
	expect(firstSub.released).toBe(true);
	expect(fake.live()).toHaveLength(0);
	firstSub.onUpdate(ready(Date.now(), { duration: 99 }));
	expect(store.snapshot).toBeUndefined();
	store.refresh(fake.client);
	expect(fake.live()).toHaveLength(1);
	const secondSub = fake.live()[0];
	secondSub.onUpdate(ready(Date.now(), { duration: 45 }));
	expect(store.snapshot?.duration).toBe(45);
	store.retainScope('scope-2');
	expect(store.snapshot).toBeUndefined();
	expect(secondSub.released).toBe(true);
	secondSub.onUpdate(ready(Date.now(), { duration: 60 }));
	expect(store.snapshot).toBeUndefined();
	release();
	store.dispose();
	const afterDispose = store.attach(fake.client);
	expect(fake.live()).toHaveLength(0);
	afterDispose();
});

it('times out cold subscriptions after the initial deadline and enforces minimumBookingNotice windows', () => {
	vi.useFakeTimers();
	const base = Date.parse('2026-11-06T12:00:00Z');
	vi.setSystemTime(base);
	const fake = createFakeClient();
	const store = new CsmAvailability();
	const release = store.attach(fake.client);
	vi.advanceTimersByTime(AVAILABILITY_TIMEOUT_MS);
	expect(store.error).toBe(true);
	expect(fake.live()).toHaveLength(0);
	release();

	const underNotice = new Date(base + 25 * 60_000).toISOString();
	const atNotice = new Date(base + 30 * 60_000).toISOString();
	const beyondNotice = new Date(base + 35 * 60_000).toISOString();
	expect(withinBookingWindow(underNotice, base, 30)).toBe(false);
	expect(withinBookingWindow(atNotice, base, 30)).toBe(false);
	expect(withinBookingWindow(beyondNotice, base, 30)).toBe(true);
	const longNoticeSlot = new Date(base + 95 * 60_000).toISOString();
	expect(untilLabelDelay(longNoticeSlot, base, 90)).toBe(5 * 60_000);
});

it('bridges onboarding to setup warm reuse within 2 minutes and keeps 0 active subscriptions when idle', async () => {
	vi.useFakeTimers();
	const base = Date.parse('2026-11-06T12:00:00Z');
	vi.setSystemTime(base);
	const fake = createFakeClient();
	const store = new CsmAvailability();
	store.retainScope('user-1:session-1:1');

	// Idle before any picker or onboarding flow attaches: zero active subscriptions.
	expect(fake.live()).toHaveLength(0);

	// 1. Onboarding attaches and receives fresh UTC availability.
	const releaseOnboarding = store.attach(fake.client);
	expect(fake.live()).toHaveLength(1);
	const warmSnapshot = ready(base, {
		slots: [{ start: '2026-11-07T12:00:00.000Z', end: '2026-11-07T12:30:00.000Z' }]
	});
	fake.push(warmSnapshot);
	expect(store.snapshot).toEqual(warmSnapshot);

	// 2. Navigating off onboarding detaches immediately (0 active subscriptions) while retaining RAM snapshot.
	releaseOnboarding();
	expect(fake.live()).toHaveLength(0);
	vi.advanceTimersByTime(30_000);
	expect(store.snapshot).toEqual(warmSnapshot);

	// 3. /template/setup attaches within 2 minutes: instant warm snapshot (loading === false) with no blanking.
	const releaseSetup = store.attach(fake.client);
	expect(store.loading).toBe(false);
	expect(store.snapshot).toEqual(warmSnapshot);
	expect(fake.live()).toHaveLength(1);

	// 4. Stale SWR refresh pushes updated slots without ever blanking snapshot or entering loading state.
	vi.advanceTimersByTime(AVAILABILITY_STALE_MS + 1_000);
	store.refresh(fake.client);
	await vi.waitFor(() => expect(fake.refresh).toHaveBeenCalledTimes(1));
	expect(store.loading).toBe(false);
	expect(store.snapshot).toEqual(warmSnapshot);

	// 5. Detaching setup returns to 0 active subscriptions.
	releaseSetup();
	expect(fake.live()).toHaveLength(0);
	store.dispose();
});
