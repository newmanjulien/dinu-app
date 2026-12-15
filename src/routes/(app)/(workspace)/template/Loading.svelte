<script lang="ts">
	import type { WorkspaceLoadingProps } from '$lib/workspace/loading';
	import DocumentHeading from '$lib/document/components/render/DocumentHeading.svelte';
	import DocumentSection from '$lib/document/components/render/DocumentSection.svelte';
	let {}: WorkspaceLoadingProps = $props();
</script>

<DocumentSection>
	{#snippet heading()}<DocumentHeading kind="template" />{/snippet}
	<div role="status" class="sr-only">Loading template</div>
</DocumentSection>
