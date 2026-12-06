<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { navigating } from '$app/state';
	import type { Action } from 'svelte/action';
	import type { SavedContractCard } from '$lib/contracts/card';
	import type { Viewer } from '$lib/workspace/state/viewer-session.svelte';
	import type { WorkspaceLive } from '$lib/workspace/state/live.svelte';
	import { useAccountContext } from '$lib/auth/state/account-context.svelte';
	import { afterStartupPaint, recordStartup } from '$lib/data/startup/perf';
	import WorkspacePresentationReporter from '$lib/workspace/components/WorkspacePresentationReporter.svelte';
	import ContractCard from '$lib/contracts/components/ContractCard.svelte';
	import { getBuyerLinkCopyFeedback } from '$lib/buyer/state/copy-feedback.svelte';
	import type { BuyerLinkAuthority } from '$lib/buyer/card-actions';
	import Button from '$lib/ui/Button.svelte';
	import ContractGrid, { contractGridColumns } from './ContractGrid.svelte';
	import ContractsResultsLayout from './ContractsResultsLayout.svelte';
	import { useContractsSearch } from '../state/search.svelte';
	import { homePage, matchingHomeRows, type eligibleHomePreview } from '../home-page';
	let {
		live,
		preview,
		viewer
	}: {
		live: WorkspaceLive | undefined;
		preview: ReturnType<typeof eligibleHomePreview>;
		viewer: Viewer | undefined;
	} = $props();
	const owner = useAccountContext()!;
	const copies = getBuyerLinkCopyFeedback();
	const searchSession = useContractsSearch();
	const viewState = $derived(searchSession?.current);
	const search = $derived(viewState?.value ?? '');
	const query = $derived(viewState?.query ?? '');
	const requestedQuery = $derived(search.trim());
	const settled = $derived(requestedQuery === query);
	const contribution = $derived(live?.home);
	const role = $derived(viewer?.membership.role);
	const admin = $derived(role === 'admin');
	const canCreateContract = $derived(Boolean(live?.capabilities.createContract));
	const firstPage = $derived(homePage(live, preview, owner));
	const browsing = $derived(Boolean(contribution?.browsing));
	const browseCurrent = $derived(
		Boolean(
			live &&
			contribution &&
			browsing &&
			settled &&
			contribution.query === requestedQuery &&
			contribution.browse.current
		)
	);
	const liveCurrent = $derived(
		browsing
			? browseCurrent
			: Boolean(
					live && settled && requestedQuery === '' && live.lists.home.currentData !== undefined
				)
	);
	// Local matches are provisional. Only a current browse or unfiltered Home establishes emptiness.
	const current = $derived(
		browsing ? browseCurrent : settled && requestedQuery === '' && firstPage !== undefined
	);
	const list = $derived.by(() => {
		const error = Boolean(browsing ? contribution?.browse.error : live?.lists.home.error);
		const retrying = Boolean(browsing ? contribution?.browse.retrying : live?.lists.home.retrying);
		const rows = browseCurrent
			? contribution!.browse.results
			: matchingHomeRows(firstPage?.page ?? [], requestedQuery);
		const cards = contribution ? rows.filter((card) => !contribution.isDeleted(card._id)) : rows;
		const hasMore =
			current &&
			(browsing
				? contribution?.browse.status === 'CanLoadMore' ||
					contribution?.browse.status === 'LoadingMore'
				: !firstPage!.isDone);
		return {
			cards,
			query: requestedQuery,
			error,
			retrying,
			waiting: !current,
			empty: current && cards.length === 0 && !hasMore && !error,
			hasMore,
			loadingMore: browsing && contribution?.browse.status === 'LoadingMore',
			canLoadMore: Boolean(
				live &&
				hasMore &&
				!error &&
				!retrying &&
				(!browsing || contribution?.browse.status === 'CanLoadMore')
			),
			pending: !liveCurrent
		};
	});
	// Startup metadata has the same authorization witness as its card, independent of live delivery.
	const cardMetadataCurrent = $derived(
		current || Boolean(preview && firstPage === preview.snapshot.home?.contracts)
	);
	function previewCopyAuthority(card: SavedContractCard): BuyerLinkAuthority | undefined {
		const snapshot = preview?.snapshot;
		const generation = owner.transportGeneration;
		const current = () =>
			Boolean(
				snapshot &&
				preview?.snapshot === snapshot &&
				!contribution &&
				(!live ||
					(!live.lists.home.currentRejected &&
						live.lists.home.currentData === undefined &&
						!owner.hasWorkspaceRead('home', live.identity))) &&
				!navigating.to &&
				owner.transportGeneration === generation &&
				firstPage === snapshot.home?.contracts &&
				cardMetadataCurrent &&
				snapshot.home?.contracts.page.some(
					(row) =>
						row._id === card._id &&
						typeof row.buyerLinkToken === 'string' &&
						row.buyerLinkToken === card.buyerLinkToken
				)
			);
		if (!current()) return;
		return {
			current,
			copied: (created) => {
				if (current()) copies.show(created);
			},
			showError: (message) => {
				if (current()) copies.showError(message);
			}
		};
	}
	function retryList() {
		if (browsing) contribution?.browse.retry();
		else live?.lists.home.retry();
	}
	function onSearch(value: string) {
		if (viewState) viewState.value = value;
	}
	// Measurement supplies the live page window only; CSS owns card/control visibility.
	let gridWidth = $state<number>();
	let visibleRows = $state(
		untrack(() => (viewState?.viewQuery === query ? viewState.contractRows : 4))
	);
	const visibleLimit = $derived(
		gridWidth === undefined ? undefined : visibleRows * contractGridColumns(gridWidth)
	);
	const resultsLoading = $derived(
		!list.cards.length && !list.error && !list.retrying && list.waiting
	);
	let viewQuery = '';
	let previousView = untrack(() => viewState);
	$effect(() => {
		const session = viewState;
		if (session !== previousView || query !== viewQuery) {
			previousView = session;
			viewQuery = query;
			const rows = session?.viewQuery === query ? session.contractRows : 4;
			visibleRows = rows;
			if (session) {
				session.viewQuery = query;
				session.contractRows = rows;
			}
		}
	});
	function showMoreContracts() {
		visibleRows += 4;
		if (viewState) viewState.contractRows = visibleRows;
	}
	const observe: Action<HTMLElement, SavedContractCard> = (node, card) => {
		let observation: ReturnType<Action<HTMLElement, SavedContractCard>>;
		let attached: typeof contribution;
		const stop = $effect.root(() => {
			$effect(() => {
				const current = contribution;
				untrack(() => {
					attached = current;
					observation = current?.observe(node, card);
				});
				return () => {
					observation?.destroy?.();
					observation = undefined;
				};
			});
		});
		return {
			update(next) {
				card = next;
				if (attached === contribution) observation?.update?.(next);
			},
			destroy: stop
		};
	};
	$effect(() => {
		const current = contribution;
		const limit = visibleLimit;
		const pending = list.pending;
		untrack(() => current?.present(limit, pending));
	});
	$effect(() => {
		const current = contribution;
		const limit = visibleLimit;
		// Expansion also survives first measurement, contributor arrival and container resizing.
		if (
			settled &&
			visibleRows > 4 &&
			limit !== undefined &&
			limit > 24 &&
			!requestedQuery &&
			firstPage &&
			!firstPage.isDone
		)
			untrack(() => current?.showMore(limit));
	});
	const hasPage = $derived(list.cards.length > 0 || list.empty);
	const presentationRevision = $derived({
		live,
		contribution,
		query: requestedQuery,
		pending: list.pending,
		error: list.error,
		retrying: list.retrying
	});
	let recordedLocal = false;
	let recordedLive = false;
	$effect(() => {
		if (hasPage && !recordedLocal) {
			recordedLocal = true;
			recordStartup('contracts-local-cards-ready');
		}
		if (liveCurrent && !recordedLive) {
			recordedLive = true;
			recordStartup('contracts-first-live-page');
		}
	});
	$effect(() => {
		if (!hasPage) return;
		return afterStartupPaint(() => recordStartup('dashboard-painted'));
	});
	onMount(() => recordStartup('home-mounted'));
</script>

<WorkspacePresentationReporter
	outcome={hasPage ? 'success' : list.error ? 'error' : 'pending'}
	revision={presentationRevision}
/>

<ContractsResultsLayout {role} loading={resultsLoading}>
	{#snippet contracts()}
		<div class="@container" bind:clientWidth={gridWidth}>
			{#if (list.error || list.retrying) && list.cards.length}
				<p class="mb-3 text-xs text-ink-muted" role="status">
					We couldn’t refresh your contracts.
					<button
						type="button"
						class="cursor-pointer underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
						disabled={list.retrying}
						onclick={retryList}>{list.retrying ? 'Trying again…' : 'Try again'}</button
					>
				</p>
			{/if}
			{#if (list.error || list.retrying) && list.cards.length === 0}
				<div
					class="rounded-base border-hairline border-edge bg-surface px-5 py-9 text-center shadow-card"
					role="alert"
				>
					<p class="text-[13.5px] font-medium">We couldn’t load your contracts.</p>
					<Button variant="secondary" disabled={list.retrying} onclick={retryList} class="mt-4"
						>{list.retrying ? 'Trying again…' : 'Try again'}</Button
					>
				</div>
			{:else if list.empty}
				<div
					class="rounded-base border-hairline border-edge bg-surface px-5 py-9 text-center shadow-card"
					role="status"
				>
					{#if list.query}
						<h2 class="text-[13.5px] font-medium">No contracts found</h2>
						<p class="mt-2 text-[13px] text-ink-muted">No company names match “{list.query}”.</p>
						<button onclick={() => onSearch('')} class="mt-4 cursor-pointer text-[13px] underline"
							>Clear search</button
						>
					{:else}
						<h2 class="text-[13.5px] font-medium">No contracts yet</h2>
						<p class="mt-2 text-[13px] text-ink-muted">
							{#if canCreateContract}Click New contract to start your first contract.
							{:else}{admin
									? 'Finish setting up your template to create your first contract.'
									: 'An admin needs to finish setting up your company’s template before you can create your first contract.'}{/if}
						</p>
					{/if}
				</div>
			{:else if list.cards.length}
				<ContractGrid>
					{#each list.cards as contract, index (contract._id)}
						<ContractCard
							class={[
								index >= visibleRows && '@max-[600px]:hidden',
								index >= visibleRows * 2 && '@[600px]:@max-[900px]:hidden',
								index >= visibleRows * 3 && '@[900px]:@max-[1200px]:hidden',
								index >= visibleRows * 4 && '@[1200px]:@max-[1500px]:hidden',
								index >= visibleRows * 5 && '@[1500px]:@max-[1800px]:hidden',
								index >= visibleRows * 6 && '@[1800px]:hidden'
							]}
							status={contribution?.statusFor(contract._id)}
							{contract}
							metadataCurrent={cardMetadataCurrent}
							{observe}
							onWarm={() => contribution?.warm(contract._id)}
							onCool={() => contribution?.cool(contract._id)}
							actions={contribution?.cardActions}
							previewAuthority={() => previewCopyAuthority(contract)}
						/>
					{/each}
				</ContractGrid>
			{/if}
			{#if list.cards.length || list.hasMore}
				<Button
					variant="secondary"
					class={[
						'mt-3 w-full rounded-xl shadow-card',
						!list.hasMore && list.cards.length <= visibleRows && '@max-[600px]:hidden',
						!list.hasMore && list.cards.length <= visibleRows * 2 && '@[600px]:@max-[900px]:hidden',
						!list.hasMore &&
							list.cards.length <= visibleRows * 3 &&
							'@[900px]:@max-[1200px]:hidden',
						!list.hasMore &&
							list.cards.length <= visibleRows * 4 &&
							'@[1200px]:@max-[1500px]:hidden',
						!list.hasMore &&
							list.cards.length <= visibleRows * 5 &&
							'@[1500px]:@max-[1800px]:hidden',
						!list.hasMore && list.cards.length <= visibleRows * 6 && '@[1800px]:hidden'
					]}
					disabled={list.error || list.loadingMore || (!list.cards.length && !list.canLoadMore)}
					onclick={showMoreContracts}>{list.loadingMore ? 'Loading…' : 'Show more'}</Button
				>
			{/if}
		</div>
	{/snippet}
</ContractsResultsLayout>
