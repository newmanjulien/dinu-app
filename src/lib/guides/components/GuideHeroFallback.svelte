<script lang="ts">
	import type { GuideAccent, GuideIconName } from '$lib/guides';
	import FileTextIcon from 'phosphor-svelte/lib/FileTextIcon';
	import BookOpenIcon from 'phosphor-svelte/lib/BookOpenIcon';
	import UsersIcon from 'phosphor-svelte/lib/UsersIcon';
	import CheckCircleIcon from 'phosphor-svelte/lib/CheckCircleIcon';
	import LinkIcon from 'phosphor-svelte/lib/LinkIcon';
	import ChatCircleIcon from 'phosphor-svelte/lib/ChatCircleIcon';
	import PlugsConnectedIcon from 'phosphor-svelte/lib/PlugsConnectedIcon';
	import ShieldCheckIcon from 'phosphor-svelte/lib/ShieldCheckIcon';
	import SlidersIcon from 'phosphor-svelte/lib/SlidersIcon';

	let {
		icons,
		labels,
		accent,
		variant = 'card'
	}: {
		icons: readonly [GuideIconName, GuideIconName];
		labels: readonly [string, string];
		accent: GuideAccent;
		variant?: 'card' | 'hero';
	} = $props();

	const isHero = $derived(variant === 'hero');
</script>

<div
	class={isHero
		? 'relative isolate flex aspect-16/10 items-center justify-center overflow-hidden rounded-2xl border-hairline border-line bg-[#111110] select-none sm:rounded-3xl'
		: 'relative isolate flex aspect-16/10 items-center justify-center overflow-hidden rounded-xl bg-[#111110] select-none'}
	aria-hidden="true"
>
	<div
		class="absolute inset-0 -z-10 bg-[linear-gradient(to_right,#ffffff03_1px,transparent_1px),linear-gradient(to_bottom,#ffffff03_1px,transparent_1px)] bg-size-[30px_30px]"
	></div>
	<div
		class="absolute -inset-x-12 -bottom-20 -z-10 h-36 rounded-[50%] bg-linear-to-r opacity-70 blur-3xl {accent ===
		'cool'
			? 'from-sky-500 via-indigo-700 to-emerald-500'
			: accent === 'violet'
				? 'from-violet-600 via-fuchsia-700 to-amber-500'
				: 'from-amber-600 via-fuchsia-800 to-sky-500'}"
	></div>
	<div class="grid w-2/3 grid-cols-[1fr_minmax(20px,0.8fr)_1fr] items-center">
		{#each icons as name, iconIndex}
			{#if iconIndex > 0}
				<div class="h-px bg-linear-to-r from-amber-700/70 via-white/20 to-sky-700/70"></div>
			{/if}
			<div
				class="relative flex aspect-square items-center justify-center rounded-[22%] border border-white/6 bg-linear-to-b from-[#20201f] to-[#191918] shadow-lg"
			>
				{#if name === 'book-open'}
					<BookOpenIcon class="size-[42%] text-white/90" weight="light" />
				{:else if name === 'users'}
					<UsersIcon class="size-[42%] text-white/90" weight="light" />
				{:else if name === 'check-circle'}
					<CheckCircleIcon class="size-[42%] text-white/90" weight="light" />
				{:else if name === 'link'}
					<LinkIcon class="size-[42%] text-white/90" weight="light" />
				{:else if name === 'chat-circle'}
					<ChatCircleIcon class="size-[42%] text-white/90" weight="light" />
				{:else if name === 'plugs-connected'}
					<PlugsConnectedIcon class="size-[42%] text-white/90" weight="light" />
				{:else if name === 'shield-check'}
					<ShieldCheckIcon class="size-[42%] text-white/90" weight="light" />
				{:else if name === 'sliders'}
					<SlidersIcon class="size-[42%] text-white/90" weight="light" />
				{:else}
					<FileTextIcon class="size-[42%] text-white/90" weight="light" />
				{/if}
				<span
					class="absolute top-full mt-2.5 w-[160%] text-center text-[10px] text-white/50 sm:text-[11px]"
				>
					{labels[iconIndex]}
				</span>
			</div>
		{/each}
	</div>
</div>
