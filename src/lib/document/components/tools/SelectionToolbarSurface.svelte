<script lang="ts">
	import type { Component } from 'svelte';
	import type { IconComponentProps } from 'phosphor-svelte';
	import FloatingSurface from '$lib/ui/FloatingSurface.svelte';
	import type { FloatingVirtualAnchor } from '$lib/ui/floating';
	import type { CloseReason } from '$lib/ui/interactions';

	let {
		anchor,
		label,
		icon: Icon,
		onSelect,
		onClose,
		element = $bindable()
	}: {
		anchor: FloatingVirtualAnchor;
		label: string;
		icon: Component<IconComponentProps>;
		onSelect: () => void;
		onClose: (reason: CloseReason) => void;
		element?: HTMLDivElement | null;
	} = $props();
	const preserveSelection = (event: PointerEvent) => event.preventDefault();
</script>

<FloatingSurface
	bind:element
	open={true}
	{anchor}
	{onClose}
	placement="bottom"
	gap={10}
	referenceClipping="hide"
	role="group"
	label="Selection action"
	class="flex items-center rounded-xl border-hairline border-line-strong/28 bg-surface p-0.5 shadow-floating"
	onpointerdown={preserveSelection}
>
	<button
		type="button"
		class="inline-flex h-[25px] cursor-pointer items-center justify-center gap-1.5 rounded-[9.5px] pr-2 pl-1.5 text-[12.5px] leading-none whitespace-nowrap text-[color-mix(in_srgb,var(--color-ink),black_60%)] transition-colors hover:bg-control-hover focus-visible:bg-control-hover focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent motion-reduce:transition-none"
		onclick={onSelect}
	>
		<Icon class="size-3.5 shrink-0" aria-hidden="true" />
		{label}
	</button>
</FloatingSurface>
