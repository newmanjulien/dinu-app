<script lang="ts">
	import { getInteractionController, getInteractionOwner, type CloseReason } from './interactions';
	let {
		active,
		trigger,
		reference = trigger,
		preserveSelection = false,
		dismissOnFocus = false,
		failed,
		retrying,
		reloadRecommended,
		label,
		onClose,
		onRetry,
		element = $bindable()
	}: {
		active: boolean;
		trigger?: HTMLElement;
		reference?: Element;
		preserveSelection?: boolean;
		dismissOnFocus?: boolean;
		failed: boolean;
		retrying: boolean;
		reloadRecommended: boolean;
		label: string;
		onClose: (reason: CloseReason) => void;
		onRetry: () => void;
		element?: HTMLDivElement | null;
	} = $props();
	const controller = getInteractionController();
	const owner = getInteractionOwner();
	const id = Symbol('pending-interaction');
	$effect(() => {
		if (!active) return;
		const anchor = reference;
		if (anchor && !anchor.isConnected) {
			onClose('anchor-removal');
			return;
		}
		const release = controller.register({
			id,
			owner,
			kind: 'surface',
			dismissOnFocus,
			elements: () => [trigger, element ?? undefined],
			close: (reason) => {
				onClose(reason);
				if ((reason === 'escape' || reason === 'activation') && trigger?.isConnected)
					trigger.focus({ preventScroll: true });
			}
		});
		let observer: MutationObserver | undefined;
		if (anchor) {
			observer = new MutationObserver(() => {
				if (!anchor.isConnected) onClose('anchor-removal');
			});
			observer.observe(anchor.ownerDocument.documentElement, { childList: true, subtree: true });
		}
		return () => {
			observer?.disconnect();
			release();
		};
	});
</script>

{#if active}
	<div
		bind:this={element}
		role={failed || retrying ? 'alert' : 'status'}
		class={failed || retrying
			? 'fixed right-6 bottom-6 z-50 flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2 text-xs text-danger shadow-card'
			: 'sr-only'}
	>
		{#if failed || retrying}
			<span>{retrying ? `Opening ${label.toLowerCase()}` : `${label} is unavailable.`}</span>
			{#if reloadRecommended && !retrying}
				<button
					type="button"
					class="cursor-pointer underline"
					onpointerdown={(event) => {
						if (preserveSelection) event.preventDefault();
					}}
					onclick={() => window.location.reload()}>Reload page</button
				>
			{:else}
				<button
					type="button"
					class="cursor-pointer underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
					disabled={retrying}
					onpointerdown={(event) => {
						if (preserveSelection) event.preventDefault();
					}}
					onclick={onRetry}>{retrying ? 'Trying again…' : 'Retry'}</button
				>
			{/if}
		{:else}
			Opening {label.toLowerCase()}
		{/if}
	</div>
{/if}
