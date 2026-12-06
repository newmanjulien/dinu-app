<script lang="ts">
	import type { StartupSetup } from '$lib/data/startup/data';
	import type { Viewer } from '$lib/workspace/state/viewer-session.svelte';
	let {
		viewer,
		progress,
		complete = false,
		busy = null,
		onCreateLink
	}: {
		viewer: Viewer;
		progress: StartupSetup['progress'] | undefined;
		complete?: boolean;
		busy?: string | null;
		onCreateLink?: () => void;
	} = $props();
	const prompt = $derived.by(() => {
		if (complete || !progress || progress.complete) return null;
		switch (progress.nextStep) {
			case 'template':
				return viewer.permissions.manageTemplate
					? {
							message: 'Your company needs a contract template.',
							label: 'Set up template',
							href: '/template/setup'
						}
					: { message: 'An admin needs to set up your company’s contract template.' };
			case 'instructions':
				return viewer.permissions.manageTemplate
					? {
							message: 'Your template needs instructions.',
							label: 'Add instructions',
							href: '/template'
						}
					: { message: 'An admin needs to add instructions to your company’s template.' };
			case 'contract':
				return {
					message: 'Try creating a contract.',
					label: 'Create contract',
					href: '/contracts/new'
				};
			case 'buyer-link':
				return { message: 'Create a buyer link for your latest contract.', label: 'Create link' };
			case 'integrations':
				return {
					message: 'Set up your integrations.',
					label: 'Explore integrations',
					href: '/integrations'
				};
			case 'team':
				return { message: 'Invite your team of reps.', label: 'Invite colleagues', href: '/team' };
			default:
				return null;
		}
	});
</script>

{#if prompt}
	<p class="mb-5 text-[13.5px] text-ink-muted">
		{prompt.message}
		{#if prompt.href}
			<a class="underline text-accent" href={prompt.href}>{prompt.label}</a>
		{:else if progress?.nextStep === 'buyer-link'}
			<button
				type="button"
				class="cursor-pointer underline text-accent disabled:cursor-default disabled:text-ink-muted"
				disabled={!onCreateLink || Boolean(busy)}
				aria-busy={Boolean(busy)}
				onclick={onCreateLink}>{busy ?? prompt.label}</button
			>
		{/if}
	</p>
{/if}
