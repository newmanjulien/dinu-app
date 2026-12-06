<script lang="ts">
	import StatusBubble from './StatusBubble.svelte';
	let { label, urgent }: { label: string | null; urgent: boolean } = $props();
</script>

{#if label}
	<StatusBubble {urgent}>
		{label}
	</StatusBubble>
{/if}
