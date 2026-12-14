<script lang="ts">
	import { onDestroy, onMount, untrack, type Snippet } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { useAccountContext } from '$lib/auth/state/account-context.svelte';
	import { useTemplateStartup } from '$lib/data/startup/data';
	import { writeLayoutHintCookie } from '../layout-hint-cookie';
	import type { WorkspaceLive } from '../state/live.svelte';
	import { createTenantWorkspace } from '../state/tenant-workspace.svelte';
	import { useViewerSession, type Viewer } from '../state/viewer-session.svelte';
	import type { WorkspaceStore } from '../state/workspace-store.svelte';
	import Workspace from './Workspace.svelte';
	import WorkspaceShell from './WorkspaceShell.svelte';

	let {
		viewer: incomingViewer,
		scopeKey,
		workspaceStore,
		children
	}: {
		viewer: Viewer;
		scopeKey: string;
		workspaceStore: WorkspaceStore;
		children: Snippet;
	} = $props();

	// Latch the latest defined viewer so teardown and upward-projected snippets never see
	// Svelte 5's reactive prop getter flip to undefined when the parent {#if member} unmounts.
	let latchedViewer = untrack(() => incomingViewer);
	const viewer = $derived.by((): Viewer => {
		const next = incomingViewer as Viewer | undefined;
		if (next) latchedViewer = next;
		return latchedViewer;
	});

	const account = useViewerSession();
	const owner = useAccountContext()!;
	const templateStartup = useTemplateStartup();
	const tenant = createTenantWorkspace({
		viewer: () => viewer,
		owner,
		scopeKey: untrack(() => scopeKey)
	});
	untrack(() => {
		workspaceStore.tenant = tenant;
	});

	$effect(() => {
		const identity = tenant.hubspot.identity;
		void tenant.hubspot.connection.data;
		void tenant.hubspot.connection.isLoading;
		void tenant.hubspot.connection.error;
		void tenant.hubspot.connection.rejected;
		untrack(() => tenant.hubspot.align(identity));
	});

	$effect(() => {
		const id = tenant.contracts.options.startupContractId;
		const receipt = id ? owner.savedStartupRead(id) : undefined;
		if (id && receipt?.withdrawn) untrack(() => tenant.contracts.withdrawStartupContent(id));
	});

	$effect(() => {
		const cards = tenant.lists.home.data?.page ?? [];
		untrack(() => {
			for (const card of cards)
				tenant.cache.hint(card.id, card.templateVersionId, viewer.company.id);
		});
	});

	$effect(() => {
		void templateStartup?.read();
		void owner.templateStartupRead();
		void owner.templateStartupRetired;
		void account.workspaceAdmitted;
		void account.blocked;
		void account.closing;
		void account.error;
		void viewer;
		untrack(() => tenant.reconcileStartup());
	});

	let published = $state.raw<WorkspaceLive>();
	$effect(() => {
		const sessionId = account.preparedSessionId;
		const userId = account.userId;
		const generation = account.transportGeneration;
		const { profileId, membershipId, companyId } = tenant.scopeOwner;
		if (
			!sessionId ||
			!userId ||
			sessionId !== tenant.scopeOwner.sessionId ||
			userId !== tenant.scopeOwner.userId
		)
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
			lists: tenant.lists,
			get home() {
				return tenant.services.home;
			},
			setup: tenant.setup,
			get chrome() {
				return tenant.services.chrome;
			},
			withActions(operation) {
				return available()
					? operation({ client: tenant.client, editors: tenant.contracts })
					: undefined;
			},
			warm(path) {
				if (available()) tenant.services.warm?.(path);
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
		const home = tenant.lists.home.currentData;
		const homeRejected = tenant.lists.home.currentRejected;
		const progress = tenant.setup.live.currentData;
		const setupRejected = tenant.setup.live.currentRejected;
		untrack(() => {
			if (!current) return;
			if (homeRejected || home !== undefined)
				owner.publishWorkspaceRead(live, 'home', homeRejected ? 'rejected' : 'accepted');
			if (setupRejected || progress !== undefined)
				owner.publishWorkspaceRead(live, 'setup', setupRejected ? 'rejected' : 'accepted');
		});
	});

	onMount(() => tenant.start());
	onDestroy(() => {
		if (workspaceStore.tenant === tenant) workspaceStore.tenant = null;
		if (published)
			owner.releaseWorkspace(published, viewer.company.deletion ? 'deletion-hold' : undefined);
		tenant.destroy();
	});

	$effect(() => {
		if (!account.userId || !account.preparedSessionId || account.closing || viewer.company.deletion)
			return;
		const setupIncomplete = tenant.setup.complete
			? false
			: tenant.setup.progress
				? !tenant.setup.progress.complete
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
		const closing = account.closing;
		const generation = account.transportGeneration;
		void viewer.company.templateSource;
		untrack(() => tenant.configure(available, manageTemplate, frozen, closing, generation));
	});

	beforeNavigate((navigation) => {
		if (account.blocked && !account.closing && !navigation.willUnload) navigation.cancel();
	});

	function warnBeforeUnload(event: BeforeUnloadEvent) {
		if (!tenant.hasPendingWork() || account.closing) return;
		event.preventDefault();
		event.returnValue = '';
	}
	$effect(() => {
		if (!tenant.hasPendingWork() || account.closing) return;
		window.addEventListener('beforeunload', warnBeforeUnload);
		return () => window.removeEventListener('beforeunload', warnBeforeUnload);
	});
</script>

<WorkspaceShell>
	<Workspace>{@render children()}</Workspace>
</WorkspaceShell>
