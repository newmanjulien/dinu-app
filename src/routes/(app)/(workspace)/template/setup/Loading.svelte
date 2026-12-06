<script lang="ts">
	import type { WorkspaceLoadingProps } from '$lib/workspace/loading';
	import TemplateSetupBookingFrame from '$lib/templates/components/TemplateSetupBookingFrame.svelte';
	import TemplateSetupLayout from '$lib/templates/components/TemplateSetupLayout.svelte';
	let { state }: WorkspaceLoadingProps = $props();
</script>

{#if state.setupScheduled}
	<TemplateSetupLayout title="Set up your template" />
{:else}
	<TemplateSetupBookingFrame videoInteractive={false} />
{/if}
