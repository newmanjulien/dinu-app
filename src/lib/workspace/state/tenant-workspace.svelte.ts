import { untrack } from 'svelte';
import { page } from '$app/state';
import { useConvexClient } from 'convex-svelte';
import { api } from '../../../convex/_generated/api.js';
import type { AccountContext } from '$lib/auth/state/account-context.svelte';
import { preloadDestination } from '$lib/auth/account-preload';
import { setBuyerLinkCopyScope } from '$lib/buyer/state/copy-feedback.svelte';
import { createCacheScope } from '$lib/contracts/browser-storage';
import {
	ContractStore,
	contractCacheResources,
	getContractSnapshotCache,
	replaceContractCacheScope,
	setContractStore,
	type ContractSnapshotCache
} from '$lib/contracts/state/contract-store.svelte';
import { useLiveQuery } from '$lib/data/state/live-query.svelte';
import { useSavedStartup, useTemplateStartup } from '$lib/data/startup/data';
import { savedStartupScopeMatches } from '$lib/data/startup/saved';
import {
	templateStartupScopeMatches,
	type TemplateStartupAssist
} from '$lib/data/startup/template';
import type { DocumentSourceInput } from '$lib/document/runtime/source.svelte';
import { HubSpotDeals, setHubSpotDeals } from '$lib/integrations/state/hubspot-deals.svelte';
import { PlaybookStore, setPlaybookStore } from '$lib/playbook/state/playbook-store.svelte';
import { TemplateSource, setTemplateSource } from '$lib/playbook/state/template-source.svelte';
import { warmDocumentDestination } from '../destination-code';
import { createWorkspaceReadStorage, workspaceReadResources } from '../read-storage';
import { describeRoute } from '../routes';
import { WorkspaceFeedback, setWorkspaceFeedback } from './chrome/workspace-feedback.svelte';
import { setCompanySetup } from './company-setup/company-setup.svelte';
import { WorkspaceDestinations, setWorkspaceDestinations } from './context.svelte';
import { createWorkspaceLists, setWorkspaceLists, type WorkspaceLists } from './lists.svelte';
import { setWorkspaceLiveServices, type WorkspaceLiveServices } from './live.svelte';
import { createWorkspaceTemplateReads, setWorkspaceTemplateReads } from './template-reads.svelte';
import { createUiPreferences, setUiPreferences } from './ui-preferences.svelte';
import { setViewer, useViewerSession, type Viewer } from './viewer-session.svelte';

export interface TenantWorkspace {
	readonly scopeKey: string;
	readonly scopeOwner: Readonly<{
		userId: string | null;
		sessionId: string | null | undefined;
		profileId: string;
		membershipId: Viewer['membership']['id'];
		companyId: Viewer['company']['id'];
	}>;
	readonly services: WorkspaceLiveServices;
	readonly lists: WorkspaceLists;
	readonly setup: ReturnType<typeof setCompanySetup>;
	readonly templateReads: ReturnType<typeof createWorkspaceTemplateReads>;
	readonly hubspot: HubSpotDeals;
	readonly feedback: WorkspaceFeedback;
	readonly contracts: ContractStore;
	readonly templateSource: TemplateSource;
	readonly repPlaybook: PlaybookStore;
	readonly buyerPlaybook: PlaybookStore;
	readonly destinations: WorkspaceDestinations;
	readonly cache: ContractSnapshotCache;
	readonly client: ReturnType<typeof useConvexClient>;
	readonly storage: ReturnType<typeof createWorkspaceReadStorage>;
	start(): () => void;
	configure(
		available: boolean,
		manageTemplate: boolean,
		frozen: boolean,
		closing: boolean,
		generation: number
	): void;
	reconcileStartup(): void;
	hasPendingWork(): boolean;
	destroy(): void;
}

export function createTenantWorkspace(options: {
	viewer: () => Viewer;
	owner: AccountContext;
	scopeKey: string;
}): TenantWorkspace {
	const { viewer, owner, scopeKey } = options;
	setViewer(viewer);
	const account = useViewerSession();
	const services = setWorkspaceLiveServices();
	const client = useConvexClient();
	const savedStartup = useSavedStartup();
	const templateStartup = useTemplateStartup();

	let alive = true;
	const initialViewer = untrack(viewer);
	const scopeOwner = untrack(() => ({
		userId: account.userId,
		sessionId: account.preparedSessionId,
		profileId: initialViewer.profile.id,
		membershipId: initialViewer.membership.id,
		companyId: initialViewer.company.id
	}));

	// Register cache resources and align snapshot cache scope before constructing tenant stores.
	untrack(() => {
		account.registerResources(workspaceReadResources);
		account.registerResources(contractCacheResources);
		replaceContractCacheScope(
			scopeOwner.userId
				? createCacheScope({
						userId: scopeOwner.userId,
						profileId: initialViewer.profile.id,
						membershipId: scopeOwner.membershipId
					})
				: createCacheScope(null)
		);
	});

	setBuyerLinkCopyScope(() => {
		const live = owner.workspace;
		const currentViewer = viewer();
		return (
			alive &&
			Boolean(
				live &&
				live.identity.userId === scopeOwner.userId &&
				live.identity.sessionId === scopeOwner.sessionId &&
				live.identity.profileId === scopeOwner.profileId &&
				live.identity.membershipId === scopeOwner.membershipId &&
				live.identity.companyId === scopeOwner.companyId &&
				live.capabilities.navigate &&
				!currentViewer.company.deletion
			)
		);
	});

	const initialGeneration = untrack(() => account.transportGeneration);
	const templateAssist = (): TemplateStartupAssist | null => {
		const currentViewer = viewer();
		const bootstrap = templateStartup?.read();
		if (
			!bootstrap?.identity ||
			!templateStartup ||
			!alive ||
			!owner.authenticated ||
			!account.workspaceAdmitted ||
			account.blocked ||
			account.closing ||
			account.error ||
			account.transportGeneration !== initialGeneration ||
			!currentViewer.permissions.manageTemplate ||
			!templateStartupScopeMatches(bootstrap, currentViewer)
		)
			return null;
		return {
			bootstrap,
			content: templateStartup.content,
			current: () => templateAssist()?.bootstrap === bootstrap
		};
	};

	const readIdentity = () =>
		account.preparedSessionId && account.userId
			? {
					userId: account.userId,
					sessionId: account.preparedSessionId,
					generation: account.transportGeneration
				}
			: undefined;

	const templateAuthoringAdmitted = () => {
		const current = owner.account;
		const currentViewer = viewer();
		return Boolean(
			owner.hasLiveViewer(account.transportGeneration) &&
			!owner.rejected &&
			current &&
			!current.needsInitialization &&
			current.permissions.manageTemplate &&
			current.profile.id === currentViewer.profile.id &&
			current.membership?.id === currentViewer.membership.id &&
			current.company?.id === currentViewer.company.id &&
			!current.company.deletion &&
			current.membership.role === currentViewer.membership.role &&
			current.membership.isOwner === currentViewer.membership.isOwner
		);
	};

	setUiPreferences(
		createUiPreferences(
			() => describeRoute(page.route.id).document === 'saved',
			() =>
				alive &&
				account.workspaceAdmitted &&
				!account.blocked &&
				!account.closing &&
				!account.error &&
				!viewer().company.deletion,
			() => account.transportGeneration,
			() => {
				if (owner.hasStartupPreferencesRead()) return null;
				const startup = savedStartup?.read();
				return startup && savedStartupScopeMatches(startup, viewer()) ? startup : null;
			}
		)
	);

	const lists = setWorkspaceLists(createWorkspaceLists());
	const setup = setCompanySetup();
	const templateReads = setWorkspaceTemplateReads(createWorkspaceTemplateReads());
	const storage = untrack(() =>
		createWorkspaceReadStorage(
			{
				profileId: scopeOwner.profileId,
				membershipId: scopeOwner.membershipId,
				companyId: scopeOwner.companyId
			},
			account.userId!
		)
	);
	untrack(() => storage.configure(!initialViewer.company.deletion));

	const hubspotConnection = useLiveQuery(
		api.hubspot.connections.status,
		() =>
			account.workspaceAdmitted &&
			!account.blocked &&
			!account.closing &&
			!viewer().company.deletion
				? {}
				: 'skip',
		() => account.transportGeneration
	);
	const hubspot = setHubSpotDeals(
		new HubSpotDeals({
			client,
			membershipId: scopeOwner.membershipId,
			connection: hubspotConnection,
			generation: () => account.transportGeneration,
			identity: () =>
				account.workspaceAdmitted &&
				!account.blocked &&
				!account.closing &&
				!viewer().company.deletion
					? JSON.stringify([
							account.preparedSessionId,
							account.userId,
							scopeOwner.membershipId,
							scopeOwner.companyId
						])
					: null
		})
	);

	const contracts: ContractStore = setContractStore(
		untrack(
			() =>
				new ContractStore({
					userId: account.userId!,
					membershipId: scopeOwner.membershipId,
					companyId: scopeOwner.companyId,
					startupContractId: savedStartup?.read()?.state.id,
					startupContractRead: (id) => owner.savedStartupRead(id),
					client,
					get cache() {
						return getContractSnapshotCache(client);
					},
					registerEditor: account.registerEditor
				})
		)
	);

	const feedback: WorkspaceFeedback = setWorkspaceFeedback(
		new WorkspaceFeedback(() => contracts.notices)
	);

	const cache = untrack(() => getContractSnapshotCache(client));
	const templateSource = setTemplateSource(
		new TemplateSource(
			client,
			scopeOwner.membershipId,
			storage,
			{
				read: templateAssist,
				onLiveRead: (source) => {
					const identity = readIdentity();
					if (identity) owner.recordTemplateSourceRead(identity, source);
				},
				retire: (startup) => {
					if (templateStartup?.read() === startup.bootstrap) owner.retireTemplateStartup();
				},
				generation: () => account.transportGeneration
			},
			untrack(() => cache.immutableContent(scopeOwner.companyId))
		)
	);

	const repPlaybook = setPlaybookStore(
		untrack(
			() =>
				new PlaybookStore({
					templateSource,
					client,
					membershipId: scopeOwner.membershipId,
					companyId: scopeOwner.companyId,
					audience: 'rep',
					registerEditor: account.registerEditor,
					onLiveStructure: (structure, generation) => {
						const identity = readIdentity();
						if (identity?.generation === generation)
							owner.recordTemplateStructureRead(identity, structure);
					},
					generation: () => account.transportGeneration,
					retireStartup: () => owner.retireTemplateStartup(),
					authoringAdmitted: templateAuthoringAdmitted
				})
		),
		'rep'
	);

	const buyerPlaybook = setPlaybookStore(
		untrack(
			() =>
				new PlaybookStore({
					templateSource,
					client,
					membershipId: scopeOwner.membershipId,
					companyId: scopeOwner.companyId,
					audience: 'buyer',
					registerEditor: account.registerEditor,
					generation: () => account.transportGeneration,
					authoringAdmitted: templateAuthoringAdmitted
				})
		),
		'buyer'
	);

	function templateInput(
		store: PlaybookStore,
		audience: 'rep' | 'buyer'
	): DocumentSourceInput | undefined {
		const currentViewer = viewer();
		const prose = templateSource.read.data;
		const structure = store.structure;
		return currentViewer.templateReady &&
			currentViewer.permissions.manageTemplate &&
			store.current &&
			prose &&
			structure?.ready &&
			prose.templateSourceFingerprint === structure.templateSourceFingerprint
			? {
					kind: 'structure',
					blocks: { data: prose.blocks },
					structure: { data: structure },
					projectionKey: audience,
					details: []
				}
			: undefined;
	}

	const destinations = setWorkspaceDestinations(
		new WorkspaceDestinations({
			available: () => {
				const live = owner.workspace;
				return (
					alive &&
					Boolean(
						live &&
						live.capabilities.navigate &&
						live.identity.userId === scopeOwner.userId &&
						live.identity.sessionId === scopeOwner.sessionId &&
						live.identity.profileId === scopeOwner.profileId &&
						live.identity.membershipId === scopeOwner.membershipId &&
						live.identity.companyId === scopeOwner.companyId &&
						live.identity.generation === account.transportGeneration
					) &&
					account.workspaceAdmitted &&
					!account.blocked &&
					!account.closing &&
					!viewer().company.deletion
				);
			},
			companyId: scopeOwner.companyId,
			foregroundBusy: () => contracts.pending || repPlaybook.pending || buyerPlaybook.pending,
			cache,
			canPrepareTemplate: () => viewer().templateReady && viewer().permissions.manageTemplate,
			template: (audience) =>
				audience === 'buyer'
					? templateInput(buyerPlaybook, 'buyer')
					: templateInput(repPlaybook, 'rep'),
			warm: (path) => {
				const currentViewer = viewer();
				const saved = /^\/contracts\/([^/]+)$/.exec(path);
				const kind =
					saved && saved[1] !== 'new'
						? 'saved'
						: path === '/contracts/new' &&
							  currentViewer.templateReady &&
							  currentViewer.instructionsReady
							? 'new'
							: path === '/template' &&
								  currentViewer.templateReady &&
								  currentViewer.permissions.manageTemplate
								? 'template'
								: undefined;
				if (!kind) return;
				void preloadDestination(path).catch(() => {});
				warmDocumentDestination(kind);
			},
			acquire: (path, audience) => {
				const currentViewer = viewer();
				if (path === '/team') lists.openTeam();
				if (path.startsWith('/template')) templateReads.open();
				const saved = /^\/contracts\/([^/]+)(?:\/settings)?$/.exec(path);
				if (saved && saved[1] !== 'new') {
					// The mounted editor adopts this compact read; hover must not initialize save ownership.
					return contracts.retainMetadata(saved[1]).release;
				}
				if (
					path === '/contracts/new' &&
					currentViewer.templateReady &&
					currentViewer.instructionsReady
				) {
					// Speculation never starts provider actions; the mounted form owns deal loading.
					return templateSource.retain();
				}
				if (
					path === '/template' &&
					currentViewer.templateReady &&
					currentViewer.permissions.manageTemplate
				) {
					return (audience === 'buyer' ? buyerPlaybook : repPlaybook).retainReads();
				}
			}
		})
	);

	return {
		scopeKey,
		scopeOwner,
		services,
		lists,
		setup,
		templateReads,
		hubspot,
		feedback,
		contracts,
		templateSource,
		repPlaybook,
		buyerPlaybook,
		destinations,
		cache,
		client,
		storage,
		start() {
			const stopDestinations = destinations.mount();
			contracts.start();
			repPlaybook.start();
			buyerPlaybook.start();
			return stopDestinations;
		},
		configure(available, manageTemplate, frozen, closing, generation) {
			storage.configure(available);
			contracts.configure(available, frozen, generation);
			templateSource.observeSource(viewer().company.templateSource);
			templateSource.configure(available && !frozen && !closing, generation);
			repPlaybook.configure(available && manageTemplate, frozen, generation);
			buyerPlaybook.configure(available && manageTemplate, frozen, generation);
		},
		reconcileStartup() {
			templateSource.reconcileStartup();
		},
		hasPendingWork() {
			return contracts.pending || repPlaybook.pending || buyerPlaybook.pending;
		},
		destroy() {
			alive = false;
			destinations.clear();
			storage.close();
			hubspot.destroy();
			repPlaybook.destroy();
			buyerPlaybook.destroy();
			templateSource.destroy();
			feedback.destroy();
			contracts.destroy();
		}
	};
}
