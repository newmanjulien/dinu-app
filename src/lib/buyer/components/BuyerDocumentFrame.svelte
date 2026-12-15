<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		loading = false,
		loadingLabel = 'Loading contract',
		children
	}: {
		loading?: boolean;
		loadingLabel?: string;
		children?: Snippet;
	} = $props();
</script>

<main aria-label="Contract document" style:--document-section-bottom-padding="80px">
	{#if loading}
		<div role="status" class="sr-only">{loadingLabel}</div>
	{:else}
		{@render children?.()}
	{/if}
</main>
