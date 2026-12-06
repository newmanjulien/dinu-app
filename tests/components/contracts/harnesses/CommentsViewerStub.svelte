<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { DocumentAnnotation } from '../../../../src/lib/playbook/document-overlay';

	type Summary = { itemId: string; annotations: readonly DocumentAnnotation[] };
	const state = (
		globalThis as typeof globalThis & {
			__commentsViewerStub?: {
				annotationItems: readonly Summary[];
				select?: (itemId: string, annotationId: string) => boolean;
			};
		}
	).__commentsViewerStub;

	let {
		annotationItems = [],
		hasPanel = false,
		panelContent,
		onSelect
	}: {
		annotationItems?: readonly Summary[];
		hasPanel?: boolean;
		panelContent?: Snippet;
		onSelect?: (itemId: string, annotationId: string) => boolean;
	} = $props();

	$effect(() => {
		if (!state) return;
		state.annotationItems = annotationItems;
		state.select = onSelect;
	});
</script>

<div data-testid="comments-viewer-stub">
	{#if hasPanel && panelContent}
		{@render panelContent()}
	{/if}
</div>
