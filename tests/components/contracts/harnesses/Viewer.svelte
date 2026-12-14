<script lang="ts">
	import { untrack } from 'svelte';
	import { rendering } from './rendering.svelte';
	import type { ContractSession } from '../../../../src/lib/contracts/state/contract-session.svelte';
	import type { Id } from '../../../../src/convex/_generated/dataModel';
	let {
		editor,
		onVisible
	}: {
		editor: ContractSession;
		onVisible?: () => void;
		snapshot?: unknown;
		onFailure?: () => void;
	} = $props();
	$effect(() => {
		if (rendering.ready) untrack(() => onVisible?.());
	});
</script>

<div aria-label="Contract viewer">{JSON.stringify(editor.persistence?.choices)}</div>
<button onclick={() => editor.persistence?.setOption('item-a' as Id<'playbookItems'>, 'preferred')}
	>Select concession</button
>
