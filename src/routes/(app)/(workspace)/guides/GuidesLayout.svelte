<script lang="ts">
	import { getGuidesForRole } from '$lib/guides';
	import GuideHeroVisual from '$lib/guides/components/GuideHeroVisual.svelte';

	let { role }: { role?: 'admin' | 'rep' } = $props();
	const guides = $derived(role ? getGuidesForRole(role) : []);
</script>

<main
	class="min-h-[calc(100dvh-var(--app-header-height))] bg-page px-4 pt-8 pb-16 text-ink sm:px-6 md:px-8 md:pt-10"
>
	<div class="mx-auto max-w-[1200px]">
		<h1 class="mb-6 text-lg font-medium md:mb-8">Guides</h1>
		{#if role}
			<div class="grid gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
				{#each guides as guide (guide.slug)}
					<a
						href={`/guides/${guide.slug}`}
						class="flex min-w-0 flex-col rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
					>
						<GuideHeroVisual {guide} variant="card" />
						<div class="mt-3.5 flex flex-col gap-1">
							<h2 class="text-[13.5px] leading-5 font-medium text-ink text-pretty">
								{guide.title}
							</h2>
							<p class="text-[12.5px] leading-4.5 text-ink-muted text-pretty">
								{guide.description}
							</p>
						</div>
					</a>
				{/each}
			</div>
		{/if}
	</div>
</main>
