<script lang="ts">
	import type { DiscussionStore } from '$lib/discussions/state/discussion-store.svelte';
	import { loadComponent } from '$lib/data/state/component-loader.svelte';
	import { getDocumentWorkspace } from '$lib/document/runtime/workspace-context';
	import type { BuyerDocumentContent } from '../state/document-store.svelte';
	let {
		content,
		token,
		active,
		prepare,
		onSession
	}: {
		content: BuyerDocumentContent;
		token: string;
		active: boolean;
		prepare: boolean;
		onSession: (session: DiscussionStore | undefined) => void;
	} = $props();
	const { viewer } = getDocumentWorkspace();
	// First-page availability demands the comment feed; it never waits for it.
	const lazy = loadComponent(
		() => import('./BuyerDiscussionSession.svelte'),
		() => active && prepare && viewer.pagesVisible
	);
	const Session = $derived(lazy.component);
</script>

{#if Session}
	<Session {content} {token} {active} {prepare} {onSession} />
{:else if active && prepare && viewer.pagesVisible && lazy.failed}
	<div role="alert" class="flex items-center justify-center gap-3 px-4 py-2 text-xs text-danger">
		<span>Discussions are unavailable.</span>
		<button type="button" class="underline" disabled={lazy.retrying} onclick={lazy.retry}>
			Retry discussions
		</button>
	</div>
{/if}
