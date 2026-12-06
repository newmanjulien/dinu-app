import { v } from 'convex/values';
import { setupCallView } from '../../csm/lib/bookingValidators';
import { permissions, role } from './permissions';

export const helpPreferences = v.object({ contract: v.boolean(), contractComments: v.boolean() });

export const profileView = v.object({
	id: v.id('profiles'),
	name: v.string(),
	email: v.string(),
	avatarUrl: v.union(v.string(), v.null())
});
export const companyDeletionView = v.union(
	v.null(),
	v.object({
		status: v.union(v.literal('inProgress'), v.literal('deleting'), v.literal('cleaning')),
		ownedByViewer: v.boolean()
	})
);
export const accountView = v.object({
	profile: profileView,
	permissions,
	membership: v.union(
		v.null(),
		v.object({
			id: v.id('memberships'),
			role,
			companyId: v.id('companies'),
			isOwner: v.boolean()
		})
	),
	company: v.union(
		v.null(),
		v.object({
			id: v.id('companies'),
			name: v.string(),
			avatarUrl: v.union(v.string(), v.null()),
			approvalEmail: v.union(v.string(), v.null()),
			setupCall: setupCallView,
			templateSource: v.union(
				v.object({ id: v.id('templateSources'), fingerprint: v.string() }),
				v.null()
			),
			deletion: companyDeletionView
		})
	),
	needsInitialization: v.boolean(),
	templateReady: v.boolean(),
	instructionsReady: v.boolean()
});
export const uiPreferencesView = v.object({ helpPreferences, supportWidgetCollapsed: v.boolean() });
export const viewerResult = v.union(v.null(), accountView);

/** A colleague combines person details with this company's membership role. */
export const memberView = profileView.extend({
	role,
	membershipId: v.id('memberships'),
	isOwner: v.boolean()
});
