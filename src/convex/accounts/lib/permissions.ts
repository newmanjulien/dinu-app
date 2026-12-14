import { apiError } from '../../platform/lib/apiErrors';
import { v, type Infer } from 'convex/values';

/**
 * `role` (`rep` | `admin`) is a self-selected workspace UI-simplification mode (keeping the rep UI
 * uncluttered), not a data-secrecy or adversarial security boundary. Any member may switch their
 * own mode in Settings via `memberships.setRole`.
 *
 * `isOwner` (`manageOwnership`, derived strictly from `company.ownerProfileId === profile._id`) is
 * separate from `role` and enforces company ownership operations (company deletion and ownership
 * transfer).
 */
export const role = v.union(v.literal('rep'), v.literal('admin'));
export type Role = Infer<typeof role>;
export const permissions = v.object({
	editCompanyProfile: v.boolean(),
	manageMembers: v.boolean(),
	manageTemplate: v.boolean(),
	manageIntegrations: v.boolean(),
	manageOwnership: v.boolean()
});
export type Permissions = Infer<typeof permissions>;
export type Permission = keyof Permissions;
export function permissionsForRole(role: Role, isOwner = false): Permissions {
	return {
		editCompanyProfile: role === 'admin',
		manageMembers: role === 'admin',
		manageTemplate: role === 'admin',
		manageIntegrations: role === 'admin',
		manageOwnership: isOwner
	};
}
export function assertPermission(role: Role, permission: Permission, isOwner = false) {
	if (!permissionsForRole(role, isOwner)[permission])
		throw apiError('FORBIDDEN', 'You do not have permission to perform this action.');
}
