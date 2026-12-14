<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { browser } from '$app/environment';
	import { page } from '$app/state';
	import AccountLoading from '$lib/auth/components/AccountLoading.svelte';
	import RequireAccount from '$lib/auth/components/RequireAccount.svelte';
	import { useAccountContext } from '$lib/auth/state/account-context.svelte';
	import ContractsFrame from '$lib/contracts/components/ContractsFrame.svelte';
	import {
		ContractsSearchSession,
		HOME_SEARCH_SETTLE_MS,
		setContractsSearch
	} from '$lib/contracts/state/search.svelte';
	import { loadComponent } from '$lib/data/state/component-loader.svelte';
	import { INVITATION_PATH, currentDestination, localReturn, onboardingHref } from '../navigation';
	import { useAccount, useViewerSession, type Viewer } from '../state/viewer-session.svelte';
	import { WorkspaceStore, setWorkspaceStore } from '../state/workspace-store.svelte';
	import WorkspaceFrame from './WorkspaceFrame.svelte';
	import WorkspacePresentation from './WorkspacePresentation.svelte';
	import WorkspaceRedirect from './WorkspaceRedirect.svelte';

	let { children }: { children: Snippet } = $props();

	const account = useAccount();
	const owner = useAccountContext();
	const session = useViewerSession();
	const workspaceStore = setWorkspaceStore(new WorkspaceStore());

	const home = $derived(page.route.id === '/(app)/(workspace)/contracts');
	const searchSession = $derived(home ? new ContractsSearchSession() : undefined);
	setContractsSearch(() => searchSession);

	$effect(() => {
		workspaceStore.search = searchSession;
	});

	$effect(() => {
		const current = searchSession;
		if (!current) return;
		const value = current.value.trim();
		if (!value) {
			current.query = '';
			return;
		}
		const timer = setTimeout(() => (current.query = value), HOME_SEARCH_SETTLE_MS);
		return () => clearTimeout(timer);
	});

	const member = $derived.by((): Viewer | undefined => {
		const value = account?.();
		return value?.membership && value.company
			? { ...value, membership: value.membership, company: value.company }
			: undefined;
	});

	const scopeKey = $derived(
		member ? `${member.profile.id}:${member.membership.id}:${member.company.id}` : null
	);

	// Explicitly reset /contracts search state on a real tenant switch (S1 -> S2)
	// while keeping ContractsFrame DOM continuously mounted across null -> S1 (seeded) -> S1 (live).
	let lastActiveScope: string | null = null;
	$effect(() => {
		const nextScope = scopeKey;
		workspaceStore.scopeKey = nextScope;
		untrack(() => {
			if (nextScope && lastActiveScope && nextScope !== lastActiveScope && searchSession) {
				searchSession.value = '';
				searchSession.query = '';
			}
			if (nextScope) lastActiveScope = nextScope;
		});
	});

	const onboardingTarget = $derived.by(() => {
		const returning = page.url.pathname === '/team' ? page.url.searchParams.get('returnTo') : null;
		const destination = returning ? localReturn(returning) : currentDestination(page.url);
		return new URL(destination, page.url).pathname === INVITATION_PATH
			? destination
			: onboardingHref(destination);
	});

	// Dynamically load the heavy tenant workspace runtime (ContractStore, PlaybookStore, IDB storage)
	// so /contracts Frame 0 stays minimal while warming in parallel once the authenticated client connects.
	const tenantHost = loadComponent(
		() => import('./TenantWorkspaceHost.svelte'),
		() => browser && Boolean(member || owner?.client),
		() => session.transportGeneration
	);
	const TenantWorkspaceHost = $derived(tenantHost.component);
</script>

<WorkspaceFrame>
	<WorkspacePresentation>
		<ContractsFrame active={home}>
			<RequireAccount recoveryOnly={home}>
				{#if member && scopeKey}
					{#if TenantWorkspaceHost}
						{#key scopeKey}
							<TenantWorkspaceHost viewer={member} {scopeKey} {workspaceStore}>
								{@render children()}
							</TenantWorkspaceHost>
						{/key}
					{:else}
						<AccountLoading recoveryOnly={home} />
					{/if}
				{:else}
					<WorkspaceRedirect
						to={onboardingTarget}
						layout="screen"
						label="Opening your workspace"
						errorMessage="We couldn’t open company setup. Please try again."
					/>
				{/if}
			</RequireAccount>
		</ContractsFrame>
	</WorkspacePresentation>
</WorkspaceFrame>

{#if (tenantHost.failed || tenantHost.retrying) && member}
	<p
		role="alert"
		class="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md rounded-xl border-hairline border-edge bg-surface p-4 text-center text-[13px] shadow-floating"
	>
		We couldn’t open your workspace.
		{#if tenantHost.reloadRecommended && !tenantHost.retrying}<button
				type="button"
				class="cursor-pointer underline"
				onclick={() => window.location.reload()}>Reload page</button
			>{:else}<button
				type="button"
				class="cursor-pointer underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
				disabled={tenantHost.retrying}
				onclick={() => tenantHost.retry()}
				>{tenantHost.retrying ? 'Trying again…' : 'Try again'}</button
			>{/if}
	</p>
{/if}
