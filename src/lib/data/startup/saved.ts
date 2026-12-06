import type { FunctionReturnType } from 'convex/server';
import type { api } from '../../../convex/_generated/api';
import type { StartupContent } from './content';
import type { StartupIdentity } from './data';
import type { AccountViewer } from '../../workspace/state/viewer-session.svelte';

export type SavedStartup = Extract<
	FunctionReturnType<typeof api.contracts.contracts.routeBootstrap>,
	{ kind: 'current' }
> &
	StartupIdentity;
export type SavedReadIdentity = NonNullable<
	FunctionReturnType<typeof api.contracts.contracts.routeContent>
>['identity'];
export type SavedStartupIdentity = SavedReadIdentity & StartupIdentity;
export type SavedStartupContent = StartupContent<
	SavedStartupIdentity,
	FunctionReturnType<typeof api.templates.templates.frozenContent>
>;
export type SavedStartupAssist = {
	bootstrap: SavedStartup;
	content: Promise<SavedStartupContent | null>;
	current: () => boolean;
};
export type SavedStartupRead = {
	contractId: string;
	withdrawn: boolean;
	state: {
		templateVersionId: string;
		stateRevision: number;
		metadataRevision: number;
	} | null;
};

export function savedStartupScopeMatches(startup: SavedStartup, viewer: AccountViewer | null) {
	const identity = startup.identity;
	return Boolean(
		viewer &&
		!viewer.needsInitialization &&
		viewer.profile.id === identity.profileId &&
		viewer.membership?.id === identity.membershipId &&
		viewer.company?.id === identity.companyId &&
		!viewer.company.deletion &&
		viewer.membership.role === identity.role &&
		viewer.membership.isOwner === identity.isOwner &&
		startup.state._id === identity.contractId &&
		startup.state.companyId === identity.companyId &&
		startup.state.stateRevision === identity.stateRevision &&
		startup.state.metadataRevision === identity.metadataRevision &&
		startup.state.templateVersionId === identity.templateVersionId &&
		startup.templateVersionId === identity.templateVersionId
	);
}

/**
 * Compare immutable access/contract/frozen-version witnesses only — exclude mutable
 * `stateRevision`/`metadataRevision` so concurrent saves, approvals, or renames never
 * discard a valid multi-MB frozen template payload.
 */
export function sameSavedReadIdentity(expected: SavedReadIdentity, actual: SavedReadIdentity) {
	return (
		expected.profileId === actual.profileId &&
		expected.membershipId === actual.membershipId &&
		expected.companyId === actual.companyId &&
		expected.role === actual.role &&
		expected.isOwner === actual.isOwner &&
		expected.contractId === actual.contractId &&
		expected.templateVersionId === actual.templateVersionId &&
		expected.templateSourceId === actual.templateSourceId &&
		expected.templateSourceFingerprint === actual.templateSourceFingerprint &&
		expected.versionAuthoringGeneration === actual.versionAuthoringGeneration &&
		expected.versionStructuralGeneration === actual.versionStructuralGeneration &&
		expected.blockCount === actual.blockCount &&
		expected.itemCount === actual.itemCount &&
		expected.blocksJsonBytes === actual.blocksJsonBytes
	);
}
