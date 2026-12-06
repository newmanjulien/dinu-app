<script lang="ts">
	import { onDestroy, onMount, tick, untrack, type Snippet } from 'svelte';
	import { navigating, page } from '$app/state';
	import AppHeader from '$lib/workspace/components/chrome/AppHeader.svelte';
	import AppStatus from '$lib/workspace/components/chrome/AppStatus.svelte';
	import WorkspaceStatus from '$lib/workspace/components/chrome/WorkspaceStatus.svelte';
	import { setHeaderContent } from '$lib/workspace/state/chrome/header-content.svelte';
	import { setBuyerLinkCopyFeedback } from '$lib/buyer/state/copy-feedback.svelte';
	import { InteractionController, setInteractionController } from '$lib/ui/interactions';
	import { VIDEO_ORIGIN, setVideoPreconnect } from '$lib/ui/video.svelte';
	import { useViewerSession } from '../state/viewer-session.svelte';
	import { useAccountContext } from '../../auth/state/account-context.svelte';
	import { setWorkspacePresentation } from '../state/presentation.svelte';
	import { afterStartupPaint } from '../../data/startup/perf';
	let { children }: { children: Snippet } = $props();
	const session = useViewerSession();
	const owner = useAccountContext()!;
	const header = setHeaderContent();
	const copies = setBuyerLinkCopyFeedback();
	const video = setVideoPreconnect();
	const interactions = setInteractionController(new InteractionController());
	const presentation = setWorkspacePresentation(
		() =>
			JSON.stringify([
				page.route.id,
				page.url.pathname,
				page.url.search,
				session.preparedSessionId ?? owner.initialAttempt?.sessionId,
				session.transportGeneration
			]),
		() => Boolean(navigating.to)
	);
	$effect(() => {
		const ticket = presentation.current;
		if (navigating.to || !presentation.isCurrent(ticket) || ticket.outcome === 'pending') return;
		let cancelled = false;
		let cancelPaint: (() => void) | undefined;
		void tick().then(() => {
			if (cancelled) return;
			cancelPaint = afterStartupPaint(() => {
				if (!cancelled && !navigating.to && presentation.isCurrent(ticket))
					presentation.painted = ticket;
			});
		});
		return () => {
			cancelled = true;
			cancelPaint?.();
			if (untrack(() => presentation.painted) === ticket) presentation.painted = undefined;
		};
	});
	$effect(() => {
		void owner.startupWithdrawal;
		void owner.rejected;
		void session.preparedSessionId;
		void session.transportGeneration;
		void owner.acceptedLive;
		untrack(() => copies.clear());
	});
	onMount(() => interactions.mount());
	onDestroy(() => copies.destroy());
	const live = $derived(owner.workspace);
</script>

<svelte:head>
	{#if video.active}<link rel="preconnect" href={VIDEO_ORIGIN} />{/if}
</svelte:head>

<AppHeader>
	{#snippet notice()}
		{#if live}
			<div class="contents" inert={!live.capabilities.navigate}>
				{#if live.chrome?.notice}{@render live.chrome.notice()}{/if}
				{#if header.notice}{@render header.notice()}{/if}
			</div>
		{/if}
	{/snippet}
	{#if live?.chrome?.status}
		<div class="contents" inert={!live.capabilities.navigate}>{@render live.chrome.status()}</div>
	{:else}
		<WorkspaceStatus announcement={copies.notice}>
			{#if copies.notice}
				<AppStatus
					notice={{ message: copies.notice.message, urgent: copies.notice.kind === 'error' }}
				/>
			{/if}
		</WorkspaceStatus>
	{/if}
</AppHeader>
{@render children()}
