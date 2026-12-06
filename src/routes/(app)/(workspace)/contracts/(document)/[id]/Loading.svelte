<script lang="ts">
	import type { WorkspaceLoadingProps } from '$lib/workspace/loading';
	import DocumentSkeleton from '$lib/document/components/skeletons/DocumentSkeleton.svelte';
	import DocumentHeading from '$lib/document/components/render/DocumentHeading.svelte';
	import DocumentSection from '$lib/document/components/render/DocumentSection.svelte';
	let {}: WorkspaceLoadingProps = $props();
</script>

<DocumentSection>
	{#snippet heading()}<DocumentHeading kind="saved" />{/snippet}
	<DocumentSkeleton reserveReviewGutter announce={false} />
</DocumentSection>
