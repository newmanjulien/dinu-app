<script lang="ts">
	import type { WorkspaceLoadingProps } from '$lib/workspace/loading';
	import TeamLayout from './TeamLayout.svelte';
	let { state }: WorkspaceLoadingProps = $props();
</script>

<TeamLayout
	role={state.role}
	companyName={state.presentation?.companyName}
	canManage={state.canManageMembers}
/>
