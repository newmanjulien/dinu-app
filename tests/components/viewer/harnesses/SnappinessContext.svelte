<script lang="ts">
	import { setUiPreferences } from '../../../../src/lib/workspace/state/ui-preferences.svelte';
	import { setBuyerLinkCopyFeedback } from '../../../../src/lib/buyer/state/copy-feedback.svelte';
	import { setAccountContext } from '../../../../src/lib/auth/state/account-context.svelte';
	import { setCompanySetup } from '../../../../src/lib/workspace/state/company-setup/company-setup.svelte';
	import { onDestroy, untrack, type Snippet } from 'svelte';
	import {
		HubSpotDeals,
		setHubSpotDeals
	} from '../../../../src/lib/integrations/state/hubspot-deals.svelte';
	import {
		setViewer,
		setViewerSession
	} from '../../../../src/lib/workspace/state/viewer-session.svelte';
	import {
		setWorkspaceRuntime,
		type WorkspaceRuntime
	} from '../../../../src/lib/workspace/state/context.svelte';
	import {
		setStartupData,
		setStartupHome,
		setStartupPreview,
		type StartupHome,
		type StartupSetup,
		type StartupData
	} from '../../../../src/lib/data/startup/data';
	import {
		setTemplateAuthoringSession,
		type TemplateAuthoringSession
	} from '../../../../src/lib/playbook/state/template-authoring-session.svelte';
	import {
		setDocumentResources,
		type DocumentResources
	} from '../../../../src/lib/document/runtime/resources.svelte';
	import { setDocumentLayoutProfiles } from '../../../../src/lib/document/runtime/layout-context.svelte';
	import {
		setDocumentWorkspace,
		type DocumentWorkspace
	} from '../../../../src/lib/document/runtime/workspace-context';
	import {
		InteractionController,
		setInteractionController
	} from '../../../../src/lib/ui/interactions';
	import {
		WorkspaceFeedback,
		setWorkspaceFeedback
	} from '../../../../src/lib/workspace/state/chrome/workspace-feedback.svelte';
	import type { ConvexClient } from 'convex/browser';
	import type { WorkspaceLists } from '../../../../src/lib/workspace/state/lists.svelte';
	import {
		setWorkspaceLiveServices,
		type WorkspaceLive
	} from '../../../../src/lib/workspace/state/live.svelte';
	import type { CsmState } from '../../csm/harnesses/csm-state.svelte';
	let {
		state,
		authoring,
		buyerAuthoring,
		resources,
		workspace,
		startup,
		startupHome,
		startupSetup,
		deferCompanySetup = false,
		runtime,
		deals,
		lists,
		client,
		children
	}: {
		state: CsmState;
		authoring?: TemplateAuthoringSession;
		buyerAuthoring?: TemplateAuthoringSession;
		resources?: DocumentResources;
		workspace?: DocumentWorkspace;
		startup?: StartupData | null;
		startupHome?: StartupHome | null;
		startupSetup?: StartupSetup | null;
		deferCompanySetup?: boolean;
		runtime?: WorkspaceRuntime;
		deals?: HubSpotDeals;
		lists?: WorkspaceLists;
		client?: ConvexClient;
		children: Snippet;
	} = $props();
	const copyFeedback = setBuyerLinkCopyFeedback();
	onDestroy(() => copyFeedback.destroy());
	const accountContext = untrack(() =>
		setAccountContext(state.session, {
			sessionId: state.session.preparedSessionId!,
			userId: state.session.userId!
		})
	);
	const services = setWorkspaceLiveServices();
	$effect(() => {
		accountContext.account = state.viewer;
	});
	accountContext.authenticated = true;
	accountContext.loading = false;
	setViewer(() => state.viewer);
	setUiPreferences({
		get data() {
			return state.preferences;
		},
		retain() {
			let released = false;
			return () => {
				if (!released) released = true;
			};
		}
	} as Parameters<typeof setUiPreferences>[0]);
	const hubspot = setHubSpotDeals(
		untrack(() => deals) ??
			new HubSpotDeals({
				client: {
					action: async () => {
						throw new Error('HubSpot is not installed in this fixture.');
					}
				},
				membershipId: untrack(() => state.viewer.membership.id),
				connection: {
					data: {
						quotes: {
							epoch: 0,
							installed: false,
							connected: false,
							enabled: false,
							pushEnabled: false
						},
						status: 'uninstalled',
						enabled: false,
						configured: false,
						accountId: null,
						connectionId: null,
						shared: false,
						removal: null,
						installedAt: null,
						companyReadGranted: false
					},
					error: undefined
				},
				identity: () => state.session.preparedSessionId ?? null
			})
	);
	onDestroy(() => hubspot.destroy());
	untrack(() => setViewerSession(state.session));
	// Publish one atomic payload; Home's isolated fixture controls eligibility explicitly.
	const atomic = () =>
		startup ??
		(startupHome && startupSetup
			? {
					viewer: state.viewer,
					sessionId: startupHome.sessionId,
					userId: startupHome.userId,
					home: startupHome,
					setup: startupSetup
				}
			: null);
	setStartupPreview(atomic);
	setStartupData(atomic);
	const setup = untrack(() => (deferCompanySetup || client ? setCompanySetup() : undefined));
	$effect(() => {
		if (!lists || !client || !setup || !state.session.workspaceAdmitted) return;
		const identity = {
			sessionId: state.session.preparedSessionId!,
			userId: state.session.userId!,
			generation: state.session.transportGeneration,
			profileId: state.viewer.profile.id,
			membershipId: state.viewer.membership.id,
			companyId: state.viewer.company.id
		};
		const available = () =>
			accountContext.workspace === live &&
			live.admitted &&
			!live.blocked &&
			!live.closing &&
			!live.error &&
			!state.viewer.company.deletion;
		const live: WorkspaceLive = {
			identity,
			get viewer() {
				return state.viewer;
			},
			get admitted() {
				return state.session.workspaceAdmitted;
			},
			get blocked() {
				return state.session.blocked;
			},
			get closing() {
				return state.session.closing;
			},
			get error() {
				return state.session.error ?? '';
			},
			get capabilities() {
				const ready = available();
				return {
					navigate: ready,
					manageAccount: ready,
					manageTemplate: ready && state.viewer.permissions.manageTemplate,
					createContract: ready && state.viewer.templateReady && state.viewer.instructionsReady
				};
			},
			lists,
			setup,
			get home() {
				return services.home;
			},
			get chrome() {
				return services.chrome;
			},
			withActions(operation) {
				if (!available()) return;
				return operation({
					client,
					get editors(): import('../../../../src/lib/contracts/state/editors.svelte').ContractEditors {
						throw new Error('No editor actions are installed in this fixture.');
					}
				});
			},
			warm() {},
			signOut: async () => {}
		};
		untrack(() => accountContext.publishWorkspace(live));
		return () => accountContext.releaseWorkspace(live);
	});
	$effect(() => {
		const live = accountContext.workspace;
		if (!live) return;
		const home = live.lists.home.currentData;
		const rejected = live.lists.home.currentRejected;
		const progress = live.setup.live.currentData;
		const setupRejected = live.setup.live.currentRejected;
		untrack(() => {
			if (home !== undefined || rejected)
				accountContext.publishWorkspaceRead(live, 'home', rejected ? 'rejected' : 'accepted');
			if (progress !== undefined || setupRejected)
				accountContext.publishWorkspaceRead(live, 'setup', setupRejected ? 'rejected' : 'accepted');
		});
	});
	setWorkspaceRuntime(
		untrack(() => runtime) ?? {
			hostReady: true,
			paused: false,
			error: '',
			retrying: false,
			reloadRecommended: false,
			navigationIntent: 0,
			retry() {}
		}
	);
	setInteractionController(new InteractionController());
	const feedback = setWorkspaceFeedback(new WorkspaceFeedback(() => []));
	onDestroy(() => feedback.destroy());
	setStartupHome(() => startupHome ?? null);
	untrack(() => {
		if (authoring) setTemplateAuthoringSession(authoring, 'rep');
		if (buyerAuthoring) setTemplateAuthoringSession(buyerAuthoring, 'buyer');
		if (resources) {
			setDocumentResources(resources);
			setDocumentLayoutProfiles(resources.profiles);
		}
		if (workspace) setDocumentWorkspace(workspace);
	});
</script>

{@render children()}
