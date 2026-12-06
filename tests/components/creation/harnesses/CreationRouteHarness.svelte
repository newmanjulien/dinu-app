<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import {
		setContractEditors,
		type ContractEditors
	} from '../../../../src/lib/contracts/state/editors.svelte';
	import { getContractSnapshotCache } from '../../../../src/lib/contracts/snapshot-cache';
	import {
		setTemplateSource,
		TemplateSource
	} from '../../../../src/lib/playbook/state/template-source.svelte';
	import { useConvexClient } from 'convex-svelte';
	import { setPageMetadata } from '../../../../src/lib/workspace/state/page-metadata.svelte';
	import {
		setDocumentLayoutProfiles,
		type DocumentLayoutProfiles
	} from '../../../../src/lib/document/runtime/layout-context.svelte';
	import { screen } from '../../../support/navigation.svelte';
	import SnappinessContext from '../../viewer/harnesses/SnappinessContext.svelte';
	import ContractRoute from '../../../../src/lib/contracts/components/ContractRoute.svelte';
	import RetainedViewer from '../../../../src/lib/document/components/viewer/RetainedViewer.svelte';
	import type { DocumentResources } from '../../../../src/lib/document/runtime/resources.svelte';
	import type { HubSpotDeals } from '../../../../src/lib/integrations/state/hubspot-deals.svelte';
	import {
		setWorkspaceDestinations,
		WorkspaceDestinations,
		type WorkspaceRuntime
	} from '../../../../src/lib/workspace/state/context.svelte';
	import type { CsmState } from '../../csm/harnesses/csm-state.svelte';
	let {
		state,
		resources,
		editors,
		runtime,
		profiles,
		deals
	}: {
		state: CsmState;
		resources?: DocumentResources;
		editors: ContractEditors;
		runtime: WorkspaceRuntime;
		profiles: DocumentLayoutProfiles;
		deals?: HubSpotDeals;
	} = $props();
	setPageMetadata();
	untrack(() => {
		setContractEditors(editors);
		setDocumentLayoutProfiles(profiles);
	});
	const client = useConvexClient();
	const source = setTemplateSource(
		new TemplateSource(
			client,
			untrack(() => state.viewer.membership.id)
		)
	);
	const destinations = setWorkspaceDestinations(
		new WorkspaceDestinations({
			companyId: untrack(() => state.viewer.company.id),
			available: () =>
				state.session.workspaceAdmitted !== false &&
				!state.session.blocked &&
				!state.session.closing &&
				!state.viewer.company.deletion,
			foregroundBusy: () => editors.pending,
			acquire: (path) => {
				if (path === '/contracts/new' && state.viewer.templateReady && state.viewer.instructionsReady)
					return source.retain();
			},
			warm: () => {},
			cache: getContractSnapshotCache(client),
			canPrepareTemplate: () => false,
			template: () => undefined
		})
	);
	$effect(() => {
		const ready = !runtime.paused;
		destinations.configure(ready);
	});
	onMount(() => {
		const stopDestinations = destinations.mount();
		const stopResources = destinations.connect(resources);
		return () => {
			stopResources();
			stopDestinations();
		};
	});
	onDestroy(() => {
		source.destroy();
	});
</script>

<SnappinessContext {state} {resources} {runtime} {deals}>
	{#if !screen.home}<ContractRoute data={screen.destination} />{/if}
	{#if resources && runtime.hostReady}
		{#each resources.entries as entry (entry)}<RetainedViewer {entry} />{/each}
	{/if}
</SnappinessContext>
