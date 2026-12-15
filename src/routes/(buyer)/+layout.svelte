<script lang="ts">
	import { onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { BuyerActivity } from '$lib/buyer/state/activity.svelte';
	import { page } from '$app/state';
	import AnonymousProvider from '$lib/buyer/components/AnonymousProvider.svelte';
	import BuyerShell from '$lib/buyer/components/BuyerShell.svelte';
	import Button from '$lib/ui/Button.svelte';
	let { children, data } = $props();
	const activity = new BuyerActivity();
	onMount(() => activity.mount());
</script>

{#if data.resolvedRouteTitle.kind !== 'current'}
	<main class="mx-auto max-w-md px-6 py-16 text-center">
		<h1 class="text-lg font-medium">{data.resolvedRouteTitle.title}</h1>
		<p class="mt-3 text-sm text-ink-muted">
			{data.resolvedRouteTitle.kind === 'unavailable'
				? 'Check the link or ask for the latest one.'
				: 'Please try again to open this contract.'}
		</p>
		<Button variant="secondary" class="mt-5" onclick={() => void invalidateAll()}>Try again</Button>
	</main>
{:else}
	<AnonymousProvider
		>{#key page.params.token}<BuyerShell
				token={page.params.token!}
				{activity}
				initialPageContext={data.resolvedRouteTitle.context}
				buyerOpening={data.buyerOpening}
				buyerDiscussions={data.buyerDiscussions}
				hasAccountSession={data.hasAccountSession}>{@render children()}</BuyerShell
			>{/key}</AnonymousProvider
	>
{/if}
