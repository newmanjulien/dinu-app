<script lang="ts">
	import type { GuideInline } from '$lib/guides';
	import GuideInlineNodes from './GuideInlineNodes.svelte';

	let { nodes }: { nodes: readonly GuideInline[] } = $props();
</script>

{#each nodes as node, index (index)}
	{#if node.kind === 'text'}
		{node.value}
	{:else if node.kind === 'emphasis'}
		<em><GuideInlineNodes nodes={node.children} /></em>
	{:else if node.kind === 'strike'}
		<del class="text-ink-muted"><GuideInlineNodes nodes={node.children} /></del>
	{:else if node.kind === 'link'}
		<a
			href={node.href}
			target={node.external ? '_blank' : undefined}
			rel={node.external ? 'noopener noreferrer' : undefined}
			class="rounded-button-sm text-ink underline decoration-line-strong underline-offset-3 transition-colors hover:text-accent hover:decoration-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
		>
			<GuideInlineNodes nodes={node.children} />
		</a>
	{/if}
{/each}
