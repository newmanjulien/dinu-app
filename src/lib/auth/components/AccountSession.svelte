<script lang="ts">
	import { browser } from '$app/environment';
	import { page } from '$app/state';
	import { useClerkContext } from 'svelte-clerk';
	import { useAccountContext } from '../state/account-context.svelte';
	import { setAccount } from '../../workspace/state/viewer-session.svelte';
	import { useViewerSession } from '../../workspace/state/viewer-session.svelte';
	import { loadComponent } from '../../data/state/component-loader.svelte';
	import { preloadDestination } from '../account-preload';
	import { warmDocumentDestination } from '../../workspace/destination-code';
	import { clearLayoutHintCookie } from '../../workspace/layout-hint-cookie';
	import { accountDestination, isAccountEntryPath } from '../../workspace/navigation';
	import { useClerkReadiness } from '../clerk-readiness';
	import { useStartupPreparation } from '../../data/startup/preparation';
	import { useStartupAccount } from '../../data/startup/data';
	import { csmAvailabilityScope, setCsmAvailability } from '$lib/csm/state/availability.svelte';
	import { onDestroy, type Snippet } from 'svelte';
	let { children }: { children: Snippet } = $props();
	const session = useViewerSession();
	const clerk = useClerkContext();
	const readiness = useClerkReadiness();
	const owner = useAccountContext()!;
	const csmAvailability = setCsmAvailability();
	$effect(() => {
		csmAvailability.retainScope(
			session.closing
				? undefined
				: csmAvailabilityScope(
						session.userId,
						session.preparedSessionId,
						session.transportGeneration
					)
		);
	});
	setAccount(() =>
		!session.closing && owner.identity === identity ? (owner.account ?? undefined) : undefined
	);
	const startup = useStartupAccount();
	session.registerResources({
		cancelReads: () => {},
		clear: () => owner.clear()
	});
	const preparation = useStartupPreparation();
	const identity = $derived(clerk.auth.sessionId ?? clerk.session?.id);
	const workspaceViewer = $derived(
		!session.closing && owner.identity === identity && owner.account !== undefined
			? owner.account
			: owner.hasLiveViewer(session.transportGeneration)
				? undefined
				: startup()?.viewer
	);
	const required = $derived(!isAccountEntryPath(page.url.pathname));
	const workspaceRoute = $derived(page.route.id?.startsWith('/(app)/(workspace)') ?? false);
	const destinationPath = $derived(new URL(accountDestination(page.url), page.url).pathname);
	const account = loadComponent(
		() => import('./AuthenticatedAccount.svelte'),
		() => browser && (workspaceRoute || Boolean(identity)),
		() => session.transportGeneration
	);
	const AuthenticatedAccount = $derived(account.component);
	const accountDriverReady = $derived(
		Boolean(
			identity && session.preparedSessionId === identity && !session.closing && AuthenticatedAccount
		)
	);
	onDestroy(() => {
		owner.clear();
		csmAvailability.dispose();
		preparation.cancel();
	});
	$effect(() => {
		if (!browser) return;
		if (account.failed) owner.withdrawStartup('account-load-failed');
		if (
			account.failed ||
			readiness.status === 'error' ||
			(clerk.isLoaded && !identity) ||
			session.closing ||
			session.phase === 'authentication-error' ||
			session.phase === 'signing-out' ||
			session.phase === 'completing-deletion'
		)
			preparation.cancel();
		// A downloaded component is not yet a driver that can take the connection.
		else if (workspaceRoute && !accountDriverReady) preparation.warm();
	});
	$effect(() => {
		if (
			browser &&
			(session.phase === 'signing-out' ||
				session.phase === 'completing-deletion' ||
				(clerk.isLoaded && !identity))
		)
			clearLayoutHintCookie();
	});
	$effect(() => {
		if (!browser || !(workspaceRoute || identity)) return;
		void preloadDestination(destinationPath).catch(() => {});
		if (
			!session.closing &&
			destinationPath.replace(/\/+$/, '') === '/template' &&
			(!workspaceViewer ||
				(workspaceViewer.templateReady && workspaceViewer.permissions.manageTemplate))
		)
			warmDocumentDestination('template');
	});
</script>

{@render children()}
{#if browser && identity && session.preparedSessionId === identity && !session.closing && AuthenticatedAccount}
	{#key identity}<AuthenticatedAccount />{/key}
{/if}
{#if (account.failed || account.retrying) && required && identity}
	<div
		role="alert"
		class="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md rounded-xl border-hairline border-edge bg-surface p-4 text-center text-[13px] shadow-floating"
	>
		We couldn’t load your account. Please try again.
		{#if account.reloadRecommended && !account.retrying}<button
				type="button"
				class="ml-1 cursor-pointer underline"
				onclick={() => window.location.reload()}>Reload page</button
			>{:else}<button
				type="button"
				class="ml-1 cursor-pointer underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
				disabled={account.retrying}
				onclick={() => account.retry()}>{account.retrying ? 'Trying again…' : 'Try again'}</button
			>{/if}
		<button class="ml-4 cursor-pointer underline" onclick={() => void session.signOut()}
			>Log out</button
		>
	</div>
{/if}
