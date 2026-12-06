import type { Id } from '../../../convex/_generated/dataModel';
import type { CsmBookingMode } from '../booking';
import { CsmAvailability } from './availability.svelte';

export type CsmOwner = {
	membershipId: Id<'memberships'>;
	availability: CsmAvailability;
	readonly current: () => boolean;
	readonly unresolved: boolean;
	setUnresolved: (value: boolean) => void;
	canRead: (mode: CsmBookingMode) => boolean;
	dispose: () => void;
};

export function createCsmOwner({
	membershipId,
	current,
	canRead,
	availability: shared
}: {
	membershipId: Id<'memberships'>;
	current: () => boolean;
	canRead: (mode: CsmBookingMode) => boolean;
	availability?: CsmAvailability;
}): CsmOwner {
	let unresolved = $state(false);
	const owned = !shared;
	const availability = shared ?? new CsmAvailability();
	return {
		membershipId,
		availability,
		current,
		get unresolved() {
			return unresolved;
		},
		setUnresolved(value) {
			unresolved = value;
		},
		canRead,
		dispose() {
			if (owned) availability.dispose();
		}
	};
}
