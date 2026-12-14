<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { DocumentAttachmentBinding } from '$lib/document/runtime/resources.svelte';
	let {
		target,
		binding,
		visible,
		interactive,
		resource,
		children
	}: {
		target?: HTMLElement;
		binding?: DocumentAttachmentBinding;
		visible: boolean;
		interactive: boolean;
		resource?: string;
		children: Snippet;
	} = $props();
	let element = $state<HTMLDivElement>();
	let parking = $state<HTMLDivElement>();
	// Reparent the existing subtree only when the destination container changes so binding
	// updates on the same target never detach DOM nodes or collapse live Ranges.
	$effect(() => {
		const node = element,
			destination = target ?? parking;
		if (node && destination && node.parentElement !== destination) {
			destination.append(node);
		}
	});
	$effect(() => {
		const node = element,
			park = parking;
		return () => {
			if (node && park && node.parentElement !== park) park.append(node);
		};
	});
	$effect(() => {
		const node = element,
			current = binding;
		if (node && current && target && node.parentElement === current.target) current.place(node);
		return () => {
			if (node && current) current.unplace(node);
		};
	});
</script>

<div
	bind:this={parking}
	class="pointer-events-none invisible fixed top-0 left-[-100000px] w-full [contain:layout_paint]"
	inert
	aria-hidden="true"
>
	<div
		bind:this={element}
		data-document-resource={resource}
		class={!visible
			? 'pointer-events-none invisible fixed top-0 left-[-100000px] w-full [contain:layout_paint]'
			: ''}
		inert={!interactive}
		aria-hidden={!visible}
	>
		{@render children()}
	</div>
</div>
