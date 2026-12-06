<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import type { BuyerLinkController } from '../state/links.svelte';
	import type { BuyerLinkActions, BuyerLinkAuthority } from '../card-actions';
	import { buyerPath } from '../urls';
	import type { Id } from '../../../convex/_generated/dataModel';
	import Tooltip from '$lib/ui/Tooltip.svelte';
	let {
		id,
		token,
		actions,
		previewAuthority,
		disabled = false,
		reason = null
	}: {
		id: Id<'contracts'>;
		token?: string | null;
		actions?: BuyerLinkActions;
		previewAuthority?: () => BuyerLinkAuthority | undefined;
		disabled?: boolean;
		reason?: string | null;
	} = $props();
	let alive = true;
	let revision = 0;
	let links = $state.raw<BuyerLinkController>();
	let controllerCurrent: (() => boolean) | undefined;
	let operation = $state.raw<{ current: () => boolean }>();
	let copying = $state<string | null>(null);
	let trigger = $state<HTMLButtonElement | null>();
	const busy = $derived(copying ?? links?.busy ?? null);
	function capture() {
		// An attached live contribution never falls back to preview action authority.
		return actions
			? actions.capture()
			: typeof token === 'string'
				? previewAuthority?.()
				: undefined;
	}
	function retireController() {
		links?.destroy();
		links = undefined;
		controllerCurrent = undefined;
	}
	$effect(() => {
		if (operation && !operation.current()) {
			untrack(() => {
				revision += 1;
				operation = undefined;
				copying = null;
			});
		}
		if (links && controllerCurrent && !controllerCurrent()) untrack(retireController);
	});
	onDestroy(() => {
		alive = false;
		revision += 1;
		retireController();
	});
	async function copy() {
		if (disabled || reason || busy) return;
		const authority = capture();
		if (!authority?.current()) return;
		const operationId = ++revision;
		const capturedId = id;
		const capturedToken = token;
		const capturedActions = actions;
		const lifetimeCurrent = () =>
			alive && id === capturedId && actions === capturedActions && authority.current();
		// First-link publication can arrive before its action response; the controller checks
		// the returned token against current metadata. Direct existing-token copies stay exact.
		const current = () =>
			revision === operationId &&
			lifetimeCurrent() &&
			(typeof capturedToken !== 'string' || token === capturedToken);
		operation = { current };
		try {
			if (typeof capturedToken === 'string') {
				copying = 'Copying link…';
				if (!current()) return;
				await navigator.clipboard.writeText(`${location.origin}${buyerPath(capturedToken)}`);
				if (current()) authority.copied(false);
			} else if (capturedActions) {
				if (controllerCurrent && !controllerCurrent()) retireController();
				if (!links) {
					links = capturedActions.createController(
						capturedId,
						() => token,
						authority,
						lifetimeCurrent
					);
					if (links) controllerCurrent = lifetimeCurrent;
				}
				await links?.copy(current);
				if (current() && links?.error) authority.showError(links.error);
			}
		} catch {
			if (current()) authority.showError('Couldn’t copy the link. Try again.');
		} finally {
			if (revision === operationId) {
				copying = null;
				operation = undefined;
			}
		}
	}
</script>

<Tooltip
	text={reason ?? busy ?? 'Copy and send to buyer'}
	trigger={trigger ?? undefined}
	standalone={false}
>
	{#snippet children(descriptionId)}
		<button
			bind:this={trigger}
			type="button"
			class="group/buyer-link inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-field-hover hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-default disabled:text-ink-muted disabled:hover:bg-transparent aria-disabled:cursor-default aria-disabled:text-ink-muted aria-disabled:hover:bg-transparent"
			aria-label="Copy buyer link"
			aria-busy={Boolean(busy)}
			disabled={disabled || !capture() || Boolean(busy)}
			aria-disabled={Boolean(reason)}
			aria-describedby={descriptionId}
			onclick={() => void copy()}
		>
			{#if busy}
				<svg
					class="size-[13px] shrink-0 motion-safe:animate-spin"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					aria-hidden="true"
				>
					<circle class="opacity-25" cx="12" cy="12" r="9" />
					<path stroke-linecap="round" d="M12 3a9 9 0 0 1 9 9" />
				</svg>
			{:else}
				<svg
					class="size-[13px] shrink-0 motion-safe:group-hover/buyer-link:animate-[buyer-link-rock_600ms_ease-in-out] motion-safe:group-focus-visible/buyer-link:animate-[buyer-link-rock_600ms_ease-in-out]"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.75"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
					<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
				</svg>
			{/if}
		</button>
	{/snippet}
</Tooltip>
<span class="sr-only" aria-live="polite">{busy}</span>

<style>
	@keyframes -global-buyer-link-rock {
		0%,
		100% {
			transform: rotate(0);
		}
		30% {
			transform: rotate(-10deg);
		}
		65% {
			transform: rotate(7deg);
		}
	}
</style>
