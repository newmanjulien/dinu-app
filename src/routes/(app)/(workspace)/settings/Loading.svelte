<script lang="ts">
	import type { WorkspaceLoadingProps } from '$lib/workspace/loading';
	import SettingsLayout from './SettingsLayout.svelte';
	let { state }: WorkspaceLoadingProps = $props();
</script>

<SettingsLayout role={state.role} presentation={state.presentation} />
