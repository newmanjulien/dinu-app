<script lang="ts">
	import {
		createWorkspaceTemplateReads,
		setWorkspaceTemplateReads
	} from '../state/template-reads.svelte';
	import { createUiPreferences, setUiPreferences } from '../state/ui-preferences.svelte';
	import { useSavedStartup, useTemplateStartup } from '../../data/startup/data';
	import { savedStartupScopeMatches } from '../../data/startup/saved';
	import {
		templateStartupScopeMatches,
		type TemplateStartupAssist
	} from '../../data/startup/template';
	import { createWorkspaceReadStorage } from '../read-storage';
	import { createWorkspaceLists, setWorkspaceLists } from '../state/lists.svelte';
	import { useReadQuery } from '$lib/data/state/read-query.svelte';
	import { setViewer, useViewerSession, type Viewer } from '../state/viewer-session.svelte';
	import { onMount, onDestroy, untrack, type Snippet } from 'svelte';
	import { useConvexClient } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api.js';
	import { HubSpotDeals, setHubSpotDeals } from '$lib/integrations/state/hubspot-deals.svelte';
	import { getContractSnapshotCache } from '$lib/contracts/snapshot-cache';
	import { ContractEditors, setContractEditors } from '$lib/contracts/state/editors.svelte';
	import {
		WorkspaceFeedback,
		setWorkspaceFeedback
	} from '$lib/workspace/state/chrome/workspace-feedback.svelte';
	import { beforeNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { describeRoute } from '../routes';
	import { useAccountContext } from '../../auth/state/account-context.svelte';
	import { setWorkspaceLiveServices, type WorkspaceLive } from '../state/live.svelte';
	import { setCompanySetup } from '$lib/workspace/state/company-setup/company-setup.svelte';
	import { setBuyerLinkCopyScope } from '$lib/buyer/state/copy-feedback.svelte';
	import { WorkspaceDestinations, setWorkspaceDestinations } from '../state/context.svelte';
	import { preloadDestination } from '../../auth/account-preload';
	import { warmDocumentDestination } from '../destination-code';
	import { writeLayoutHintCookie } from '../layout-hint-cookie';
	import type { DocumentSourceInput } from '$lib/document/runtime/source.svelte';
	import { TemplateSource, setTemplateSource } from '$lib/playbook/state/template-source.svelte';
	import {
		TemplateAuthoringSession,
		setTemplateAuthoringSession
	} from '$lib/playbook/state/template-authoring-session.svelte';
	let { viewer: incomingViewer, children }: { viewer: Viewer; children: Snippet } = $props();
	// Latch the latest defined viewer so teardown and upward-projected snippets never see
	// Svelte 5's reactive prop getter flip to undefined when the parent {#if member} unmounts.
	let latchedViewer = untrack(() => incomingViewer);
	const viewer = $derived.by((): Viewer => {
		const next = incomingViewer as Viewer | undefined;
		if (next) latchedViewer = next;
		return latchedViewer;
	});
	setViewer(() => viewer);
	const account = useViewerSession();
	const owner = useAccountContext()!;
	const services = setWorkspaceLiveServices();
	let alive = true;
	const scopeOwner = untrack(() => ({
		userId: account.userId,
		sessionId: account.preparedSessionId,
		profileId: viewer.profile.id,
		membershipId: viewer.membership.id,
		companyId: viewer.company.id
	}));
	setBuyerLinkCopyScope(() => {
		const live = owner.workspace;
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
				!viewer.company.deletion
			)
		);
	});
	const client = useConvexClient();
	const savedStartup = useSavedStartup();
	const templateStartup = useTemplateStartup();
	const initialGeneration = untrack(() => account.transportGeneration);
	const templateAssist = (): TemplateStartupAssist | null => {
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
			!viewer.permissions.manageTemplate ||
			!templateStartupScopeMatches(bootstrap, viewer)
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
		return Boolean(
			owner.hasLiveViewer(account.transportGeneration) &&
			!owner.rejected &&
			current &&
			!current.needsInitialization &&
			current.permissions.manageTemplate &&
			current.profile.id === viewer.profile.id &&
			current.membership?.id === viewer.membership.id &&
			current.company?.id === viewer.company.id &&
			!current.company.deletion &&
			current.membership.role === viewer.membership.role &&
			current.membership.isOwner === viewer.membership.isOwner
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
				!viewer.company.deletion,
			() => account.transportGeneration,
			() => {
				if (owner.hasStartupPreferencesRead()) return null;
				const startup = savedStartup?.read();
				return startup && savedStartupScopeMatches(startup, viewer) ? startup : null;
			}
		)
	);
	const lists = setWorkspaceLists(createWorkspaceLists());
	const setup = setCompanySetup();
	const templateReads = setWorkspaceTemplateReads(createWorkspaceTemplateReads());
	const storage = untrack(() =>
		createWorkspaceReadStorage(
			{
				profileId: viewer.profile.id,
				membershipId: viewer.membership.id,
				companyId: viewer.company.id
			},
			account.userId!
		)
	);
	untrack(() => storage.configure(!viewer.company.deletion));
	$effect(() => {
		storage.configure(!viewer.company.deletion);
	});
	const hubspotConnection = useReadQuery(
		api.hubspot.connections.status,
		() =>
			account.workspaceAdmitted && !account.blocked && !account.closing && !viewer.company.deletion
				? {}
				: 'skip',
		() => account.transportGeneration
	);
	const hubspot = setHubSpotDeals(
		new HubSpotDeals({
			client,
			membershipId: untrack(() => viewer.membership.id),
			connection: hubspotConnection,
			generation: () => account.transportGeneration,
			identity: () =>
				account.workspaceAdmitted &&
				!account.blocked &&
				!account.closing &&
				!viewer.company.deletion
					? JSON.stringify([
							account.preparedSessionId,
							account.userId,
							viewer.membership.id,
							viewer.company.id
						])
					: null
		})
	);
	$effect(() => {
		const identity = hubspot.identity;
		void hubspot.connection.data;
		void hubspot.connection.isLoading;
		void hubspot.connection.error;
		void hubspot.connection.rejected;
		untrack(() => hubspot.align(identity));
	});
	const feedback: WorkspaceFeedback = setWorkspaceFeedback(
		new WorkspaceFeedback(() => sessions.notices)
	);
	const sessions: ContractEditors = setContractEditors(
		untrack(
			() =>
				new ContractEditors({
					userId: account.userId!,
					membershipId: viewer.membership.id,
					companyId: viewer.company.id,
					startupContractId: savedStartup?.read()?.state._id,
					startupContractRead: (id) => owner.savedStartupRead(id),
					client,
					get cache() {
						return getContractSnapshotCache(client);
					},
					registerEditor: account.registerEditor
				})
		)
	);
	$effect(() => {
		const id = sessions.options.startupContractId;
		const receipt = id ? owner.savedStartupRead(id) : undefined;
		if (id && receipt?.withdrawn) untrack(() => sessions.withdrawStartupContent(id));
	});
	$effect(() => {
		const cards = lists.home.data?.page ?? [];
		untrack(() => {
			const cache = getContractSnapshotCache(client);
			for (const card of cards) cache.hint(card._id, card.templateVersionId, viewer.company.id);
		});
	});
	const templateSource = setTemplateSource(
		new TemplateSource(
			client,
			untrack(() => viewer.membership.id),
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
			untrack(() => getContractSnapshotCache(client).immutableContent(viewer.company.id))
		)
	);
	const authoring = setTemplateAuthoringSession(
		untrack(
			() =>
				new TemplateAuthoringSession({
					templateSource,
					client,
					membershipId: viewer.membership.id,
					companyId: viewer.company.id,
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
	const buyerAuthoring = setTemplateAuthoringSession(
		untrack(
			() =>
				new TemplateAuthoringSession({
					templateSource,
					client,
					membershipId: viewer.membership.id,
					companyId: viewer.company.id,
					audience: 'buyer',
					registerEditor: account.registerEditor,
					generation: () => account.transportGeneration,
					authoringAdmitted: templateAuthoringAdmitted
				})
		),
		'buyer'
	);
	$effect(() => {
		void templateStartup?.read();
		void owner.templateStartupRead();
		void owner.templateStartupRetired;
		void account.workspaceAdmitted;
		void account.blocked;
		void account.closing;
		void account.error;
		void viewer;
		untrack(() => templateSource.reconcileStartup());
	});
	function templateInput(
		session: TemplateAuthoringSession,
		audience: 'rep' | 'buyer'
	): DocumentSourceInput | undefined {
		const prose = templateSource.read.data;
		const structure = session.structure;
		return viewer.templateReady &&
			viewer.permissions.manageTemplate &&
			session.current &&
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
	const repPreparation = $derived(templateInput(authoring, 'rep'));
	const buyerPreparation = $derived(templateInput(buyerAuthoring, 'buyer'));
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
					!viewer.company.deletion
				);
			},
			companyId: scopeOwner.companyId,
			foregroundBusy: () => sessions.pending || authoring.pending || buyerAuthoring.pending,
			cache: untrack(() => getContractSnapshotCache(client)),
			canPrepareTemplate: () => viewer.templateReady && viewer.permissions.manageTemplate,
			template: (audience) => (audience === 'buyer' ? buyerPreparation : repPreparation),
			warm: (path) => {
				const saved = /^\/contracts\/([^/]+)$/.exec(path);
				const kind =
					saved && saved[1] !== 'new'
						? 'saved'
						: path === '/contracts/new' && viewer.templateReady && viewer.instructionsReady
							? 'new'
							: path === '/template' && viewer.templateReady && viewer.permissions.manageTemplate
								? 'template'
								: undefined;
				if (!kind) return;
				void preloadDestination(path).catch(() => {});
				warmDocumentDestination(kind);
			},
			acquire: (path, audience) => {
				if (path === '/team') lists.openTeam();
				if (path.startsWith('/template')) templateReads.open();
				const saved = /^\/contracts\/([^/]+)(?:\/settings)?$/.exec(path);
				if (saved && saved[1] !== 'new') {
					// The mounted editor adopts this compact read; hover must not initialize save ownership.
					return sessions.retainMetadata(saved[1]).release;
				}
				if (path === '/contracts/new' && viewer.templateReady && viewer.instructionsReady) {
					// Speculation never starts provider actions; the mounted form owns deal loading.
					return templateSource.retain();
				}
				if (path === '/template' && viewer.templateReady && viewer.permissions.manageTemplate) {
					return (audience === 'buyer' ? buyerAuthoring : authoring).retainReads();
				}
			}
		})
	);
	let published = $state.raw<WorkspaceLive>();
	$effect(() => {
		const sessionId = account.preparedSessionId;
		const userId = account.userId;
		const generation = account.transportGeneration;
		const { profileId, membershipId, companyId } = scopeOwner;
		if (!sessionId || !userId || sessionId !== scopeOwner.sessionId || userId !== scopeOwner.userId)
			return;
		const identity = { sessionId, userId, generation, profileId, membershipId, companyId };
		const interactive = () =>
			owner.workspace === live && live.admitted && !live.blocked && !live.closing && !live.error;
		const available = () => interactive() && !viewer.company.deletion;
		const live: WorkspaceLive = {
			identity,
			get viewer() {
				return viewer;
			},
			get admitted() {
				return account.workspaceAdmitted;
			},
			get blocked() {
				return account.blocked;
			},
			get closing() {
				return account.closing;
			},
			get error() {
				return account.error;
			},
			get capabilities() {
				const ready = available();
				return {
					navigate: interactive(),
					manageAccount: interactive(),
					createContract: ready && viewer.templateReady && viewer.instructionsReady,
					manageTemplate: ready && viewer.permissions.manageTemplate
				};
			},
			lists,
			get home() {
				return services.home;
			},
			setup,
			get chrome() {
				return services.chrome;
			},
			withActions(operation) {
				return available() ? operation({ client, editors: sessions }) : undefined;
			},
			warm(path) {
				if (available()) services.warm?.(path);
			},
			signOut() {
				return live.capabilities.manageAccount ? account.signOut() : Promise.resolve();
			}
		};
		untrack(() => {
			published = live;
			owner.publishWorkspace(live);
		});
		return () => owner.releaseWorkspace(live);
	});
	$effect(() => {
		const live = published;
		if (!live) return;
		const current = owner.workspace === live;
		const home = lists.home.currentData;
		const homeRejected = lists.home.currentRejected;
		const progress = setup.live.currentData;
		const setupRejected = setup.live.currentRejected;
		untrack(() => {
			if (!current) return;
			if (homeRejected || home !== undefined)
				owner.publishWorkspaceRead(live, 'home', homeRejected ? 'rejected' : 'accepted');
			if (setupRejected || progress !== undefined)
				owner.publishWorkspaceRead(live, 'setup', setupRejected ? 'rejected' : 'accepted');
		});
	});
	onMount(() => {
		const stopDestinations = destinations.mount();
		sessions.start();
		authoring.start();
		buyerAuthoring.start();
		return stopDestinations;
	});
	onDestroy(() => {
		alive = false;
		if (published)
			owner.releaseWorkspace(published, viewer.company.deletion ? 'deletion-hold' : undefined);
		destinations.clear();
		storage.close();
		hubspot.destroy();
		authoring.destroy();
		buyerAuthoring.destroy();
		templateSource.destroy();
		feedback.destroy();
		sessions.destroy();
	});
	$effect(() => {
		if (!account.userId || !account.preparedSessionId || account.closing || viewer.company.deletion)
			return;
		const setupIncomplete = setup.complete
			? false
			: setup.progress
				? !setup.progress.complete
				: (page.data.layoutHints?.setupIncomplete ?? false);
		writeLayoutHintCookie(
			{ userId: account.userId, sessionId: account.preparedSessionId },
			{
				role: viewer.membership.role,
				templateReady: viewer.templateReady,
				setupIncomplete
			}
		);
	});
	$effect(() => {
		const available = !viewer.company.deletion;
		const manageTemplate = viewer.permissions.manageTemplate;
		const frozen = account.blocked;
		const generation = account.transportGeneration;
		const sourceIdentity = viewer.company.templateSource;
		untrack(() => {
			sessions.configure(available, frozen, generation);
			templateSource.observeSource(sourceIdentity);
			templateSource.configure(available && !frozen && !account.closing, generation);
			authoring.configure(available && manageTemplate, frozen, generation);
			buyerAuthoring.configure(available && manageTemplate, frozen, generation);
		});
	});
	beforeNavigate((navigation) => {
		if (account.blocked && !account.closing && !navigation.willUnload) navigation.cancel();
	});
	function warnBeforeUnload(event: BeforeUnloadEvent) {
		if ((!sessions.pending && !authoring.pending && !buyerAuthoring.pending) || account.closing)
			return;
		event.preventDefault();
		event.returnValue = '';
	}
	$effect(() => {
		if ((!sessions.pending && !authoring.pending && !buyerAuthoring.pending) || account.closing)
			return;
		window.addEventListener('beforeunload', warnBeforeUnload);
		return () => window.removeEventListener('beforeunload', warnBeforeUnload);
	});
</script>

{@render children()}
