<script lang="ts">
	import type { BuyerActivity } from '../state/activity.svelte';
	import BuyerDocumentFrame from './BuyerDocumentFrame.svelte';
	import DocumentHeading from '$lib/document/components/render/DocumentHeading.svelte';
	import DocumentSection from '$lib/document/components/render/DocumentSection.svelte';
	import RouteTitle from '$lib/workspace/components/RouteTitle.svelte';
	import { onMount, onDestroy, untrack, type Snippet } from 'svelte';

	import { useConvexClient } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api';
	import { BuyerDocumentStore } from '../state/document-store.svelte';
	import { loadBuyerDocumentHost, setBuyerSession } from '../state/buyer-session.svelte';
	import type { BuyerPageContext, BuyerStartupStreams } from '../startup';
	import { afterPaint } from '$lib/document/runtime/scheduler';
	import {
		recordColdStart,
		recordDocumentLoadingMilestone
	} from '$lib/document/runtime/render-perf';

	import Button from '$lib/ui/Button.svelte';
	import WorkspaceStatus from '$lib/workspace/components/chrome/WorkspaceStatus.svelte';
	import { setHeaderContent } from '$lib/workspace/state/chrome/header-content.svelte';
	import Menu from '$lib/ui/DeferredMenu.svelte';
	import MenuItem from '$lib/ui/MenuItem.svelte';
	import SquareIconButton from '$lib/ui/SquareIconButton.svelte';
	import DotsThreeVerticalIcon from 'phosphor-svelte/lib/DotsThreeVerticalIcon';
	import ArrowSquareOutIcon from 'phosphor-svelte/lib/ArrowSquareOutIcon';
	import { BuyerSeller } from '../state/seller.svelte';
	import type { HelpPolicy } from '$lib/help/session.svelte';
	import HelpModal from '$lib/help/HelpModal.svelte';
	import { readBuyerHelpHidden, writeBuyerHelpHidden } from '$lib/help/buyer-preference';
	let {
		token,
		activity,
		initialPageContext,
		buyerOpening = null,
		buyerDiscussions = null,
		children,
		hasAccountSession = false
	}: {
		token: string;
		activity?: BuyerActivity;
		initialPageContext?: BuyerPageContext;
		buyerOpening?: BuyerStartupStreams['opening'];
		buyerDiscussions?: BuyerStartupStreams['discussions'];
		children: Snippet;
		hasAccountSession?: boolean;
	} = $props();
	let menuOpen = $state(false);
	let menuButton = $state<HTMLButtonElement | null>(null);
	const header = setHeaderContent();
	const initialToken = untrack(() => token);
	const initialContext = untrack(() => initialPageContext);
	const initialOpening = untrack(() => buyerOpening);
	const initialDiscussions = untrack(() => buyerDiscussions);
	const initialActivity = untrack(() => activity);
	const client = useConvexClient();
	const contract = new BuyerDocumentStore(initialToken, client, {
		opening: initialOpening,
		discussions: initialDiscussions
	});
	const seller = new BuyerSeller(initialToken, initialContext);
	setBuyerSession({ activity: initialActivity, document: contract, seller });
	$effect(() => {
		if (
			token !== initialToken ||
			buyerOpening !== initialOpening ||
			buyerDiscussions !== initialDiscussions
		)
			untrack(() => contract.retireStartup());
	});
	recordDocumentLoadingMilestone('help-opening-start', {
		opening: contract.help.loadingOpening
	});
	const headerReadiness = $derived(seller.headerReadiness);
	let firstPaintPassed = $state(false);
	let headerPresented = $state(false);
	const contractVisible = $derived(headerReadiness === 'ready' && headerPresented);
	$effect(() => {
		contract.headerPresented = contractVisible;
	});
	onMount(() => {
		const lifetime = new AbortController();
		void afterPaint(lifetime.signal)
			.then(() => (firstPaintPassed = true))
			.catch(() => {});
		return () => lifetime.abort();
	});
	$effect(() => {
		if (headerReadiness !== 'ready') {
			headerPresented = false;
			return;
		}
		if (headerPresented) return;
		// A header resolved before the first paint can reveal the document immediately.
		if (!firstPaintPassed) {
			headerPresented = true;
			return;
		}
		const lifetime = new AbortController();
		void afterPaint(lifetime.signal)
			.then(() => {
				if (seller.headerReadiness === 'ready') headerPresented = true;
			})
			.catch(() => {});
		return () => lifetime.abort();
	});
	// Buyers see help automatically until they hide it in this browser; seller previews open it manually.
	$effect(() => {
		const phase = seller.phase;
		let policy: HelpPolicy = { kind: 'pending' };
		if (phase === 'buyer') {
			policy = {
				kind: 'preference',
				variant: 'buyer-link-buyer',
				// Stable across session generations so a refresh never reopens closed help.
				identity: phase,
				hidden: readBuyerHelpHidden(),
				save: async (hidden) => {
					writeBuyerHelpHidden(hidden);
					contract.help.hidden = hidden;
				},
				current: () => seller.phase === 'buyer'
			};
		} else if (phase === 'preview') {
			policy = {
				kind: 'manual',
				variant: 'buyer-link-buyer',
				identity: `preview:${seller.accountIdentity}`
			};
		}
		untrack(() => contract.help.configure(policy));
	});
	$effect(() => {
		if (seller.phase !== 'buyer') menuOpen = false;
	});
	onMount(() => seller.mount(hasAccountSession));
	onMount(() => activity?.setAccount(seller));
	onMount(() => {
		recordColdStart('buyer-entry-status-start');
		void loadBuyerDocumentHost().catch(() => {});
		const update = () => {
			contract.connected = client.connectionState().isWebSocketConnected;
		};
		update();
		return client.subscribeToConnectionState(update);
	});
	const linkView = $derived(
		contract.viewState ?? (contract.initialPresentationEligible ? initialContext : undefined)
	);
	onMount(() => contract.mount());
	const headingPresentation = $derived.by(() => {
		if (headerReadiness !== 'ready' || contract.linkRejected || linkView?.status !== 'current')
			return undefined;
		const current = linkView;
		if (seller.phase === 'preview')
			return { kind: 'preview' as const, buyerName: current.buyerName };
		if (seller.phase === 'buyer')
			return { kind: 'buyer' as const, companyName: current.companyName };
		return undefined;
	});
	$effect(() => {
		contract.buyerName = linkView?.status === 'current' ? linkView.buyerName : null;
	});
	let mounted = false;
	let pendingRefresh: Promise<unknown> | undefined;
	let lastAcceptedAt = 0;
	function refreshBuyer() {
		if (
			!mounted ||
			linkView?.status !== 'current' ||
			!linkView.buyerRefreshable ||
			contract.linkRejected ||
			document.visibilityState === 'hidden' ||
			pendingRefresh ||
			Date.now() - lastAcceptedAt < 45_000
		)
			return;
		const request = (pendingRefresh = client.mutation(api.hubspot.recipients.requestBuyer, {
			token: initialToken
		}));
		void request
			.then(() => {
				if (mounted) lastAcceptedAt = Date.now();
			})
			.catch(() => {})
			.finally(() => {
				if (pendingRefresh === request) pendingRefresh = undefined;
			});
	}
	onMount(() => {
		mounted = true;
		refreshBuyer();
		window.addEventListener('focus', refreshBuyer);
		document.addEventListener('visibilitychange', refreshBuyer);
		return () => {
			mounted = false;
			window.removeEventListener('focus', refreshBuyer);
			document.removeEventListener('visibilitychange', refreshBuyer);
		};
	});
	$effect(() => {
		if (linkView?.status === 'current' && linkView.buyerRefreshable) untrack(refreshBuyer);
	});

	$effect(() => {
		const status = linkView?.status;
		const eligible = !contract.linkRejected && status === 'current';
		const account = JSON.stringify([seller.accountIdentity, seller.identity]);
		untrack(() => {
			activity?.observe(initialToken, eligible, account);
			contract.setAccess(eligible);
			contract.help.setActive(eligible);
		});
	});
	$effect(() => {
		if (!contract.allowed || !contract.help.resolved || contract.help.admitted) return;
		untrack(() => contract.help.considerAutomatic());
	});

	onDestroy(() => contract.destroy());
</script>

{#if seller.phase === 'preview'}
	<RouteTitle title="View contract as buyer" />
{:else if seller.phase === 'buyer'}
	<RouteTitle title="Review your contract" />
{/if}

<svelte:head>
	<meta name="robots" content="noindex,nofollow" />
	<meta name="referrer" content="no-referrer" />
</svelte:head>
<header
	class="sticky top-0 left-0 z-40 border-b-[length:var(--surface-border-width)] border-line bg-surface"
>
	<div
		class="flex h-[calc(var(--app-nav-height)-var(--surface-border-width))] items-center justify-between gap-3 px-2 sm:px-3 md:px-[18.5px]"
	>
		{#if seller.phase === 'preview'}
			<p class="min-w-0 text-[13.5px] text-ink-muted">You are in buyer view.</p>
		{:else if seller.phase === 'buyer'}
			<p class="min-w-0 truncate text-[13.5px] text-ink-muted">
				Review your contract and leave comments
			</p>
			<SquareIconButton
				bind:element={menuButton}
				type="button"
				class="size-[25px] shrink-0"
				aria-label="Agreement options"
				aria-haspopup="menu"
				aria-expanded={menuOpen}
				aria-controls="buyer-options-menu"
				onclick={() => (menuOpen = !menuOpen)}
				onkeydown={(event) => {
					if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
						event.preventDefault();
						menuOpen = true;
					}
				}}
			>
				<DotsThreeVerticalIcon class="size-[17px]" weight="bold" aria-hidden="true" />
			</SquareIconButton>
			<Menu
				open={menuOpen}
				trigger={menuButton ?? undefined}
				onClose={() => (menuOpen = false)}
				id="buyer-options-menu"
				label="Agreement options"
			>
				{#snippet children(close)}
					<MenuItem onclick={close}>
						About Dinu
						<ArrowSquareOutIcon class="size-[15px] shrink-0" aria-hidden="true" />
					</MenuItem>
				{/snippet}
			</Menu>
		{/if}
	</div>
</header>
{#if headerReadiness === 'pending'}
	<span role="status" class="sr-only">Opening contract</span>
{/if}
{#if header.content}
	<WorkspaceStatus announcement={null}>{@render header.content()}</WorkspaceStatus>
{/if}
{#if contractVisible && contract.allowed && contract.help.open}
	<HelpModal help={contract.help} onClose={() => contract.help.close()} />
{/if}
{#if headerReadiness === 'unavailable'}
	<main class="mx-auto max-w-md px-6 py-16 text-center">
		<h1 class="text-sm font-medium">Couldn’t check your account</h1>
		<p class="mt-2 text-[13px] text-ink-muted">Please try again to open this contract.</p>
		<Button variant="secondary" class="mt-5" onclick={() => seller.retry()}>Try again</Button>
	</main>
{:else if !contract.linkRejected && linkView?.status === 'current'}
	<DocumentSection active={contractVisible}>
		{#snippet heading()}
			{#if contract.refreshError}<p role="alert" class="p-4 text-center text-[13px] text-ink-muted">
					{contract.refreshError}
					<button class="cursor-pointer underline" onclick={() => contract.retryDocument()}
						>Try again</button
					>
				</p>{/if}
			{#if contract.linkError || contract.retryingLink}<p
					role="alert"
					class="p-4 text-center text-[13px] text-ink-muted"
				>
					We couldn’t refresh link access.
					<button
						type="button"
						class="cursor-pointer underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
						disabled={contract.retryingLink}
						onclick={() => contract.retryLink()}
						>{contract.retryingLink ? 'Trying again…' : 'Try again'}</button
					>
				</p>{/if}
			{#if contractVisible}<DocumentHeading
					kind="buyer"
					buyerPresentation={headingPresentation}
				/>{/if}
		{/snippet}
		<div class:invisible={!contractVisible} aria-hidden={!contractVisible} inert={!contractVisible}>
			{@render children()}
		</div>
	</DocumentSection>
{:else if linkView?.status === 'unavailable' || contract.linkError || contract.retryingLink}
	<main class="mx-auto max-w-md px-6 py-16 text-center">
		<h1 class="text-sm font-medium">Link unavailable</h1>
		<p class="mt-2 text-[13px] text-ink-muted">
			We couldn’t open this contract. Check your connection or ask your rep for help.
		</p>
		<Button
			variant="secondary"
			class="mt-5"
			disabled={contract.retryingLink}
			onclick={() => contract.retryLink()}
			>{contract.retryingLink ? 'Trying again…' : 'Try again'}</Button
		>
	</main>
{:else}
	{#if contractVisible}
		<DocumentSection>
			{#snippet heading()}<DocumentHeading kind="buyer" />{/snippet}
			<BuyerDocumentFrame loading />
		</DocumentSection>
	{/if}
{/if}
