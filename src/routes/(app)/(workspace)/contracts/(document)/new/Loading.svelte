<script lang="ts">
	import { goto } from '$app/navigation';
	import type { WorkspaceLoadingProps } from '$lib/workspace/loading';
	import DocumentHeading from '$lib/document/components/render/DocumentHeading.svelte';
	import UtilityRail from '$lib/workspace/components/chrome/UtilityRail.svelte';
	import type { ToolStates } from '$lib/document/components/tools/document-tools';
	import ModalShell from '$lib/ui/ModalShell.svelte';
	import Button from '$lib/ui/Button.svelte';
	let { children }: WorkspaceLoadingProps = $props();
	const tools: ToolStates = {
		search: { applicability: 'present', display: 'ready', enabled: false },
		download: { applicability: 'absent', display: 'ready' },
		settings: { applicability: 'absent', display: 'ready' },
		help: { applicability: 'present', display: 'ready', enabled: false }
	};
</script>

<div inert>
	<UtilityRail states={tools} />
	<DocumentHeading kind="saved" />
</div>
<ModalShell
	title="Create a contract"
	onClose={() => goto('/contracts')}
	showCloseButton={false}
	closeOnBackdrop={false}
>
	{#if children}<div class="mt-4 grid gap-3">{@render children()}</div>{/if}
	{#snippet footer()}
		<div class="ml-auto flex gap-2">
			<Button variant="secondary" onclick={() => goto('/contracts')}>Cancel</Button>
			<Button disabled>Create contract</Button>
		</div>
	{/snippet}
</ModalShell>
