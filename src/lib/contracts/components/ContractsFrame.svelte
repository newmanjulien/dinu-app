<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import { navigating, page } from '$app/state';
	import { useAccountContext } from '$lib/auth/state/account-context.svelte';
	import { useStartupPreview } from '$lib/data/startup/data';
	import { getInteractionController } from '$lib/ui/interactions';
	import CompanySetupPrompt from '$lib/workspace/components/company-setup/CompanySetupPrompt.svelte';
	import { companySetupProgress } from '$lib/workspace/company-setup/setup-progress';
	import SearchField from '$lib/ui/SearchField.svelte';
	import Button from '$lib/ui/Button.svelte';
	import PlusIcon from 'phosphor-svelte/lib/PlusIcon';
	import Contracts from './Contracts.svelte';
	import { useContractsSearch } from '../state/search.svelte';
	import { eligibleHomePreview } from '../home-page';
	let { active = false, children }: { active?: boolean; children: Snippet } = $props();
	const owner = useAccountContext()!;
	const startup = useStartupPreview();
	const contractsSearch = useContractsSearch()!;
	const searchState = $derived(contractsSearch.current);
	const interactions = getInteractionController();
	let searchInput = $state<HTMLInputElement | null>();
	function updateSearch(value: string) {
		if (searchState) searchState.value = value;
	}
	function submitSearch(event: KeyboardEvent) {
		if (event.key === 'Enter' && !event.isComposing && searchState)
			searchState.query = searchState.value.trim();
	}
	function handleTyping(event: KeyboardEvent) {
		if (
			!active ||
			navigating.to ||
			!searchState ||
			!searchInput?.isConnected ||
			event.defaultPrevented ||
			event.isComposing ||
			event.ctrlKey ||
			event.metaKey ||
			event.altKey ||
			event.key.length !== 1 ||
			event.key === ' '
		)
			return;
		const target = event.target;
		if (
			target instanceof HTMLElement &&
			(target.isContentEditable ||
				target.closest(
					'input, textarea, select, [role="textbox"], [role="combobox"], [role="listbox"], [role="menu"]'
				))
		)
			return;
		event.preventDefault();
		searchInput.value = (searchInput.value + event.key).slice(0, searchInput.maxLength);
		searchInput.focus({ preventScroll: true });
		searchInput.dispatchEvent(new Event('input', { bubbles: true }));
	}
	onMount(() => interactions.shortcut(handleTyping));
	const currentLive = $derived(owner.workspace);
	const available = $derived(
		Boolean(
			currentLive?.admitted &&
			!currentLive.blocked &&
			!currentLive.closing &&
			!currentLive.error &&
			!currentLive.viewer.company.deletion
		)
	);
	const live = $derived(available ? currentLive : undefined);
	const preview = $derived.by(() => {
		if (owner.rejected || (currentLive && !available)) return null;
		const value = eligibleHomePreview(startup());
		const account = owner.account;
		if (
			account !== undefined &&
			(!account ||
				account.needsInitialization ||
				!account.membership ||
				!account.company ||
				account.company.deletion ||
				account.profile.id !== value?.viewer.profile.id ||
				account.membership.id !== value?.viewer.membership.id ||
				account.company.id !== value?.viewer.company.id)
		)
			return null;
		return value;
	});
	const viewer = $derived(live?.viewer ?? preview?.viewer);
	const progress = $derived(companySetupProgress(live, preview?.snapshot, owner));
</script>

<!-- Keep admission in one position while route presentation changes around it. -->
<div
	role={active ? 'main' : undefined}
	class={active
		? 'contracts min-h-[calc(100dvh-var(--app-header-height))] bg-page px-4 py-4 sm:px-6 md:px-8 md:py-5'
		: undefined}
>
	<div class={active ? 'mx-auto max-w-[1800px]' : undefined}>
		{#if active}
			<h1 class="sr-only">Contracts</h1>
			<div class="mb-6 flex items-center gap-2">
				<SearchField
					bind:element={searchInput}
					bind:value={() => searchState?.value ?? '', updateSearch}
					onkeydown={submitSearch}
					label="Search contracts"
					placeholder="Search by name of company"
					maxlength={200}
				/>
				{#if live?.home}
					{@render live.home.creationButton()}
				{:else}
					<Button disabled><PlusIcon class="size-[15px]" aria-hidden="true" />New contract</Button>
				{/if}
			</div>
			{#if viewer}
				<CompanySetupPrompt
					{viewer}
					{progress}
					complete={live?.setup.complete}
					busy={live?.home?.setupBusy}
					onCreateLink={live?.home?.canCreateSetupLink ? live.home.createSetupLink : undefined}
				/>
			{:else if page.data.layoutHints?.setupIncomplete && !owner.rejected}
				<p class="mb-5 text-[13.5px] opacity-0 select-none" aria-hidden="true">&nbsp;</p>
			{/if}
			{#if live?.setup.error || live?.setup.retrying}
				<p class="mb-5 text-xs text-ink-muted" role="alert">
					We couldn’t check company setup.
					<button
						type="button"
						class="cursor-pointer underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
						disabled={live.setup.retrying}
						onclick={live.setup.retry}>{live.setup.retrying ? 'Trying again…' : 'Try again'}</button
					>
				</p>
			{/if}
			<Contracts {live} {preview} {viewer} />
		{/if}
		{@render children()}
	</div>
</div>
