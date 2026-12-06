<script lang="ts">
	import { loadComponent } from '$lib/data/state/component-loader.svelte';
	import PendingInteraction from '$lib/ui/PendingInteraction.svelte';
	import type { FloatingVirtualAnchor } from '$lib/ui/floating';
	import type { CloseReason } from '$lib/ui/interactions';

	let {
		anchor,
		label,
		onSelect,
		onClose,
		element = $bindable()
	}: {
		anchor: FloatingVirtualAnchor;
		label: string;
		onSelect: () => void;
		onClose: (reason: CloseReason) => void;
		element?: HTMLDivElement | null;
	} = $props();
	// The caller mounts this owner only for a current committed selection.
	const lazy = loadComponent(
		() => import('./SelectionToolbarSurface.svelte'),
		() => true
	);
	const Surface = $derived(lazy.component);
</script>

{#if Surface}
	<Surface bind:element {anchor} {label} {onSelect} {onClose} />
{:else}
	<PendingInteraction
		bind:element
		active={true}
		reference={anchor.contextElement}
		preserveSelection
		failed={lazy.failed}
		retrying={lazy.retrying}
		reloadRecommended={lazy.reloadRecommended}
		label="Selection action"
		{onClose}
		onRetry={lazy.retry}
	/>
{/if}
