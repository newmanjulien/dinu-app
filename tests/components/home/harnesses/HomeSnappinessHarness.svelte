<script lang="ts">
	import SnappinessContext from '../../viewer/harnesses/SnappinessContext.svelte';
	import WorkspaceFrame from '../../../../src/lib/workspace/components/WorkspaceFrame.svelte';
	import WorkspacePresentation from '../../../../src/lib/workspace/components/WorkspacePresentation.svelte';
	import ContractsLive from '../../../../src/lib/contracts/components/ContractsLive.svelte';
	import { useConvexClient } from 'convex-svelte';
	import ContractsFrame from '../../../../src/lib/contracts/components/ContractsFrame.svelte';
	import { onMount, untrack } from 'svelte';
	import {
		WorkspaceDestinations,
		setWorkspaceDestinations
	} from '../../../../src/lib/workspace/state/context.svelte';
	import { getContractSnapshotCache } from '../../../../src/lib/contracts/state/contract-store.svelte';
	import type { StartupHome } from '../../../../src/lib/data/startup/data';
	import type { CsmState } from '../../csm/harnesses/csm-state.svelte';
	import type { StartupSetup } from '../../../../src/lib/data/startup/data';
	import {
		setWorkspaceLists,
		type WorkspaceLists
	} from '../../../../src/lib/workspace/state/lists.svelte';
	import {
		ContractsSearchSession,
		HOME_SEARCH_SETTLE_MS,
		setContractsSearch
	} from '../../../../src/lib/contracts/state/search.svelte';
	let {
		state,
		startup,
		setup,
		lists,
		contributorEnabled = true
	}: {
		state: CsmState;
		startup: StartupHome | null;
		setup: StartupSetup | null;
		lists?: WorkspaceLists;
		contributorEnabled?: boolean;
	} = $props();
	untrack(() => {
		if (lists) setWorkspaceLists(lists);
	});
	const searchSession = new ContractsSearchSession();
	const search = setContractsSearch(() => searchSession);
	const client = useConvexClient();
	// Exercise the actual scoped policy owner; Home contributes viewport facts beneath it.
	const destinations = setWorkspaceDestinations(
		new WorkspaceDestinations({
			companyId: untrack(() => state.viewer.company.id),
			cache: untrack(() => getContractSnapshotCache(client)),
			available: () =>
				state.session.workspaceAdmitted &&
				!state.session.blocked &&
				!state.session.closing &&
				!state.viewer.company.deletion,
			foregroundBusy: () => false,
			acquire: () => undefined,
			warm: () => {},
			canPrepareTemplate: () =>
				state.viewer.templateReady && state.viewer.permissions.manageTemplate,
			template: () => undefined
		})
	);
	$effect(() => destinations.configure(state.session.workspaceAdmitted));
	onMount(() => destinations.mount());
	$effect(() => {
		const value = searchSession.value.trim();
		if (!value) {
			searchSession.query = '';
			return;
		}
		const timer = setTimeout(() => (searchSession.query = value), HOME_SEARCH_SETTLE_MS);
		return () => clearTimeout(timer);
	});
</script>

<SnappinessContext
	{state}
	{lists}
	{client}
	startupHome={startup}
	deferCompanySetup
	startupSetup={setup}
>
	<WorkspaceFrame
		><WorkspacePresentation
			><ContractsFrame active>
				{#if state.session.workspaceAdmitted && contributorEnabled}<ContractsLive />{/if}
			</ContractsFrame></WorkspacePresentation
		></WorkspaceFrame
	>
</SnappinessContext>
