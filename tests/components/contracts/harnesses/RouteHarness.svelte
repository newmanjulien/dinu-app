<script lang="ts">
	import { setUiPreferences } from '../../../../src/lib/workspace/state/ui-preferences.svelte';
	import { onDestroy, untrack } from 'svelte';
	import {
		TemplateSource,
		setTemplateSource
	} from '../../../../src/lib/playbook/state/template-source.svelte';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { api } from '../../../../src/convex/_generated/api';
	import {
		HubSpotDeals,
		setHubSpotDeals
	} from '../../../../src/lib/integrations/state/hubspot-deals.svelte';
	import Layout from '../../../../src/routes/(app)/(workspace)/contracts/(document)/+layout.svelte';
	import {
		ContractEditors,
		setContractEditors
	} from '../../../../src/lib/contracts/state/editors.svelte';
	import { setWorkspaceRuntime } from '../../../../src/lib/workspace/state/context.svelte';
	import { setPageMetadata } from '../../../../src/lib/workspace/state/page-metadata.svelte';
	import {
		setViewerSession,
		setViewer
	} from '../../../../src/lib/workspace/state/viewer-session.svelte';
	import type { Viewer } from '../../../../src/lib/workspace/state/viewer-session.svelte';
	import { screen, goto } from '../../../support/navigation.svelte';
	let { sessions }: { sessions: ContractEditors } = $props();
	setPageMetadata();
	untrack(() => setContractEditors(sessions));
	setWorkspaceRuntime({
		hostReady: true,
		paused: false,
		error: '',
		retrying: false,
		reloadRecommended: false,
		navigationIntent: 0,
		retry() {}
	});
	setViewerSession({
		userId: 'user',
		phase: 'ready',
		workspaceAdmitted: true,
		blocked: false,
		closing: false,
		transportGeneration: 0
	} as ReturnType<
		typeof import('../../../../src/lib/workspace/state/viewer-session.svelte').useViewerSession
	>);
	setUiPreferences({
		data: { helpPreferences: { contract: true, contractComments: true }, supportWidgetCollapsed: false }
	} as Parameters<typeof setUiPreferences>[0]);
	setViewer(
		() =>
			({
				profile: { id: 'profile' },
				company: { id: 'company' },
				membership: { id: 'membership' }
			}) as unknown as Viewer
	);
	const hubspot = setHubSpotDeals(
		new HubSpotDeals({
			client: useConvexClient(),
			membershipId:
				'membership' as import('../../../../src/convex/_generated/dataModel').Id<'memberships'>,
			connection: useQuery(api.hubspot.connections.status, {}),
			identity: () => 'session:company:membership'
		})
	);
	onDestroy(() => hubspot.destroy());
	const source = setTemplateSource(
		new TemplateSource(
			useConvexClient(),
			'membership' as import('../../../../src/convex/_generated/dataModel').Id<'memberships'>
		)
	);
	onDestroy(() => source.destroy());
</script>

<button onclick={() => goto('/contracts')}>Contracts</button>
{#if screen.home}<main>Contracts content</main>{:else}<Layout
		data={{
			workspaceIdentity: null,
			layoutHints: null,
			initialRouteData: null,
			contractDestination: screen.destination
		}}>{#snippet children()}{/snippet}</Layout
	>{/if}
