<script module lang="ts">
	// INVARIANT: Visible token `<span>` elements are load-bearing DOM boundaries for native
	// selection, source provenance mapping, range highlights, and profileMode parity.
	// Memoize JSON metadata by frozen object identity so repeated renders never re-stringify.
	const serializedMetadata = new WeakMap<object, string>();
	function serializeMetadata(value: object | undefined): string | undefined {
		if (!value) return undefined;
		let cached = serializedMetadata.get(value);
		if (cached === undefined) {
			cached = JSON.stringify(value);
			serializedMetadata.set(value, cached);
		}
		return cached;
	}
</script>

<script lang="ts">
	import { isTextTarget } from '$lib/document/source/source-model';
	import type { InlineToken } from '$lib/document/pagination/types';
	let {
		tokens,
		profileMode = false,
		tokenIndices
	}: {
		tokens: readonly InlineToken[];
		profileMode?: boolean;
		tokenIndices?: ReadonlyMap<InlineToken, number>;
	} = $props();
	function visualRange(token: InlineToken) {
		return token.visualSource && isTextTarget(token.visualSource)
			? token.visualSource.range
			: undefined;
	}
</script>

<!-- Measurement needs the same spans and text, but never reads interaction metadata. -->
{#if profileMode}
	{#each tokens as token}<span data-document-token="" class:select-none={token.lineAnchor}
			>{token.value}</span
		>{/each}
{:else}
	<!-- Token elements provide DOM boundaries for native selection, provenance mapping and range highlights. -->
	{#each tokens as token}
		{@const source = visualRange(token)}
		<span
			data-document-token=""
			data-selection-token-index={profileMode ? undefined : tokenIndices?.get(token)}
			data-selection-line-anchor={token.lineAnchor ? '' : undefined}
			aria-hidden={token.lineAnchor ? true : undefined}
			class:select-none={token.lineAnchor}
			data-source-start-key={token.source?.start.sourceKey}
			data-source-start-offset={token.source?.start.offset}
			data-source-end-key={token.source?.end.sourceKey}
			data-source-end-offset={token.source?.end.offset}
			data-visual-source={serializeMetadata(token.visualSource)}
			data-visual-source-start-key={source?.start.sourceKey}
			data-visual-source-start-offset={source?.start.offset}
			data-visual-source-end-key={source?.end.sourceKey}
			data-visual-source-end-offset={source?.end.offset}
			data-discussion-origin={serializeMetadata(token.discussion?.origin)}
			data-discussion-offset={token.discussion?.offset}
			data-discussion-atomic={token.discussion?.atomic ? 'true' : undefined}
			data-source-kind={token.sourceKind}
			data-generated={token.generated}
			data-revision={token.revision}>{token.value}</span
		>
	{/each}
{/if}
