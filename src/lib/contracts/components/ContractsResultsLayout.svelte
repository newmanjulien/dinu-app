<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { Role } from '../../../convex/accounts/lib/permissions';
	import QuestionIcon from 'phosphor-svelte/lib/QuestionIcon';
	import Tooltip from '$lib/ui/Tooltip.svelte';
	import LoadingWheel from '$lib/ui/LoadingWheel.svelte';
	let {
		role,
		loading = false,
		contracts
	}: { role?: Role; loading?: boolean; contracts: Snippet } = $props();
	let delayed = $state(false);
	$effect(() => {
		delayed = false;
		if (!loading) return;
		const timer = setTimeout(() => (delayed = true), 600);
		return () => clearTimeout(timer);
	});
</script>

<section aria-labelledby="contracts-heading">
	<div class="mb-3 flex items-center gap-1.5">
		<h2 id="contracts-heading" class="text-[13.5px] font-medium">Contracts</h2>
		{#if role}
			<Tooltip
				label="About contracts"
				text={role === 'admin'
					? 'This is where reps will see your instructions and make the concessions you set up.'
					: 'This is where see instructions on how to negotiate contracts and where you make pre-approved concessions.'}
			>
				{#snippet children()}<QuestionIcon
						class="size-3.5 text-ink-muted/60"
						aria-hidden="true"
					/>{/snippet}
			</Tooltip>
		{/if}
		{#if loading && delayed}<LoadingWheel class="size-3.5" label="Loading contract results" />{/if}
	</div>
	{@render contracts()}
</section>
