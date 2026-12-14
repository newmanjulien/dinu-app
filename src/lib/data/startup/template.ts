import type { FunctionReturnType } from 'convex/server';
import type { api } from '../../../convex/_generated/api';
import type { StartupContent } from './content';
import type { StartupIdentity } from './data';
import type { AccountViewer } from '../../workspace/state/viewer-session.svelte';
import type { StructureSnapshot } from '$lib/playbook/structure';

export type TemplateStartup = FunctionReturnType<typeof api.platform.startup.templateBootstrap> &
	StartupIdentity;
export type TemplateReadIdentity = NonNullable<
	FunctionReturnType<typeof api.platform.startup.templateContent>
>['identity'];
export type TemplateStartupIdentity = TemplateReadIdentity & StartupIdentity;
export type TemplateStartupContent = StartupContent<
	TemplateStartupIdentity,
	NonNullable<FunctionReturnType<typeof api.platform.startup.templateContent>>['content']
>;

/** All backend witnesses must match; browser session/opening/live admission is additional. */
export function sameTemplateReadIdentity(
	expected: TemplateReadIdentity,
	actual: TemplateReadIdentity
) {
	return (
		expected.profileId === actual.profileId &&
		expected.membershipId === actual.membershipId &&
		expected.companyId === actual.companyId &&
		expected.role === actual.role &&
		expected.isOwner === actual.isOwner &&
		expected.audience === actual.audience &&
		expected.templateVersionId === actual.templateVersionId &&
		expected.versionMutability === actual.versionMutability &&
		expected.templateSourceId === actual.templateSourceId &&
		expected.templateSourceFingerprint === actual.templateSourceFingerprint &&
		expected.authoringGeneration === actual.authoringGeneration &&
		expected.structuralGeneration === actual.structuralGeneration &&
		expected.blockCount === actual.blockCount &&
		expected.chunkCount === actual.chunkCount &&
		expected.blocksJsonBytes === actual.blocksJsonBytes &&
		expected.chunkReadBytes === actual.chunkReadBytes
	);
}

export type TemplateStartupAssist = {
	bootstrap: TemplateStartup;
	content: Promise<TemplateStartupContent | null>;
	current: () => boolean;
};
export type TemplateStructureReceipt = Pick<
	StructureSnapshot,
	| 'ready'
	| 'templateSourceId'
	| 'templateSourceFingerprint'
	| 'authoringGeneration'
	| 'structuralGeneration'
>;
export type TemplateStartupRead = {
	structure?: TemplateStructureReceipt | null;
	source?: { templateSourceId: string | null; templateSourceFingerprint: string } | null;
};

/** Live structure has source/clocks, not the server's version/storage accounting fields. */
export function templateStructureMatches(
	startup: TemplateStartup,
	current: TemplateStructureReceipt
) {
	const identity = startup.identity;
	return Boolean(
		identity &&
		current.ready &&
		current.templateSourceId === identity.templateSourceId &&
		current.templateSourceFingerprint === identity.templateSourceFingerprint &&
		current.authoringGeneration === identity.authoringGeneration &&
		current.structuralGeneration === identity.structuralGeneration
	);
}

export function templateStartupScopeMatches(
	startup: TemplateStartup,
	viewer: AccountViewer | null
) {
	const original = startup.viewer;
	const identity = startup.identity;
	if (
		!viewer ||
		!original ||
		viewer.needsInitialization ||
		original.needsInitialization ||
		!viewer.membership ||
		!viewer.company ||
		!original.membership ||
		!original.company ||
		viewer.company.deletion ||
		original.company.deletion ||
		viewer.profile.id !== original.profile.id ||
		viewer.membership.id !== original.membership.id ||
		viewer.company.id !== original.company.id ||
		viewer.membership.role !== original.membership.role ||
		viewer.membership.isOwner !== original.membership.isOwner ||
		viewer.permissions.manageTemplate !== original.permissions.manageTemplate ||
		viewer.templateReady !== original.templateReady ||
		viewer.company.templateSource?.id !== original.company.templateSource?.id ||
		viewer.company.templateSource?.fingerprint !== original.company.templateSource?.fingerprint
	)
		return false;
	if (!identity) return !startup.structure.ready;
	return Boolean(
		identity.audience === 'rep' &&
		identity.profileId === viewer.profile.id &&
		identity.membershipId === viewer.membership.id &&
		identity.companyId === viewer.company.id &&
		identity.role === viewer.membership.role &&
		identity.isOwner === viewer.membership.isOwner &&
		viewer.company.templateSource?.id === identity.templateSourceId &&
		viewer.company.templateSource.fingerprint === identity.templateSourceFingerprint &&
		templateStructureMatches(startup, startup.structure)
	);
}

export function templateStartupReadMatches(startup: TemplateStartup, read?: TemplateStartupRead) {
	return (
		(!read ||
			read.structure === undefined ||
			Boolean(read.structure && templateStructureMatches(startup, read.structure))) &&
		(!read ||
			read.source === undefined ||
			Boolean(
				read.source &&
				read.source.templateSourceId === startup.identity?.templateSourceId &&
				read.source.templateSourceFingerprint === startup.identity?.templateSourceFingerprint
			))
	);
}
