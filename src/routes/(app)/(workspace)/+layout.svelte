<script lang="ts">
	import WorkspaceProvider from '$lib/workspace/components/WorkspaceProvider.svelte';
	let { children } = $props();
</script>

<WorkspaceProvider>{@render children()}</WorkspaceProvider>
