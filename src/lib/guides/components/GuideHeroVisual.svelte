<script lang="ts">
	import { browser } from '$app/environment';
	import type { GuideSummary } from '$lib/guides';

	let {
		guide,
		variant = 'card'
	}: {
		guide: Pick<GuideSummary, 'title' | 'heroImage' | 'heroAlt' | 'icons' | 'labels' | 'accent'>;
		variant?: 'card' | 'hero';
	} = $props();

	const isHero = $derived(variant === 'hero');
	const fallbackComponent = $derived(
		!browser || guide.heroImage
			? null
			: import('./GuideHeroFallback.svelte').then((module) => module.default)
	);
</script>

{#if guide.heroImage}
	<div
		class={isHero
			? 'aspect-16/10 overflow-hidden rounded-2xl border-hairline border-line bg-surface select-none sm:rounded-3xl'
			: 'aspect-16/10 overflow-hidden rounded-xl border-hairline border-line bg-surface select-none'}
	>
		<img
			src={guide.heroImage}
			alt={isHero ? (guide.heroAlt ?? guide.title) : ''}
			width="1440"
			height="900"
			loading={isHero ? undefined : 'lazy'}
			decoding="async"
			fetchpriority={isHero ? 'high' : undefined}
			class="size-full object-cover"
		/>
	</div>
{:else if fallbackComponent}
	{#await fallbackComponent}
		<div
			class={isHero
				? 'aspect-16/10 rounded-2xl border-hairline border-line bg-[#111110] sm:rounded-3xl'
				: 'aspect-16/10 rounded-xl bg-[#111110]'}
			aria-hidden="true"
		></div>
	{:then Fallback}
		<Fallback icons={guide.icons} labels={guide.labels} accent={guide.accent} {variant} />
	{/await}
{/if}
