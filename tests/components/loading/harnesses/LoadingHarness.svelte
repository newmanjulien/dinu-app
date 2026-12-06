<script lang="ts">
	import { onDestroy } from 'svelte';
	import AuthBridge from '../../../../src/lib/auth/components/AuthBridge.svelte';
	import AccountSession from '../../../../src/lib/auth/components/AccountSession.svelte';
	import StartupDataProvider from '../../../../src/lib/data/components/StartupDataProvider.svelte';
	import RequireAccount from '../../../../src/lib/auth/components/RequireAccount.svelte';
	import WorkspaceFrame from '../../../../src/lib/workspace/components/WorkspaceFrame.svelte';
	import { setStartupPreparation } from '../../../../src/lib/data/startup/preparation';
	import { setClerkReadiness } from '../../../../src/lib/auth/clerk-readiness';
	import WorkspacePresentation from '../../../../src/lib/workspace/components/WorkspacePresentation.svelte';
	import ContractsFrame from '../../../../src/lib/contracts/components/ContractsFrame.svelte';
	import {
		ContractsSearchSession,
		HOME_SEARCH_SETTLE_MS,
		setContractsSearch
	} from '../../../../src/lib/contracts/state/search.svelte';
	import { page } from '$app/state';
	import LoadingPrivate from './LoadingPrivate.svelte';
	let { entry = false }: { entry?: boolean } = $props();
	const search = new ContractsSearchSession();
	setContractsSearch(() => search);
	$effect(() => {
		const value = search.value.trim();
		if (!value) {
			search.query = '';
			return;
		}
		const timer = setTimeout(() => (search.query = value), HOME_SEARCH_SETTLE_MS);
		return () => clearTimeout(timer);
	});
	const preparation = setStartupPreparation();
	setClerkReadiness({ status: 'ready', error: '', ready: async () => {}, retry: async () => {} });
	onDestroy(() => preparation.cancel());
</script>

<AuthBridge
	><StartupDataProvider
		><AccountSession>
			<WorkspaceFrame>
				{#if entry}<form><label>Email<input aria-label="Email" /></label></form>
				{:else}<WorkspacePresentation
						><ContractsFrame active={page.route.id === '/(app)/(workspace)/contracts'}
							><RequireAccount recoveryOnly={page.route.id === '/(app)/(workspace)/contracts'}
								><LoadingPrivate /></RequireAccount
							></ContractsFrame
						></WorkspacePresentation
					>{/if}
			</WorkspaceFrame>
		</AccountSession></StartupDataProvider
	></AuthBridge
>
