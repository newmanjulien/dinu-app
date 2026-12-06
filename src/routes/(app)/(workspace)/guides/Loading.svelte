<script lang="ts">
	import type { WorkspaceLoadingProps } from '$lib/workspace/loading';
	import GuidesLayout from './GuidesLayout.svelte';
	let { state }: WorkspaceLoadingProps = $props();
</script>

<GuidesLayout role={state.role} />
