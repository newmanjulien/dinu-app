import type { FunctionReturnType } from 'convex/server';
import type { api } from '$convex/_generated/api';
import type { StartupData } from '$lib/data/startup/data';
import type { Viewer } from '$lib/workspace/state/viewer-session.svelte';
import type { AccountContext } from '$lib/auth/state/account-context.svelte';
import type { WorkspaceLive } from '$lib/workspace/state/live.svelte';

export type HomePageRows = FunctionReturnType<typeof api.contracts.contracts.home>['page'];

/** Identity/lifetime eligibility comes from useStartupPreview, not presentation hints. */
export function eligibleHomePreview(snapshot: StartupData | null) {
	const viewer = snapshot?.viewer;
	const home = snapshot?.home;
	if (
		!snapshot ||
		!viewer ||
		viewer.needsInitialization ||
		!viewer.profile ||
		!viewer.membership ||
		!viewer.company ||
		viewer.company.deletion ||
		!home ||
		home.scope.profileId !== viewer.profile.id ||
		home.scope.membershipId !== viewer.membership.id ||
		home.scope.companyId !== viewer.company.id ||
		home.search !== '' ||
		home.cursor !== null ||
		home.numItems !== 24 ||
		!snapshot.setup ||
		snapshot.setup.membershipId !== viewer.membership.id
	)
		return null;
	return { snapshot, viewer: viewer as Viewer };
}

/** Current delivery wins synchronously; retained receipts suppress resurrected SSR fallback. */
export function homePage(
	live: WorkspaceLive | undefined,
	preview: ReturnType<typeof eligibleHomePreview>,
	owner: AccountContext
) {
	if (!live) {
		const snapshot = preview?.snapshot;
		const scope = snapshot?.home?.scope;
		if (!snapshot || !scope) return;
		const generation = owner.transportGeneration;
		if (
			generation !== undefined &&
			owner.hasWorkspaceRead('home', {
				...scope,
				sessionId: snapshot.sessionId,
				userId: snapshot.userId,
				generation
			})
		)
			return;
		return snapshot.home!.contracts;
	}
	const home = live.lists.home;
	if (home.currentRejected) return;
	if (home.currentData !== undefined) return home.currentData;
	if (owner.hasWorkspaceRead('home', live.identity)) return home.data;
	const snapshot = preview?.snapshot;
	const scope = snapshot?.home?.scope;
	if (
		!snapshot ||
		!scope ||
		snapshot.userId !== live.identity.userId ||
		snapshot.sessionId !== live.identity.sessionId ||
		scope.profileId !== live.identity.profileId ||
		scope.membershipId !== live.identity.membershipId ||
		scope.companyId !== live.identity.companyId
	)
		return;
	return snapshot.home!.contracts;
}

export function matchingHomeRows(rows: HomePageRows, query: string): HomePageRows {
	const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
	return words.length
		? rows.filter((row) => words.every((word) => row.title.toLocaleLowerCase().includes(word)))
		: rows;
}
