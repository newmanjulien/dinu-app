import type { ConvexClient } from 'convex/browser';
import type { FunctionReturnType } from 'convex/server';
import { api } from '../../convex/_generated/api';

export type Availability = FunctionReturnType<typeof api.csm.bookings.cachedAvailability>;
export type AvailabilityClient = Pick<ConvexClient, 'onUpdate' | 'action'>;

export const AVAILABILITY_STALE_MS = 45_000;
export const AVAILABILITY_RETENTION_MS = 120_000;
export const AVAILABILITY_TIMEOUT_MS = 18_000;

export function csmAvailabilityScope(
	userId: string | null | undefined,
	sessionId: string | null | undefined,
	generation: number
) {
	return userId && sessionId ? JSON.stringify([userId, sessionId, generation]) : undefined;
}

// INVARIANT: `csm.bookings.cachedAvailability` MUST remain strictly on-demand (never subscribed
// globally on `AppSession` or `TenantWorkspace`) so idle tabs do not receive push fan-out on
// every Cal.com refresh. Ready UTC snapshots stay warm in RAM for `AVAILABILITY_RETENTION_MS`
// (2 min) after the last lease detaches to bridge `/onboarding` -> `/template/setup` and
// modal reopens, while timezone switching groups/formats cached UTC slots locally with 0 RPCs.
/**
 * Pure session-scoped on-demand reactive UTC availability store (SWR).
 *
 * Holds zero Convex subscriptions when idle. While any consumer holds a lease, subscribes to
 * `cachedAvailability`, refreshes stale/cold server snapshots via `refreshAvailability`, and
 * retains the last ready UTC snapshot in RAM for two minutes after the last consumer detaches.
 */
export class CsmAvailability {
	snapshot: Availability | undefined;
	error = false;
	private scope: string | undefined;
	private generation = 0;
	private leases = new Set<symbol>();
	private client: AvailabilityClient | undefined;
	private unsubscribe: (() => void) | undefined;
	private retentionTimer: ReturnType<typeof setTimeout> | undefined;
	private deadlineTimer: ReturnType<typeof setTimeout> | undefined;
	private refreshingGeneration: number | undefined;
	private disposed = false;

	constructor(private onChange?: () => void) {}

	get loading() {
		return !this.error && this.snapshot === undefined;
	}

	retainScope(nextScope?: string) {
		if (nextScope === this.scope) return;
		this.scope = nextScope;
		this.reset(true);
	}

	attach(client: AvailabilityClient): () => void {
		if (this.disposed) return () => {};
		const lease = Symbol('csm-availability-lease');
		this.leases.add(lease);
		this.clearRetention();
		if (this.client !== client && this.unsubscribe) this.teardownSubscription();
		this.client = client;
		if (!this.unsubscribe && !this.error) this.subscribe(client);
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.leases.delete(lease);
			if (this.leases.size === 0) this.detachAll();
		};
	}

	refresh(client: AvailabilityClient, force = false) {
		if (this.disposed || this.leases.size === 0) return;
		if (!this.unsubscribe) {
			this.setState(this.snapshot, false);
			this.subscribe(client);
		}
		if (
			force ||
			!this.snapshot ||
			(!this.snapshot.refreshing &&
				Date.now() - this.snapshot.slotsFetchedAt > AVAILABILITY_STALE_MS)
		)
			this.triggerRefresh(client, this.generation);
	}

	retry(client: AvailabilityClient) {
		if (this.disposed) return;
		this.generation++;
		this.refreshingGeneration = undefined;
		this.teardownSubscription();
		this.clearRetention();
		this.setState(undefined, false);
		if (this.leases.size > 0) {
			this.subscribe(client);
			if (this.unsubscribe) this.triggerRefresh(client, this.generation);
		}
	}

	invalidate() {
		if (this.disposed) return;
		this.generation++;
		this.refreshingGeneration = undefined;
		this.clearRetention();
		this.teardownSubscription();
		this.setState(undefined, false);
	}

	dispose() {
		this.disposed = true;
		this.leases.clear();
		this.reset(true);
	}

	private setState(snapshot: Availability | undefined, error: boolean) {
		if (this.snapshot === snapshot && this.error === error) return;
		this.snapshot = snapshot;
		this.error = error;
		this.onChange?.();
	}

	private reset(clearSnapshot: boolean) {
		this.generation++;
		this.refreshingGeneration = undefined;
		this.leases.clear();
		this.teardownSubscription();
		this.clearRetention();
		this.client = undefined;
		this.setState(clearSnapshot ? undefined : this.snapshot, false);
	}

	private detachAll() {
		this.generation++;
		this.refreshingGeneration = undefined;
		this.teardownSubscription();
		this.client = undefined;
		if (this.snapshot?.status === 'ready') {
			this.setState(this.snapshot, false);
			this.clearRetention();
			const retained = this.snapshot;
			this.retentionTimer = setTimeout(() => {
				this.retentionTimer = undefined;
				if (this.leases.size === 0 && this.snapshot === retained) this.setState(undefined, false);
			}, AVAILABILITY_RETENTION_MS);
		} else {
			this.setState(undefined, false);
		}
	}

	private subscribe(client: AvailabilityClient) {
		if (this.disposed || this.unsubscribe) return;
		const expectedGeneration = this.generation;
		this.client = client;
		if (this.snapshot === undefined) this.startDeadline(expectedGeneration);
		let active = true;
		let release: (() => void) | undefined;
		const stop = () => {
			active = false;
			const fn = release;
			release = undefined;
			if (this.unsubscribe === stop) this.unsubscribe = undefined;
			fn?.();
		};
		this.unsubscribe = stop;
		const onFailure = () => {
			if (!active || this.disposed || this.generation !== expectedGeneration) return;
			this.clearDeadline();
			stop();
			if (this.snapshot === undefined) this.setState(undefined, true);
		};
		try {
			release = client.onUpdate(
				api.csm.bookings.cachedAvailability,
				{},
				(data) => {
					if (!active || this.disposed || this.generation !== expectedGeneration) return;
					this.receive(data, client, expectedGeneration);
				},
				onFailure
			);
			// A synchronous failure or detach can occur before `release` is assigned.
			if (!active) stop();
		} catch {
			onFailure();
		}
	}

	private receive(data: Availability, client: AvailabilityClient, expectedGeneration: number) {
		if (this.disposed || this.generation !== expectedGeneration) return;
		const now = Date.now();
		if (data.status === 'cold') {
			if (!data.refreshing) this.triggerRefresh(client, expectedGeneration);
			return;
		}
		if (data.status === 'ready') {
			this.clearDeadline();
			this.setState(data, false);
			if (!data.refreshing && now - data.slotsFetchedAt > AVAILABILITY_STALE_MS)
				this.triggerRefresh(client, expectedGeneration);
			return;
		}
		// status === 'unavailable': show immediately; only softly refresh if configured and stale.
		this.clearDeadline();
		this.setState(data, false);
		if (
			data.slotsFetchedAt > 0 &&
			!data.refreshing &&
			now - data.slotsFetchedAt > AVAILABILITY_STALE_MS
		)
			this.triggerRefresh(client, expectedGeneration);
	}

	private triggerRefresh(client: AvailabilityClient, expectedGeneration: number) {
		if (
			this.disposed ||
			this.generation !== expectedGeneration ||
			this.refreshingGeneration === expectedGeneration
		)
			return;
		this.refreshingGeneration = expectedGeneration;
		void Promise.resolve()
			.then(() => client.action(api.csm.bookings.refreshAvailability, {}))
			.catch(() => {
				if (
					!this.disposed &&
					this.generation === expectedGeneration &&
					this.leases.size > 0 &&
					this.snapshot === undefined
				) {
					this.teardownSubscription();
					this.setState(undefined, true);
				}
			})
			.finally(() => {
				if (this.refreshingGeneration === expectedGeneration) this.refreshingGeneration = undefined;
			});
	}

	private teardownSubscription() {
		this.clearDeadline();
		const stop = this.unsubscribe;
		this.unsubscribe = undefined;
		stop?.();
	}

	private startDeadline(expectedGeneration: number) {
		this.clearDeadline();
		this.deadlineTimer = setTimeout(() => {
			this.deadlineTimer = undefined;
			if (
				!this.disposed &&
				this.generation === expectedGeneration &&
				this.leases.size > 0 &&
				this.snapshot === undefined
			) {
				this.teardownSubscription();
				this.setState(undefined, true);
			}
		}, AVAILABILITY_TIMEOUT_MS);
	}

	private clearDeadline() {
		clearTimeout(this.deadlineTimer);
		this.deadlineTimer = undefined;
	}

	private clearRetention() {
		clearTimeout(this.retentionTimer);
		this.retentionTimer = undefined;
	}
}
