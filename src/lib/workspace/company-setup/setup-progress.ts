import type { AccountContext } from '$lib/auth/state/account-context.svelte';
import type { StartupData, StartupSetup } from '$lib/data/startup/data';
import type { WorkspaceLive } from '$lib/workspace/state/live.svelte';

/** Setup has its own live precedence; Home outcomes do not settle this read. */
export function companySetupProgress(
	live: WorkspaceLive | undefined,
	snapshot: StartupData | null | undefined,
	owner: AccountContext
): StartupSetup['progress'] | undefined {
	if (live) {
		const hints = live.setup.live;
		if (hints.currentRejected) return;
		if (hints.currentData !== undefined) return hints.currentData;
		if (owner.hasWorkspaceRead('setup', live.identity)) return hints.data;
	}
	const viewer = snapshot?.viewer;
	const setup = snapshot?.setup;
	if (
		!snapshot ||
		!setup ||
		!viewer ||
		viewer.needsInitialization ||
		!viewer.profile ||
		!viewer.membership ||
		!viewer.company ||
		viewer.company.deletion ||
		setup.membershipId !== viewer.membership.id
	)
		return;
	const generation = owner.transportGeneration;
	const identity = {
		sessionId: snapshot.sessionId,
		userId: snapshot.userId,
		profileId: viewer.profile.id,
		membershipId: viewer.membership.id,
		companyId: viewer.company.id
	};
	if (live) {
		if (
			live.identity.sessionId !== identity.sessionId ||
			live.identity.userId !== identity.userId ||
			live.identity.profileId !== identity.profileId ||
			live.identity.membershipId !== identity.membershipId ||
			live.identity.companyId !== identity.companyId
		)
			return;
	} else if (
		generation !== undefined &&
		owner.hasWorkspaceRead('setup', { ...identity, generation })
	) {
		return;
	}
	return setup.progress;
}
