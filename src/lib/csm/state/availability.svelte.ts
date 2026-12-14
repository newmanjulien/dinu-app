import { getContext, setContext, untrack } from 'svelte';
import {
	AVAILABILITY_RETENTION_MS,
	AVAILABILITY_STALE_MS,
	CsmAvailability as PureCsmAvailability,
	csmAvailabilityScope,
	type Availability,
	type AvailabilityClient
} from '../availability';

export {
	AVAILABILITY_RETENTION_MS,
	AVAILABILITY_STALE_MS,
	csmAvailabilityScope,
	type Availability,
	type AvailabilityClient
};

/** Reactive Svelte 5 wrapper around the pure session-scoped UTC availability store. */
export class CsmAvailability {
	snapshot = $state.raw<Availability>();
	error = $state(false);
	private readonly store: PureCsmAvailability;

	constructor() {
		this.store = new PureCsmAvailability(() => {
			this.snapshot = this.store.snapshot;
			this.error = this.store.error;
		});
	}

	get loading() {
		return !this.error && this.snapshot === undefined;
	}

	retainScope(nextScope?: string) {
		untrack(() => this.store.retainScope(nextScope));
	}

	attach(client: AvailabilityClient) {
		return untrack(() => {
			const release = this.store.attach(client);
			return () => untrack(release);
		});
	}

	refresh(client: AvailabilityClient, force = false) {
		untrack(() => this.store.refresh(client, force));
	}

	retry(client: AvailabilityClient) {
		untrack(() => this.store.retry(client));
	}

	invalidate() {
		untrack(() => this.store.invalidate());
	}

	dispose() {
		untrack(() => this.store.dispose());
	}
}

const key = Symbol('csm-availability');
export function setCsmAvailability() {
	return setContext(key, new CsmAvailability());
}
export function useCsmAvailability() {
	return getContext<CsmAvailability | undefined>(key);
}
export function requireCsmAvailability() {
	const availability = getContext<CsmAvailability | undefined>(key);
	if (!availability) throw new Error('CsmAvailability context is missing.');
	return availability;
}
