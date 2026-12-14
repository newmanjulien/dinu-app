<script lang="ts">
	import SnappinessContext from '../../viewer/harnesses/SnappinessContext.svelte';
	import DocumentSection from '../../../../src/lib/document/components/render/DocumentSection.svelte';
	import TemplateWorkspace from '../../../../src/lib/templates/components/TemplateWorkspace.svelte';
	import type { PlaybookStore } from '../../../../src/lib/playbook/state/playbook-store.svelte';
	import type { CsmState } from '../../csm/harnesses/csm-state.svelte';
	let {
		state,
		authoring,
		buyerAuthoring
	}: {
		state: CsmState;
		authoring: PlaybookStore;
		buyerAuthoring: PlaybookStore;
	} = $props();
</script>

<SnappinessContext {state} {authoring} {buyerAuthoring}>
	<DocumentSection>
		{#snippet heading()}{/snippet}
		<TemplateWorkspace audience="rep" />
	</DocumentSection>
</SnappinessContext>
