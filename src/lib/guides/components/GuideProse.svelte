<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { GuideBlock, GuideInline } from '$lib/guides';
	import placeholderPoster from '$lib/ui/support-video-placeholder.svg?no-inline';
	import VideoFacade from '$lib/ui/VideoFacade.svelte';
	import GuideInlineNodes from './GuideInlineNodes.svelte';
	import LinkSimpleIcon from 'phosphor-svelte/lib/LinkSimpleIcon';
	import CheckIcon from 'phosphor-svelte/lib/CheckIcon';

	let {
		blocks,
		interactive = true
	}: {
		blocks: readonly GuideBlock[];
		interactive?: boolean;
	} = $props();

	let copiedHeadingId = $state<string | null>(null);
	let copyTimer: number | null = null;

	onDestroy(() => {
		if (copyTimer !== null) window.clearTimeout(copyTimer);
	});

	async function copySectionLink(event: MouseEvent, id: string) {
		event.preventDefault();
		const url = new URL(window.location.href);
		url.hash = id;
		window.history.replaceState(window.history.state, '', url);
		try {
			await navigator.clipboard.writeText(url.toString());
			copiedHeadingId = id;
			if (copyTimer !== null) window.clearTimeout(copyTimer);
			copyTimer = window.setTimeout(() => {
				copiedHeadingId = null;
				copyTimer = null;
			}, 1800);
		} catch {
			// Keep hash updated if clipboard access is unavailable.
		}
	}
</script>

{#snippet headingAnchor(id: string, children: readonly GuideInline[])}
	{@const isCopied = copiedHeadingId === id}
	<a
		href={`#${id}`}
		onclick={(event) => copySectionLink(event, id)}
		title="Copy link to section"
		class="group relative inline-flex items-center gap-1.5 rounded-button-sm text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent md:-ml-7 md:pl-7"
	>
		<span
			aria-hidden="true"
			class="pointer-events-none hidden size-5 items-center justify-center text-ink-muted opacity-0 transition-opacity duration-200 ease-out group-hover:opacity-100 group-focus-visible:opacity-100 md:absolute md:top-1/2 md:left-0 md:flex md:-translate-y-1/2"
			class:opacity-100={isCopied}
		>
			{#if isCopied}
				<CheckIcon class="size-3.5 text-success" weight="bold" />
			{:else}
				<LinkSimpleIcon class="size-3.5" />
			{/if}
		</span>
		<GuideInlineNodes nodes={children} />
		{#if isCopied}
			<CheckIcon
				class="size-3.5 shrink-0 text-success md:hidden"
				weight="bold"
				aria-hidden="true"
			/>
		{/if}
	</a>
{/snippet}

<div class="min-w-0 text-[14px] leading-[1.55] font-[360] text-ink-secondary">
	<output class="sr-only">{copiedHeadingId ? 'Section link copied to clipboard' : ''}</output>

	{#each blocks as block, index (index)}
		{#if block.kind === 'heading'}
			{#if block.depth === 2}
				<h2
					id={block.id}
					class="mt-8 mb-2.5 w-fit scroll-mt-[calc(var(--app-header-height)+1.5rem)] text-[16px] leading-6 font-[460] tracking-[-0.01em] text-ink first:mt-0"
				>
					{@render headingAnchor(block.id, block.children)}
				</h2>
			{:else}
				<h3
					id={block.id}
					class="mt-6 mb-2 w-fit scroll-mt-[calc(var(--app-header-height)+1.5rem)] text-[14.5px] leading-5.5 font-[460] text-ink first:mt-0"
				>
					{@render headingAnchor(block.id, block.children)}
				</h3>
			{/if}
		{:else if block.kind === 'paragraph'}
			<p class="my-3.5 text-pretty first:mt-0 last:mb-0">
				<GuideInlineNodes nodes={block.children} />
			</p>
		{:else if block.kind === 'figure'}
			<figure
				class={block.wide
					? 'my-8 lg:-mx-12 lg:max-w-[calc(100%+6rem)] xl:-mx-6 xl:max-w-[calc(100%+3rem)] 2xl:-mx-16 2xl:max-w-[calc(100%+8rem)]'
					: 'my-8'}
			>
				<div
					class="overflow-hidden rounded-2xl border-hairline border-line bg-surface shadow-control"
				>
					<img src={block.src} alt={block.alt} loading="lazy" decoding="async" class="w-full" />
				</div>
			</figure>
		{:else if block.kind === 'video'}
			<figure
				class={block.wide
					? 'my-8 lg:-mx-12 lg:max-w-[calc(100%+6rem)] xl:-mx-6 xl:max-w-[calc(100%+3rem)] 2xl:-mx-16 2xl:max-w-[calc(100%+8rem)]'
					: 'my-8'}
			>
				<VideoFacade
					video={{
						id: block.id,
						title: block.title,
						poster: block.poster ?? placeholderPoster
					}}
					{interactive}
					fetchPriority="auto"
				/>
			</figure>
		{:else if block.kind === 'divider'}
			<hr class="my-10 border-t-[length:var(--surface-border-width)] border-line" />
		{/if}
	{/each}
</div>
