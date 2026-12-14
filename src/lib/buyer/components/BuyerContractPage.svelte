<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import BuyerDocumentFrame from './BuyerDocumentFrame.svelte';
	import {
		getBuyerSession,
		loadBuyerDocumentHost,
		type BuyerHostComponent
	} from '../state/buyer-session.svelte';
	import BuyerDownloadFeedback from './BuyerDownloadFeedback.svelte';
	import BuyerUtilityRail from './BuyerUtilityRail.svelte';
	import { afterPaint } from '$lib/document/runtime/scheduler';
	import { recordDocumentLoadingMilestone } from '$lib/document/runtime/render-perf';

	let { host }: { host?: BuyerHostComponent } = $props();
	const session = getBuyerSession();
	const contract = session.document;
	let target: HTMLDivElement;
	let loadedHost = $state.raw<BuyerHostComponent>();
	const Host = $derived(host ?? loadedHost);
	let helpPresented = $state(false);

	$effect(() => {
		if (host) return;
		if (!contract.allowed) {
			loadedHost = undefined;
			return;
		}
		if (loadedHost || contract.error) return;
		let active = true;
		const generation = contract.generation;
		void loadBuyerDocumentHost()
			.then((component) => {
				if (active && contract.allowed && contract.generation === generation && !contract.error) {
					loadedHost = component;
				}
			})
			.catch(() => {
				if (active && contract.allowed && contract.generation === generation && !contract.error) {
					contract.fail(generation, 'code');
				}
			});
		return () => {
			active = false;
		};
	});

	$effect(() => {
		if (!contract.help.admitted) {
			helpPresented = false;
			return;
		}
		if (helpPresented || !contract.headerPresented) return;
		if (!contract.help.open) {
			helpPresented = true;
			recordDocumentLoadingMilestone('help-document-admitted', {
				opening: contract.help.loadingOpening
			});
			return;
		}
		// Give automatic Help a paint opportunity before constructing document pages.
		const lifetime = new AbortController();
		void afterPaint(lifetime.signal)
			.then(() => {
				if (contract.allowed && contract.headerPresented && contract.help.admitted) {
					helpPresented = true;
					recordDocumentLoadingMilestone('help-document-admitted', {
						opening: contract.help.loadingOpening
					});
				}
			})
			.catch(() => {});
		return () => lifetime.abort();
	});

	onMount(() => contract.attachForeground(() => Boolean(target?.isConnected)));
</script>

<BuyerUtilityRail />
<BuyerDownloadFeedback />
{#if contract.error}
	<p role="alert" class="p-12 text-center text-sm">
		{contract.error} <button class="underline" onclick={() => contract.retry()}>Retry</button>
	</p>
{:else if !contract.mountReady || !Host || !helpPresented}
	<BuyerDocumentFrame loading />
{/if}
<div bind:this={target}>
	{#key contract.generation}
		{@const generation = contract.generation}
		<svelte:boundary onerror={() => untrack(() => contract.fail(generation, 'construction'))}>
			{#if contract.allowed && helpPresented && contract.mountReady && Host && contract.content}
				<Host {contract} />
			{/if}
			{#snippet failed()}
				{#if !contract.error}
					<p role="alert" class="p-12 text-center text-sm">
						We couldn’t display this contract.
						<button class="underline" onclick={() => contract.retry()}>Retry</button>
					</p>
				{/if}
			{/snippet}
		</svelte:boundary>
	{/key}
</div>
