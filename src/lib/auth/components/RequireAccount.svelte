<script lang="ts">
	import { useAccount, useViewerSession } from '../../workspace/state/viewer-session.svelte';
	import { useAccountContext } from '../state/account-context.svelte';
	import { loadComponent } from '../../data/state/component-loader.svelte';
	import AccountLoading from './AccountLoading.svelte';
	import type { Snippet } from 'svelte';
	let {
		children,
		inline = false,
		recoveryOnly = false,
		loading
	}: {
		children: Snippet;
		inline?: boolean;
		recoveryOnly?: boolean;
		loading?: Snippet<[{ announce: boolean }]>;
	} = $props();
	const account = useAccount();
	const owner = useAccountContext();
	const scope = loadComponent(
		() => import('./AccountContentScope.svelte'),
		() => Boolean(owner?.client)
	);
	const ContentScope = $derived(scope.component);
	const session = useViewerSession();
</script>

{#if session.workspaceAdmitted && account?.() && !account()!.needsInitialization && !session.closing}
	{#if !owner}{@render children()}
	{:else if ContentScope && owner.client}
		<div hidden={owner.rejected} inert={session.blocked || Boolean(session.error)}>
			<ContentScope>{@render children()}</ContentScope>
		</div>
	{:else}<AccountLoading {inline} {recoveryOnly} {loading} />{/if}
{:else}
	<AccountLoading {inline} {recoveryOnly} {loading} />
{/if}

{#if scope.failed || scope.retrying}<p
		role="alert"
		class="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md rounded-xl border-hairline border-edge bg-surface p-4 text-center text-[13px] shadow-floating"
	>
		We couldn’t open your account.
		{#if scope.reloadRecommended && !scope.retrying}<button
				type="button"
				class="cursor-pointer underline"
				onclick={() => window.location.reload()}>Reload page</button
			>{:else}<button
				type="button"
				class="cursor-pointer underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
				disabled={scope.retrying}
				onclick={() => scope.retry()}>{scope.retrying ? 'Trying again…' : 'Try again'}</button
			>{/if}
	</p>{/if}
