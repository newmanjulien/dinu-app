<script lang="ts">
	import SnappinessContext from '../../viewer/harnesses/SnappinessContext.svelte';
	import DocumentSection from '../../../../src/lib/document/components/render/DocumentSection.svelte';
	import TemplateWorkspace from '../../../../src/lib/templates/components/TemplateWorkspace.svelte';
	import type { TemplateAuthoringSession } from '../../../../src/lib/playbook/state/template-authoring-session.svelte';
	import type { CsmState } from '../../csm/harnesses/csm-state.svelte';
	let {
		state,
		authoring,
		buyerAuthoring
	}: {
		state: CsmState;
		authoring: TemplateAuthoringSession;
		buyerAuthoring: TemplateAuthoringSession;
	} = $props();
</script>

<SnappinessContext {state} {authoring} {buyerAuthoring}>
	<DocumentSection>
		{#snippet heading()}{/snippet}
		<TemplateWorkspace audience="rep" />
	</DocumentSection>
</SnappinessContext>
