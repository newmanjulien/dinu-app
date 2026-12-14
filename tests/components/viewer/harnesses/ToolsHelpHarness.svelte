<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { useConvexClient } from 'convex-svelte';
	import { api } from '../../../../src/convex/_generated/api';
	import { createLiveQuery } from '../../../../src/lib/data/state/live-query.svelte';
	import { setBuyerSession } from '../../../../src/lib/buyer/state/buyer-session.svelte';
	import type { BuyerDocumentStore } from '../../../../src/lib/buyer/state/document-store.svelte';
	import BuyerUtilityRail from '../../../../src/lib/buyer/components/BuyerUtilityRail.svelte';
	import DocumentTools from '../../../../src/lib/document/components/tools/DocumentTools.svelte';
	import { HubSpotDeals } from '../../../../src/lib/integrations/state/hubspot-deals.svelte';
	import type { CsmState } from '../../csm/harnesses/csm-state.svelte';
	import type { DocumentWorkspace } from '../../../../src/lib/document/runtime/workspace-context';
	import SnappinessContext from './SnappinessContext.svelte';
	import WorkspaceChrome from '../../../../src/lib/workspace/components/chrome/WorkspaceChrome.svelte';
	import { HelpSession } from '../../../../src/lib/help/session.svelte';
	import type { TemplateHelpVariant } from '../../../../src/lib/help/content';
	let {
		state,
		workspace,
		variant = 'contract',
		buyer,
		download
	}: {
		state: CsmState;
		workspace: DocumentWorkspace;
		variant?: 'contract' | TemplateHelpVariant;
		buyer?: BuyerDocumentStore;
		download: () => void;
	} = $props();
	untrack(() => {
		if (buyer) setBuyerSession({ document: buyer });
	});
	const client = useConvexClient();
	const contractHelp = new HelpSession();
	$effect(() => {
		if (buyer || variant !== 'contract') return;
		const identity = state.viewer.profile.id;
		const hidden = state.preferences.helpPreferences.contract;
		untrack(() =>
			contractHelp.configure({
				kind: 'preference',
				variant: 'contract',
				identity,
				hidden,
				save: (next) =>
					client.mutation(api.accounts.profiles.setHelpHidden, {
						variant: 'contract',
						hidden: next
					}),
				current: () => true
			})
		);
	});
	const connection = createLiveQuery(client, api.hubspot.connections.status, {});
	const deals = new HubSpotDeals({
		client,
		membershipId: untrack(() => state.viewer.membership.id),
		connection,
		identity: () => 'fixture'
	});
	onDestroy(() => {
		contractHelp.destroy();
		deals.destroy();
	});
</script>

<SnappinessContext {state} {workspace} {deals}>
	{#if buyer}
		<BuyerUtilityRail />
		<DocumentTools
			helpReady={workspace.viewer.interactionEnabled}
			help={buyer.help}
			onTools={(tools) => buyer!.bindTools(buyer!.generation, tools)}
		/>
	{:else if variant === 'contract'}
		<WorkspaceChrome
			kind="saved"
			help={contractHelp}
			helpReady={false}
			settingsHref="/contracts/a/settings"
			onDownload={download}
			downloadReason="Preparing document"
		/>
	{:else}
		<WorkspaceChrome
			kind="template"
			helpVariant={variant}
			helpReady={false}
			downloadReason="Preparing document"
		/>
	{/if}
</SnappinessContext>
