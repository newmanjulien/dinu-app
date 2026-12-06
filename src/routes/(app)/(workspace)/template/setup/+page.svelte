<script lang="ts">
	import WorkspacePresentationReporter from '$lib/workspace/components/WorkspacePresentationReporter.svelte';
	import { getWorkspaceRuntime } from '$lib/workspace/state/context.svelte';
	import TemplateSetup from '$lib/templates/components/TemplateSetup.svelte';

	const runtime = getWorkspaceRuntime();
</script>

{#if !runtime.paused}
	<WorkspacePresentationReporter outcome="success" />
	<TemplateSetup getNavigationIntent={() => runtime.navigationIntent} />
{/if}
