<script lang="ts">
	import TextInput from '$lib/ui/TextInput.svelte';
	import SkeletonBlock from '$lib/ui/SkeletonBlock.svelte';
	import { onDestroy, untrack } from 'svelte';
	import type { Id } from '../../../convex/_generated/dataModel';
	import InfoIcon from 'phosphor-svelte/lib/InfoIcon';
	import Tooltip from '$lib/ui/Tooltip.svelte';
	import {
		useHubSpotDeals,
		type DealPage,
		type DealEligibilityLease
	} from '$lib/integrations/state/hubspot-deals.svelte';
	import Button from '$lib/ui/Button.svelte';
	import { convexErrorMessage } from '$lib/data/convex-error';
	let {
		selected = $bindable<{ id: string; name: string } | null>(null),
		pending = $bindable(true),
		selectionEligible = $bindable(false),
		contractId,
		disabled = false,
		active = true,
		search = $bindable('')
	}: {
		selected?: { id: string; name: string } | null;
		pending?: boolean;
		selectionEligible?: boolean;
		contractId?: Id<'contracts'>;
		disabled?: boolean;
		active?: boolean;
		search?: string;
	} = $props();
	const resource = useHubSpotDeals();
	const connection = resource.connection;
	let result = $state.raw<{ owner: string; term: string; page: DealPage }>();
	let attempt = $state.raw<{
		owner: string;
		term: string;
		cursor?: string;
		busy: boolean;
		error: string | null;
	}>();
	const term = $derived(search.trim().slice(0, 200));
	const owner = $derived(active ? resource.identity : null);
	const displayOwner = $derived(resource.displayIdentity);
	const page = $derived(
		result?.owner === displayOwner && result.term === term
			? result.page
			: !term
				? resource.initialPage
				: undefined
	);
	const currentAttempt = $derived(
		attempt?.owner === owner && attempt?.term === term ? attempt : undefined
	);
	const fetching = $derived(Boolean(owner && (!currentAttempt || currentAttempt.busy)));
	const error = $derived(currentAttempt?.error ?? null);
	const candidates = $derived(
		[...new Map((page?.deals ?? []).map((deal) => [deal.id, deal])).values()].slice(
			0,
			term ? 3 : 12
		)
	);
	const dealIds = $derived([
		...new Set([...candidates.map((deal) => deal.id), ...(selected ? [selected.id] : [])])
	]);
	let eligibilityLease = $state.raw<{ key: string; lease: DealEligibilityLease }>();
	const eligibilityKey = $derived(JSON.stringify([owner, contractId ?? null, [...dealIds].sort()]));
	const eligibility = $derived(
		eligibilityLease?.key === eligibilityKey ? eligibilityLease.lease.read : undefined
	);
	$effect(() => {
		const key = eligibilityKey;
		const lease = owner
			? untrack(() => resource.retainEligibility(dealIds, contractId))
			: undefined;
		eligibilityLease = lease ? { key, lease } : undefined;
		return () => lease?.release();
	});
	const eligibilityReady = $derived(
		Boolean(
			owner &&
			!eligibility?.isLoading &&
			!eligibility?.error &&
			eligibility?.data &&
			eligibility?.data.requestIdentity === owner &&
			eligibility?.data.accountId === connection.data?.accountId &&
			eligibility?.data.installedAt === connection.data?.installedAt
		)
	);
	const eligibilityError = $derived(
		Boolean(owner && dealIds.length && (eligibility?.error || eligibility?.data === null))
	);
	const eligibilityLoading = $derived(
		Boolean(owner && dealIds.length && !eligibilityReady && !eligibilityError)
	);
	const linkedIds = $derived(new Set(eligibilityReady ? eligibility!.data!.linkedDealIds : []));
	const available = $derived(candidates.filter((deal) => !linkedIds.has(deal.id)));
	const candidateKey = $derived(
		JSON.stringify([displayOwner, term, candidates.map((deal) => deal.id)])
	);
	let displayed = $state.raw<{ key: string; ids: string[] }>();
	const deals = $derived(
		displayed?.key === candidateKey
			? candidates.filter((deal) => displayed!.ids.includes(deal.id))
			: candidates.slice(0, 3)
	);
	const remainingDeals = $derived(
		available.filter((deal) => !deals.some((displayed) => displayed.id === deal.id))
	);
	$effect(() => {
		const key = candidateKey;
		const values = candidates;
		const ready = eligibilityReady;
		const linked = linkedIds;
		const searching = Boolean(term);
		untrack(() => {
			const ids =
				displayed?.key === key ? displayed.ids : values.slice(0, 3).map((deal) => deal.id);
			const missing =
				ready && !searching ? Math.max(0, 3 - ids.filter((id) => !linked.has(id)).length) : 0;
			const next = [
				...ids,
				...values
					.filter((deal) => !ids.includes(deal.id) && !linked.has(deal.id))
					.slice(0, missing)
					.map((deal) => deal.id)
			];
			// Keep keyed targets through retries and live eligibility changes; append options below them.
			if (displayed?.key !== key || next.length !== ids.length) displayed = { key, ids: next };
		});
	});
	const hasMore = $derived(page?.hasMore ?? false);
	let generation = 0;
	let mounted = true;
	onDestroy(() => {
		mounted = false;
		generation++;
	});
	async function load(query: string, identity: string, force = false, cursor?: string) {
		const current = ++generation;
		attempt = { owner: identity, term: query, cursor, busy: true, error: null };
		try {
			const page = await resource.load(query, force, cursor);
			if (!mounted || current !== generation || resource.identity !== identity || !page) return;
			result = { owner: resource.displayIdentity!, term: query, page };
		} catch (cause) {
			if (mounted && current === generation && resource.identity === identity)
				attempt = {
					owner: identity,
					term: query,
					cursor,
					busy: false,
					error: convexErrorMessage(cause, 'We couldn’t load HubSpot deals. Try again.')
				};
		} finally {
			if (mounted && current === generation && attempt) attempt = { ...attempt, busy: false };
		}
	}
	$effect(() => {
		const query = term;
		const identity = owner;
		generation++;
		if (!identity) return;
		// Opening the picker and clearing search bypass the typing debounce.
		if (!query) {
			untrack(() => void load(query, identity));
			return;
		}
		const timer = setTimeout(() => void load(query, identity), 250);
		return () => clearTimeout(timer);
	});
	$effect(() => {
		void displayOwner;
		untrack(() => {
			if (!disabled) selected = null;
		});
	});
	$effect(() => {
		pending = fetching || eligibilityLoading;
		selectionEligible = Boolean(selected && eligibilityReady && !linkedIds.has(selected.id));
	});
	$effect(() => {
		// A frozen request may already have created the very ownership we are observing.
		if (!disabled && selected && eligibilityReady && linkedIds.has(selected.id)) selected = null;
	});
</script>

<div class="space-y-2">
	<label class="sr-only" for="hubspot-deal-search">HubSpot deal</label>
	{#if selected}
		<div
			class="flex items-center justify-between gap-3 rounded-button-lg border-hairline border-edge bg-surface p-3 text-[13px] shadow-control"
		>
			<span class="min-w-0 truncate" title={selected.name}>{selected.name}</span><Button
				variant="secondary"
				{disabled}
				onclick={() => (selected = null)}>Change</Button
			>
		</div>
	{:else}
		<TextInput
			id="hubspot-deal-search"
			type="search"
			placeholder="Search deals…"
			class="text-[13.5px]"
			bind:value={search}
			{disabled}
		/>
		<div
			class="rounded-base border-hairline border-edge bg-surface p-1 shadow-control"
			aria-label="HubSpot deals"
			aria-busy={fetching || eligibilityLoading}
		>
			{#if (fetching || eligibilityLoading) && !deals.length}
				<div aria-hidden="true">
					{#each [0, 1, 2] as row (row)}
						<div class="flex min-h-9 items-center px-3 py-2">
							<SkeletonBlock class="h-4 w-3/4" />
						</div>
					{/each}
				</div>
			{/if}
			{#each deals as deal (deal.id)}
				<div class="flex items-center gap-2 pr-2">
					<button
						type="button"
						class="block min-h-9 min-w-0 flex-1 cursor-pointer truncate rounded-button-lg px-3 py-2 text-left text-[13px] text-ink-secondary transition-colors not-disabled:hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-default disabled:text-ink-muted motion-reduce:transition-none"
						title={deal.name}
						disabled={disabled || !eligibilityReady || linkedIds.has(deal.id)}
						onclick={() => {
							if (!disabled && eligibilityReady && !linkedIds.has(deal.id)) selected = deal;
						}}>{deal.name}</button
					>
					{#if linkedIds.has(deal.id)}
						<Tooltip text="This deal is already linked to another contract." placement="bottom-end">
							{#snippet children()}
								<InfoIcon aria-hidden="true" class="size-4 text-ink-muted" />
							{/snippet}
						</Tooltip>
					{/if}
				</div>
			{/each}
			{#if owner && !fetching && !eligibilityLoading && !deals.length && !error && !eligibilityError}<p
					class="px-3 py-4 text-[13px] text-ink-muted"
				>
					{term
						? 'No deals found.'
						: hasMore
							? 'No unlinked deals in these results. Load more or search for a deal.'
							: 'No unlinked HubSpot deals available.'}
				</p>{/if}
		</div>
		{#if owner && !term && (remainingDeals.length || page?.nextCursor != null) && !error}
			<Button
				variant="secondary"
				disabled={disabled || fetching || eligibilityLoading}
				onclick={() => {
					// Reveal cached candidates before advancing the provider cursor.
					if (remainingDeals.length) {
						displayed = {
							key: candidateKey,
							ids: [...deals, ...remainingDeals.slice(0, 3)].map((deal) => deal.id)
						};
					} else if (owner && page?.nextCursor != null) {
						void load('', owner, false, page.nextCursor);
					}
				}}>Load more deals</Button
			>
		{/if}
		{#if !fetching && eligibilityReady && !error && (hasMore || (!term && remainingDeals.length))}<p
				class="text-xs text-ink-muted"
			>
				{term
					? `Showing ${deals.length} ${deals.length === 1 ? 'match' : 'matches'}. Refine your search to find another deal.`
					: `Showing ${deals.length} ${deals.length === 1 ? 'deal' : 'deals'}. Linked deals are unavailable. Load more or search to find another deal.`}
			</p>{/if}
	{/if}
	{#if eligibilityError}<p class="text-sm text-danger" role="alert">
			We couldn’t check which deals are already linked.
			<button type="button" class="underline" onclick={() => eligibility?.retry()}>Try again</button
			>
		</p>{/if}
	{#if error}<p class="text-sm text-danger" role="alert">
			{error}
			<button
				type="button"
				class="underline"
				onclick={() => {
					eligibility?.retry();
					if (owner) void load(term, owner, true, currentAttempt?.cursor);
				}}>Try again</button
			>
		</p>{/if}
</div>
{#if !displayOwner && (connection.error || connection.data)}<p class="mt-2 text-sm text-ink-muted">
		{connection.error
			? 'We couldn’t check HubSpot. Reconnect or reload to continue.'
			: 'Ask an admin to connect or reconnect HubSpot before choosing a deal.'}
	</p>{/if}
