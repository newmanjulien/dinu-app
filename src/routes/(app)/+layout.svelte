<script lang="ts">
	import { onDestroy } from 'svelte';
	import { env } from '$env/dynamic/public';
	import AppSessionProvider from '$lib/auth/components/AppSessionProvider.svelte';
	import ClerkSessionProvider from '$lib/auth/components/ClerkSessionProvider.svelte';
	import { setStartupPreparation } from '$lib/data/startup/preparation';

	let { children } = $props();
	const preparation = setStartupPreparation();
	onDestroy(() => preparation.cancel());
</script>

{#if env.PUBLIC_CLERK_PUBLISHABLE_KEY && env.PUBLIC_CONVEX_URL}
	<ClerkSessionProvider publishableKey={env.PUBLIC_CLERK_PUBLISHABLE_KEY}>
		<AppSessionProvider>{@render children()}</AppSessionProvider>
	</ClerkSessionProvider>
{:else}
	<main class="grid min-h-dvh place-content-center bg-white p-8 text-center">
		<h1 class="text-sm font-medium">Dinu</h1>
		<p class="mt-3 text-sm text-ink-muted">
			Log-in setup is pending. Add the development Clerk keys to open Dinu.
		</p>
	</main>
{/if}
