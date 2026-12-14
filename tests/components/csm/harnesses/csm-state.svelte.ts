import type {
	Viewer,
	useViewerSession
} from '../../../../src/lib/workspace/state/viewer-session.svelte';
type MutableSession = {
	-readonly [Key in keyof ReturnType<typeof useViewerSession>]: ReturnType<
		typeof useViewerSession
	>[Key];
};
export function csmState() {
	const state = $state({
		preferences: {
			helpPreferences: { contract: false, contractComments: false },
			supportWidgetCollapsed: false
		},
		viewer: {
			profile: {
				id: 'profile',
				name: 'Synthetic',
				email: 'synthetic@example.com',
				avatarUrl: null
			},
			membership: {
				id: 'member',
				companyId: 'company',
				role: 'admin',
				isOwner: true
			},
			company: {
				id: 'company',
				name: 'Synthetic',
				setupCall: null,
				templateSource: null,
				deletion: null
			},
			permissions: {
				editCompanyProfile: true,
				manageMembers: true,
				manageTemplate: true,
				manageIntegrations: true,
				manageOwnership: true
			},
			needsInitialization: false,
			instructionsReady: true,
			templateReady: true
		} as Viewer,
		session: {
			preparedSessionId: 'session',
			userId: 'user',
			phase: 'ready',
			blocked: false,
			closing: false,
			transportGeneration: 0
		} as MutableSession,
		revision: 0,
		form: false,
		outcome: 'success' as 'success' | 'pending' | 'error'
	});
	return state;
}
export type CsmState = ReturnType<typeof csmState>;
export function runEffectRoot(fn: () => void) {
	return $effect.root(fn);
}
