<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { useConvexClient } from 'convex-svelte';
	import type { Id } from '../../../convex/_generated/dataModel';
	import { useViewer } from '$lib/workspace/state/viewer-session.svelte';
	import { getContractStore } from '$lib/contracts/state/contract-store.svelte';
	import type { ContractBuyerLink } from '$lib/contracts/saved';
	import DocumentBottomBar from '$lib/document/components/layout/DocumentBottomBar.svelte';
	import SegmentedToggle, {
		type SegmentedToggleOption
	} from '$lib/document/components/tools/SegmentedToggle.svelte';
	import { BuyerLinkController } from '../state/links.svelte';
	import { getBuyerLinkCopyFeedback } from '../state/copy-feedback.svelte';
	import Button from '$lib/ui/Button.svelte';
	import LinkIcon from 'phosphor-svelte/lib/LinkIcon';
	import CircleNotchIcon from 'phosphor-svelte/lib/CircleNotchIcon';

	let {
		id,
		buyerLink,
		hasUnreadComment = false,
		mode = 'negotiate',
		onModeChange,
		onPreloadComments,
		disabled = false
	}: {
		id: Id<'contracts'>;
		buyerLink: ContractBuyerLink | null | undefined;
		hasUnreadComment?: boolean;
		mode?: 'negotiate' | 'comments';
		onModeChange?: (mode: 'negotiate' | 'comments') => void;
		onPreloadComments?: () => void;
		disabled?: boolean;
	} = $props();

	const membershipId = useViewer()().membership.id;
	const contractId = untrack(() => id);
	const links = new BuyerLinkController(
		useConvexClient(),
		getContractStore(),
		membershipId,
		contractId,
		getBuyerLinkCopyFeedback().show,
		() => (buyerLink === undefined ? undefined : (buyerLink?.token ?? null))
	);

	let errorTimer: ReturnType<typeof setTimeout> | undefined;
	async function runLink(action: () => Promise<void>) {
		clearTimeout(errorTimer);
		await action();
		if (links.error) errorTimer = setTimeout(() => (links.error = null), 5000);
	}

	const modeOptions = $derived<SegmentedToggleOption<'negotiate' | 'comments'>[]>([
		{ value: 'negotiate', label: 'Negotiate' },
		{
			value: 'comments',
			label: 'Comments',
			dot: hasUnreadComment ? { tone: 'emerald', srLabel: ' (unread)' } : undefined,
			onPreload: onPreloadComments
		}
	]);

	onDestroy(() => {
		clearTimeout(errorTimer);
		links.destroy();
	});
</script>

<DocumentBottomBar label="Buyer link">
	{#if buyerLink}
		<div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
			<SegmentedToggle
				label="Contract view"
				value={mode}
				options={modeOptions}
				onChange={onModeChange}
			/>
			{#if links.error}
				<p role="alert" class="min-w-0 text-[13px] text-danger">{links.error}</p>
			{/if}
		</div>
	{:else}
		<p
			role={links.error ? 'alert' : undefined}
			class={`min-w-0 flex-1 basis-72 text-[13.5px] ${links.error ? 'text-danger' : 'text-ink-muted'}`}
		>
			{#if links.error}{links.error}
			{:else if buyerLink === null}Create a link to share this contract with the buyer.
			{/if}
		</p>
	{/if}
	<div class="flex items-center gap-2" data-buyer-link-actions>
		<Button
			variant="secondary"
			disabled={(!buyerLink && disabled) || Boolean(links.busy) || buyerLink === undefined}
			onclick={() => void runLink(() => links.copy())}
		>
			{#if links.busy}<CircleNotchIcon
					class="size-[15px] shrink-0 animate-spin"
					aria-hidden="true"
				/>{:else}<LinkIcon class="size-[15px] shrink-0" aria-hidden="true" />{/if}
			<span class="inline-grid place-items-center">
				<span aria-hidden="true" class="invisible col-start-1 row-start-1">Create link</span>
				<span class="col-start-1 row-start-1">{buyerLink ? 'Copy link' : 'Create link'}</span>
			</span>
			{#if links.busy}<span class="sr-only" role="status">{links.busy}</span>{/if}
		</Button>
	</div>
</DocumentBottomBar>
