<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { CloseReason } from '$lib/ui/interactions';
	import type { Id } from '../../../convex/_generated/dataModel';
	import type { BuyerLinkActions, BuyerLinkAuthority } from '../card-actions';
	let {
		id,
		actions
	}: {
		id: Id<'contracts'>;
		actions?: BuyerLinkActions;
	} = $props();
	const panelId = $props.id();
	let alive = true;
	let trigger = $state<HTMLButtonElement>();
	let panel = $state.raw<{
		id: Id<'contracts'>;
		actions: BuyerLinkActions;
		authority: BuyerLinkAuthority;
	}>();
	const open = $derived(
		Boolean(panel && panel.id === id && panel.actions === actions && panel.authority.current())
	);
	$effect(() => {
		if (panel && !open) panel = undefined;
	});
	onDestroy(() => {
		alive = false;
		panel = undefined;
	});
	function close(reason: CloseReason) {
		const restoreFocus = open && reason === 'escape';
		panel = undefined;
		if (restoreFocus) trigger?.focus({ preventScroll: true });
	}
	function toggle() {
		if (open) {
			panel = undefined;
			return;
		}
		if (!alive || !actions) return;
		const captured = actions.capture();
		if (!captured?.current()) return;
		const opened = {
			id,
			actions,
			authority: {
				current: (): boolean =>
					alive &&
					panel === opened &&
					id === opened.id &&
					actions === opened.actions &&
					captured.current(),
				copied: captured.copied,
				showError: captured.showError
			}
		};
		panel = opened;
	}
</script>

<button
	bind:this={trigger}
	type="button"
	class="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-ink-secondary transition-colors hover:bg-control-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent aria-expanded:bg-control-hover aria-expanded:text-ink disabled:cursor-default disabled:text-ink-muted disabled:hover:bg-transparent"
	aria-label="See recent activity"
	disabled={!actions?.capture()}
	aria-expanded={open}
	aria-controls={open ? panelId : undefined}
	onclick={toggle}
>
	<svg
		class="size-3.5 shrink-0"
		viewBox="0 0 16 16"
		fill="none"
		stroke="currentColor"
		stroke-width="1.1"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d="m5 6 3-3 3 3M5 10l3 3 3-3" />
	</svg>
</button>
{#if open && panel && trigger}
	{@render panel.actions.activityPanel({
		id,
		trigger,
		panelId,
		authority: panel.authority,
		onClose: close
	})}
{/if}
