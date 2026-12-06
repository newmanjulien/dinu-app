<script module lang="ts">
	const activeBars = new Map<symbol, number>();

	function syncBottomBarHeight() {
		if (typeof document === 'undefined') return;
		const root = document.documentElement;
		if (activeBars.size === 0) {
			root.style.removeProperty('--document-bottom-bar-height');
			return;
		}
		let latest = 0;
		for (const height of activeBars.values()) latest = height;
		root.style.setProperty('--document-bottom-bar-height', `${latest}px`);
	}
</script>

<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import { protectedInteraction } from '$lib/ui/interactions';

	let {
		label,
		interactionOwner,
		children
	}: {
		label: string;
		interactionOwner?: symbol;
		children: Snippet;
	} = $props();

	const protect = protectedInteraction();
	let element = $state<HTMLElement>();

	onMount(() => {
		const token = Symbol('document-bottom-bar');
		const measure = () => {
			if (!element) return;
			activeBars.set(token, element.getBoundingClientRect().height);
			syncBottomBarHeight();
		};
		const observer = new ResizeObserver(measure);
		if (element) observer.observe(element);
		measure();
		return () => {
			observer.disconnect();
			activeBars.delete(token);
			syncBottomBarHeight();
		};
	});
</script>

<section
	bind:this={element}
	use:protect={interactionOwner ?? false}
	class="fixed inset-x-0 bottom-0 z-35 border-t-[length:var(--surface-border-width)] border-line bg-surface px-3 pt-[8px] pb-[calc(8px+env(safe-area-inset-bottom))] shadow-floating"
	aria-label={label}
>
	<div class="flex min-h-button-sm flex-wrap items-center justify-between gap-x-4 gap-y-2">
		{@render children()}
	</div>
</section>
