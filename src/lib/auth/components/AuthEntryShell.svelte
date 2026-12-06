<script lang="ts">
	import type { Snippet } from 'svelte';
	import editorialFont from '@fontsource/newsreader/files/newsreader-latin-400-normal.woff2?url';
	import AuthPatternLayer from './AuthPatternLayer.svelte';
	import AuthQuotePanel from './AuthQuotePanel.svelte';
	import ProgressDots from '$lib/ui/ProgressDots.svelte';
	import type { AuthQuote } from './types';

	type Props = {
		children: Snippet;
		footer?: Snippet;
		showFooter?: boolean;
		createAccountStep?: 1 | 2;
	};

	let { children, footer, showFooter = Boolean(footer), createAccountStep }: Props = $props();

	const quote = {
		text: 'Dinu cut our sales cycle by 30% and improved rep productivity by 10%.',
		personName: 'Ghazi Masood',
		personTitle: 'CRO, Replit',
		avatarSrc: '/replit.png',
		avatarAlt: 'Ghazi Masood'
	} satisfies AuthQuote;
</script>

<svelte:head>
	<link
		rel="preload"
		href={editorialFont}
		as="font"
		type="font/woff2"
		crossorigin="anonymous"
		media="(min-width: 64rem)"
	/>
</svelte:head>

<section
	data-sveltekit-preload-data="off"
	data-sveltekit-preload-code="off"
	class="min-h-dvh bg-page text-ink sm:p-1"
>
	<div
		class="min-h-dvh sm:min-h-[calc(100dvh-8px)] lg:grid lg:grid-cols-[minmax(0,50.2%)_minmax(0,1fr)] lg:gap-1"
	>
		<main
			class="relative flex min-h-dvh flex-col bg-white px-6 pt-12 pb-8 sm:min-h-[calc(100dvh-8px)] sm:rounded-xl sm:border-hairline sm:border-edge lg:px-[clamp(40px,8.55vw,248px)] lg:pt-[clamp(56px,8.6vh,138px)] lg:pb-7"
			aria-label="Dinu account entry"
		>
			{#if createAccountStep}
				<ProgressDots step={createAccountStep} />
			{/if}
			<div class="m-auto w-full max-w-[340px]">
				{@render children()}
			</div>

			{#if footer && showFooter}
				<footer class="w-full border-t-(length:--surface-border-width) border-line pt-4">
					{@render footer()}
				</footer>
			{/if}
		</main>

		<aside class="hidden lg:relative lg:block lg:overflow-hidden" aria-label="Customer quote">
			<AuthPatternLayer />
			<AuthQuotePanel {quote} />
		</aside>
	</div>
</section>
