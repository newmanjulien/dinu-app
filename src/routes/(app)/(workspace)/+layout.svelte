<script lang="ts">
	import WorkspaceFrame from '$lib/workspace/components/WorkspaceFrame.svelte';
	import RequireAccount from '$lib/auth/components/RequireAccount.svelte';
	import WorkspaceBoundary from '$lib/workspace/components/WorkspaceBoundary.svelte';
	import WorkspacePresentation from '$lib/workspace/components/WorkspacePresentation.svelte';
	import ContractsFrame from '$lib/contracts/components/ContractsFrame.svelte';
	import { page } from '$app/state';
	import {
		ContractsSearchSession,
		HOME_SEARCH_SETTLE_MS,
		setContractsSearch
	} from '$lib/contracts/state/search.svelte';
	let { children } = $props();
	const home = $derived(page.route.id === '/(app)/(workspace)/contracts');
	const session = $derived(home ? new ContractsSearchSession() : undefined);
	setContractsSearch(() => session);
	$effect(() => {
		const current = session;
		if (!current) return;
		const value = current.value.trim();
		if (!value) {
			current.query = '';
			return;
		}
		const timer = setTimeout(() => (current.query = value), HOME_SEARCH_SETTLE_MS);
		return () => clearTimeout(timer);
	});
</script>

<WorkspaceFrame>
	<WorkspacePresentation>
		<ContractsFrame active={home}>
			<RequireAccount recoveryOnly={home}>
				<WorkspaceBoundary>{@render children()}</WorkspaceBoundary>
			</RequireAccount>
		</ContractsFrame>
	</WorkspacePresentation>
</WorkspaceFrame>
