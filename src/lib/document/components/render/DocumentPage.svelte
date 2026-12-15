<script lang="ts">
	import type { AnnotationActivation } from '$lib/document/annotations/annotation-anchor';
	import { PAGE_FORMAT } from '$lib/document/pagination/page-format';
	import { DOCUMENT_STYLE } from '$lib/document/format';
	import type { HighlightRect } from '$lib/document/highlights/geometry';
	import { HIGHLIGHT_THEME } from '$lib/document/highlights/theme';
	import type { BoundaryOption } from '$lib/document/selection/boundary-options';
	import type { AnnotationMembership } from '$lib/playbook/document-overlay';
	import { mountSelectionPage } from '$lib/document/selection/surface';
	import StructuralBoundaryControls from '../tools/StructuralBoundaryControls.svelte';
	import {
		breakGroupKey,
		type SelectionDocument,
		type BreakOccurrence
	} from '$lib/document/selection/model';
	import { blockTagName, syncBlockElement } from '$lib/document/render-dom';
	import { fragmentKey, type PaginatedPage } from '$lib/document/pagination/types';

	let {
		page,
		selectionDocument,
		highlights = [],
		interactive = true,
		navigationCapable = false,
		selectedAnnotationId,
		canOpenPlaybookItems,
		onAnnotationSelect,
		structuralBoundaryAnnotations = new Map()
	}: {
		page: PaginatedPage;
		selectionDocument?: SelectionDocument;
		highlights?: readonly HighlightRect[];
		interactive?: boolean;
		navigationCapable?: boolean;
		selectedAnnotationId: string | null;
		canOpenPlaybookItems: boolean;
		onAnnotationSelect: (
			itemId: string,
			annotationId: string,
			activation: AnnotationActivation
		) => void;
		structuralBoundaryAnnotations?: ReadonlyMap<string, readonly AnnotationMembership[]>;
	} = $props();
	const breakGroupsByPlacement = $derived.by(() => {
		const map = new Map<
			PaginatedPage['placements'][number],
			{ before: BreakOccurrence[]; after: BreakOccurrence[] }
		>();
		const entries = selectionDocument?.pages.get(page.number);
		if (!entries) return map;
		for (const entry of entries) {
			if (entry.kind !== 'break') continue;
			let bucket = map.get(entry.placement);
			if (!bucket) map.set(entry.placement, (bucket = { before: [], after: [] }));
			if (entry.edge === 'before') bucket.before.push(entry);
			else bucket.after.push(entry);
		}
		return map;
	});
	function options(entry: BreakOccurrence): BoundaryOption[] {
		// Display-only groups still need an owner for exact saved collapsed-text targets.
		const boundaries = entry.group.boundaries.length
			? entry.group.boundaries
			: [{ afterBlockKey: breakGroupKey(entry.group), breakGroup: entry.group.id }];
		return boundaries.map((boundary) => ({ boundary, label: entry.group.label }));
	}
</script>

{#snippet breakControls(group: BreakOccurrence)}
	<span
		class="selection-break-owner"
		data-selection-break-owner={group.order}
		data-selection-group={group.group.id}
		data-selection-gap={group.gap}
	>
		<StructuralBoundaryControls
			options={options(group)}
			gap={group.gap}
			annotations={structuralBoundaryAnnotations}
			{selectedAnnotationId}
			{interactive}
			{navigationCapable}
			{canOpenPlaybookItems}
			{onAnnotationSelect}
		/>
	</span>
{/snippet}

<!-- Keep these siblings adjacent: formatting whitespace is not document content. -->
<!-- prettier-ignore -->
<article
	use:mountSelectionPage={{ page, document: selectionDocument }}
	class="document-page relative isolate h-(--document-page-height) w-(--paper-width) overflow-hidden px-(--document-page-horizontal-padding) pt-(--document-page-top-padding) pb-(--document-page-bottom-padding) data-[page-number=1]:pt-(--document-first-page-top-padding) bg-surface shadow-card outline-(length:--surface-border-width) outline-edge outline-offset-[calc(-1*var(--surface-border-width))]"
	aria-label={`Page ${page.number}`}
	data-page-number={page.number}
>
	<div
		class="document-page__content document-content flex w-(--document-content-width) flex-col"
		style={DOCUMENT_STYLE}
	>
		{#each page.placements as placement (fragmentKey(placement.fragment))}
			{@const fragment = placement.fragment}
			{@const placementGroups = breakGroupsByPlacement.get(placement)}
			{#if placementGroups}{#each placementGroups.before as group (group.edge)}
					{@render breakControls(group)}
				{/each}{/if}<svelte:element
				this={blockTagName(fragment)}
				use:syncBlockElement={{
					fragment,
					collapsed: placement.prepared.flowRole === 'empty',
					interactive
				}}
			></svelte:element>{#if placementGroups}{#each placementGroups.after as group (group.edge)}
					{@render breakControls(group)}
				{/each}{/if}
		{/each}
	</div><svg
		class="pointer-events-none absolute inset-0 size-full mix-blend-multiply forced-colors:mix-blend-normal"
		aria-hidden="true"
		viewBox={`0 0 ${PAGE_FORMAT.width} ${PAGE_FORMAT.height}`}
	>
		{#each highlights as rect}
			<rect
				x={rect.x}
				y={rect.y}
				width={rect.width}
				height={rect.height}
				class={HIGHLIGHT_THEME[rect.kind].rectClass}
				data-highlight-kind={rect.kind}
				data-trigger-state={rect.triggerState}
			/>
		{/each}
	</svg><div
		data-document-chrome
		class="absolute right-12 bottom-8 text-sm leading-none text-ink-muted/65"
		aria-hidden="true"
	>
		{page.number}
	</div>
</article>
