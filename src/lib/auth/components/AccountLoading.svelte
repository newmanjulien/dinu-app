<script lang="ts">
	import { useViewerSession } from '../../workspace/state/viewer-session.svelte';
	import { useClerkReadiness } from '../clerk-readiness';
	import RegionSkeleton from '$lib/ui/RegionSkeleton.svelte';
	import LoadingState from '$lib/ui/LoadingState.svelte';
	import { page } from '$app/state';
	import WorkspaceSkeleton from '../../workspace/components/WorkspaceSkeleton.svelte';
	import type { Snippet } from 'svelte';
	let {
		inline = false,
		recoveryOnly = false,
		loading
	}: {
		inline?: boolean;
		recoveryOnly?: boolean;
		loading?: Snippet<[{ announce: boolean }]>;
	} = $props();
	const session = useViewerSession();
	const readiness = useClerkReadiness();
	const failure = $derived(
		readiness.error || (session.phase === 'authentication-error' ? session.authenticationError : '')
	);
	async function retry() {
		try {
			await readiness.retry();
			session.retryAuth();
		} catch {
			/* The provider exposes the connection error. */
		}
	}
</script>

{#snippet recovery()}
	{#if failure || session.delayed}
		<p role={failure ? 'alert' : 'status'} class="max-w-md text-sm text-ink-muted">
			{failure || 'This is taking longer than usual.'}
		</p>
		<div class="flex gap-5 text-sm">
			<button class="underline" onclick={() => void retry()}>Try again</button>
			<button class="underline" onclick={() => void session.signOut()}>Log out</button>
		</div>
	{/if}
{/snippet}

{#if recoveryOnly || loading}
	{#if !recoveryOnly && loading}
		<div>{@render loading({ announce: !failure && !session.delayed })}</div>
	{/if}
	{#if failure || session.delayed}
		<div
			class="fixed inset-x-3 bottom-4 z-50 mx-auto grid max-w-md justify-items-center gap-3 rounded-xl border-hairline border-edge bg-surface p-5 text-center shadow-floating"
		>
			{@render recovery()}
		</div>
	{/if}
{:else if !inline && page.route.id?.startsWith('/(app)/(workspace)')}
	{#if session.delayed || failure}
		<WorkspaceSkeleton announce={false}>{@render recovery()}</WorkspaceSkeleton>
	{:else}
		<WorkspaceSkeleton label="Connecting your account" />
	{/if}
{:else if inline && !failure}
	<RegionSkeleton kind="form" label="Connecting your account" />
	{@render recovery()}
{:else}
	<LoadingState
		layout={inline ? 'section' : 'screen'}
		label={failure ? undefined : 'Connecting your account'}
	>
		{@render recovery()}
	</LoadingState>
{/if}
