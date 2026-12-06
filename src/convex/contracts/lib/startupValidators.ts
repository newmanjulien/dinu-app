import { v } from 'convex/values';
import { role } from '../../accounts/lib/permissions';
import { frozenVersionIdentity } from '../../templates/lib/validators';

/** Freshly authorized saved state and exact captured source; never browser admission. */
export const savedReadIdentity = frozenVersionIdentity.extend({
	profileId: v.id('profiles'),
	membershipId: v.id('memberships'),
	companyId: v.id('companies'),
	role,
	isOwner: v.boolean(),
	contractId: v.id('contracts'),
	stateRevision: v.number(),
	metadataRevision: v.number()
});
