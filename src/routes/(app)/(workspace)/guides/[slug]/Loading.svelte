<script lang="ts">
	import { page } from '$app/state';
	import type { WorkspaceLoadingProps } from '$lib/workspace/loading';
	import GuideArticleLayout from './GuideArticleLayout.svelte';
	import { findGuideForRole } from '$lib/guides';
	let { state }: WorkspaceLoadingProps = $props();
	const guide = $derived(
		state.role && page.params.slug ? findGuideForRole(state.role, page.params.slug) : undefined
	);
</script>

{#if guide}
	<GuideArticleLayout {guide} interactive={false} />
{:else}
	<main class="min-h-[calc(100dvh-var(--app-header-height))] bg-page"></main>
{/if}
