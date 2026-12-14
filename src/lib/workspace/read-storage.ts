import { env } from '$env/dynamic/public';
import type { MembershipRetirement } from './state/viewer-session.svelte';
import { TemplateStorage } from '$lib/data/template-storage';
import { workspaceContentDatabase } from '$lib/data/content-addresses';
import { deletePersistentCache } from '$lib/data/persistent-cache-registry';

export type WorkspaceReadScope = Readonly<{
	profileId: string;
	membershipId: string;
	companyId: string;
}>;
export function workspaceReadDatabaseName(scope: WorkspaceReadScope) {
	return workspaceContentDatabase(
		env.PUBLIC_CONVEX_URL ?? '',
		scope.profileId,
		scope.membershipId,
		scope.companyId
	);
}
type Owner = { storage: TemplateStorage; scope: WorkspaceReadScope; userId: string };
const owners = new Set<Owner>();

/** Workspace admission and retirement own the data adapter's authorized lifetime. */
export function createWorkspaceReadStorage(scope: WorkspaceReadScope, userId: string) {
	const owner: Owner = {
		scope,
		userId,
		storage: new TemplateStorage(
			{
				kind: 'workspace',
				databaseName: workspaceReadDatabaseName(scope),
				userId,
				membershipId: scope.membershipId
			},
			scope.companyId,
			() => owners.delete(owner)
		)
	};
	owners.add(owner);
	return owner.storage;
}
export function purgeWorkspaceReadStorage(scope: WorkspaceReadScope) {
	deletePersistentCache(workspaceReadDatabaseName(scope));
}
export const workspaceReadResources = {
	cancelReads: () => owners.forEach(({ storage }) => storage.cancelReads()),
	clear: () => owners.forEach(({ storage }) => storage.clear()),
	clearCaches: () => owners.forEach(({ storage }) => storage.clear()),
	endSession: () => {
		for (const { storage } of [...owners]) storage.close();
	},
	captureMembershipRetirement: ({ userId, membershipId }: MembershipRetirement) => {
		const retiring = [...owners].filter(
			(owner) => owner.userId === userId && owner.scope.membershipId === membershipId
		);
		return () => retiring.forEach(({ storage }) => storage.close());
	},
	forgetAccount: (userId: string) => {
		for (const owner of [...owners]) if (owner.userId === userId) owner.storage.close();
	}
};
