<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import type { GuideDocument } from '$lib/guides/index';
	import { GuideTocController } from '$lib/guides/toc.svelte';
	import GuideHeroVisual from '$lib/guides/components/GuideHeroVisual.svelte';
	import GuideToc from '$lib/guides/components/GuideToc.svelte';
	import GuideTocDrawer from '$lib/guides/components/GuideTocDrawer.svelte';
	import GuideProse from '$lib/guides/components/GuideProse.svelte';

	let {
		guide,
		interactive = true
	}: {
		guide: GuideDocument;
		interactive?: boolean;
	} = $props();

	const toc = new GuideTocController(untrack(() => guide.toc));
	let bottomSentinel = $state<HTMLDivElement>();

	$effect(() => {
		if (!interactive) return;
		const cleanup = toc.observe(guide.toc, bottomSentinel ?? null);
		return cleanup;
	});

	onDestroy(() => {
		toc.destroy();
	});
</script>

<main inert={!interactive} class="min-h-[calc(100dvh-var(--app-header-height))] bg-page text-ink">
	<!-- Centered title + 16:10 hero -->
	<div class="mx-auto flex max-w-[936px] flex-col gap-8 px-6 py-8 sm:gap-12 md:py-14">
		<div class="flex flex-col items-center text-center">
			<h1
				class="max-w-[24ch] text-[22px] leading-[1.2] font-[450] tracking-[-0.02em] text-pretty text-ink sm:text-[26px] lg:text-[30px]"
			>
				{guide.title}
			</h1>
		</div>

		<GuideHeroVisual {guide} variant="hero" />
	</div>

	<!-- Mobile TOC drawer trigger -->
	<GuideTocDrawer items={guide.toc} controller={toc} {interactive} />

	<!-- 3-column symmetric reading frame -->
	<div class="pt-6 pb-20 xl:py-16">
		<div
			class="mx-auto grid max-w-[1364px] grid-cols-1 px-6 xl:grid-cols-[18rem_1fr_18rem] xl:gap-20"
		>
			<GuideToc items={guide.toc} controller={toc} {interactive} />

			<article
				class="flex min-w-0 flex-col md:mx-auto md:w-full md:max-w-[36.25rem] xl:col-start-2 xl:row-start-1"
			>
				<GuideProse blocks={guide.blocks} {interactive} />
			</article>

			<div class="hidden xl:block" aria-hidden="true"></div>
		</div>
	</div>

	<div bind:this={bottomSentinel} aria-hidden="true" class="pointer-events-none h-px"></div>
</main>
