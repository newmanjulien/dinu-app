<script lang="ts">
	import { formatCardDate } from '../card-date';
	import CopyBuyerLink from '$lib/buyer/components/CopyBuyerLink.svelte';
	import LinkActivity from '$lib/buyer/components/LinkActivity.svelte';
	import type { BuyerLinkActions, BuyerLinkAuthority } from '$lib/buyer/card-actions';
	import { workBlockMessage } from '$lib/contracts/work-policy';
	import type { ClassValue } from 'clsx';
	import Avatar from '$lib/ui/Avatar.svelte';
	import type { SaveStatus } from '$lib/contracts/state/editors.svelte';
	import type { SavedContractCard } from '$lib/contracts/card';
	import type { Action } from 'svelte/action';
	let {
		contract,
		class: className = '',
		metadataCurrent = true,
		status,
		observe,
		onWarm,
		onCool,
		actions,
		previewAuthority
	}: {
		contract: SavedContractCard;
		class?: ClassValue;
		metadataCurrent?: boolean;
		status?: SaveStatus;
		observe: Action<HTMLElement, SavedContractCard>;
		onWarm: () => void;
		onCool: () => void;
		actions?: BuyerLinkActions;
		previewAuthority?: () => BuyerLinkAuthority | undefined;
	} = $props();
	const unread = $derived(metadataCurrent && contract.hasUnreadComment);
	const buyerLinkToken = $derived(metadataCurrent ? contract.buyerLinkToken : undefined);
	const hasActivity = $derived(Boolean(buyerLinkToken));
	const reason = $derived.by(() => {
		const workBlock =
			contract.workBlock !== undefined
				? contract.workBlock
				: contract.hubspot?.availability === 'unavailable'
					? 'deal-unavailable'
					: null;
		return !buyerLinkToken && metadataCurrent && workBlock ? workBlockMessage(workBlock) : null;
	});
	const date = $derived(formatCardDate(contract._creationTime));
	let hovered = false;
	let focused = false;
</script>

<article
	use:observe={contract}
	class={[
		'relative flex min-w-0 flex-col rounded-xl border-hairline border-edge bg-surface shadow-card transition-colors hover:bg-field-hover',
		className
	]}
>
	<a
		href={`/contracts/${contract._id}`}
		data-contract-destination={contract._id}
		data-sveltekit-preload-data="off"
		onmouseenter={() => {
			hovered = true;
			onWarm();
		}}
		onfocus={() => {
			focused = true;
			onWarm();
		}}
		onmouseleave={() => {
			hovered = false;
			if (!focused) onCool();
		}}
		onblur={() => {
			focused = false;
			if (!hovered) onCool();
		}}
		class="flex flex-1 flex-col justify-between gap-1.5 rounded-xl py-[9px] pr-[76px] pl-[11px] outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-1 focus-visible:after:ring-accent"
		aria-label={`Open contract for ${contract.title}${unread ? '. Unread.' : ''}`}
	>
		<div class="flex min-w-0 items-center gap-2">
			<h2 class="min-w-0 truncate text-[13px] leading-5" title={`${contract.title} contract`}>
				{contract.title} contract
			</h2>
			<span
				aria-hidden={!unread}
				class={[
					'inline-flex shrink-0 items-center gap-1.5 rounded-full border-hairline border-edge bg-surface px-2 py-0.5 text-[11px] leading-4 text-ink',
					!unread && 'invisible'
				]}
			>
				<span aria-hidden="true" class="size-1.5 rounded-full bg-emerald-400"></span>
				Unread
			</span>
		</div>
		<div class="flex min-w-0 items-center gap-2 text-xs text-ink-muted">
			<Avatar
				name={contract.creator.name}
				avatarUrl={contract.creator.avatarUrl}
				class="size-5"
				decorative
			/>
			<p class="min-w-0 truncate" title={`Created by ${contract.creator.name}`}>
				Created by {contract.creator.name}
			</p>
		</div>
		{#if status}<p class="text-xs text-ink-muted" role="status">{status}</p>{/if}
		<p class="text-xs text-ink-muted">
			Created <time datetime={new Date(contract._creationTime).toISOString()}>{date}</time>
		</p>
	</a>
	<div class="absolute top-[9px] right-[11px] z-10 inline-flex items-center gap-1">
		<CopyBuyerLink id={contract._id} token={buyerLinkToken} {actions} {previewAuthority} {reason} />
		{#if hasActivity}
			<LinkActivity id={contract._id} {actions} />
		{/if}
	</div>
</article>
