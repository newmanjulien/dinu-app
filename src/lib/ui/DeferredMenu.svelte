<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { Placement } from '@floating-ui/dom';
	import type { FloatingAnchor } from './floating';
	import type { CloseReason } from './interactions';
	import { loadComponent } from '$lib/data/state/component-loader.svelte';
	import PendingInteraction from './PendingInteraction.svelte';
	let {
		open,
		trigger,
		anchor,
		placement = 'bottom-end',
		gap = 8,
		onClose,
		id,
		label,
		children
	}: {
		open: boolean;
		trigger?: HTMLElement;
		anchor?: FloatingAnchor;
		placement?: Placement;
		gap?: number;
		onClose: (reason: CloseReason) => void;
		id: string;
		label: string;
		children: Snippet<[() => void]>;
	} = $props();
	const lazy = loadComponent(
		() => import('./Menu.svelte'),
		() => open
	);
	const Menu = $derived(lazy.component);
</script>

<PendingInteraction
	active={open && !Menu}
	{trigger}
	dismissOnFocus
	failed={lazy.failed}
	retrying={lazy.retrying}
	reloadRecommended={lazy.reloadRecommended}
	{label}
	{onClose}
	onRetry={lazy.retry}
/>
{#if open && Menu}
	<Menu {open} {trigger} {anchor} {placement} {gap} {onClose} {id} {label} {children} />
{/if}
