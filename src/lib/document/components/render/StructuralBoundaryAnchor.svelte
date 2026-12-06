<script lang="ts">
	import { getAnnotationLabel } from '$lib/document/annotations/annotation-label';
	const readAnnotationLabel = getAnnotationLabel();
	const annotationLabel = $derived(readAnnotationLabel());
	import { getAnnotationRegistry } from '$lib/document/annotations/annotation-registry';
	import type { AnnotationActivation } from '$lib/document/annotations/annotation-anchor';
	import type { StructuralBoundary } from '$lib/document/source/source-index';
	import type { AnnotationMembership } from '$lib/playbook/document-overlay';
	import { protectedInteraction } from '$lib/ui/interactions';
	import BookmarkSimpleIcon from 'phosphor-svelte/lib/BookmarkSimpleIcon';

	const registry = getAnnotationRegistry();
	const protect = protectedInteraction();
	let {
		boundary,
		annotation,
		pageNumber,
		selected = false,
		inline = false,
		interactive,
		navigationCapable,
		canOpenPlaybookItems,
		onAnnotationSelect
	}: {
		boundary: StructuralBoundary;
		annotation: AnnotationMembership;
		pageNumber?: number;
		selected?: boolean;
		inline?: boolean;
		interactive: boolean;
		navigationCapable: boolean;
		canOpenPlaybookItems: boolean;
		onAnnotationSelect: (
			itemId: string,
			annotationId: string,
			activation: AnnotationActivation
		) => void;
	} = $props();

	const saved = $derived(navigationCapable);
	function register(owner: HTMLElement, ids: readonly string[]) {
		let release = registry?.register(owner, ids);
		return {
			update(next: readonly string[]) {
				release?.();
				release = registry?.register(owner, next);
			},
			destroy() {
				release?.();
			}
		};
	}
</script>

{#if saved}
	<button
		type="button"
		data-item-id={annotation.itemId}
		data-document-control
		use:protect={interactive}
		use:register={[annotation.id]}
		data-page-number={pageNumber}
		class={`${inline ? 'relative shrink-0' : 'absolute top-0 -left-8'} pointer-events-auto z-1 grid size-6 cursor-pointer place-items-center rounded-button-sm border bg-surface text-accent hover:border-accent hover:outline-none focus-visible:border-accent focus-visible:outline-none aria-disabled:cursor-default ${selected ? 'border-accent outline-none' : 'border-edge'}`}
		aria-label={`Open ${annotationLabel}`}
		title={annotationLabel}
		aria-disabled={!interactive || !canOpenPlaybookItems || Boolean(annotation.pending)}
		onclick={(event) => {
			event.stopPropagation();
			if (!interactive || !canOpenPlaybookItems || annotation.pending) return;
			onAnnotationSelect(annotation.itemId, annotation.id, { owner: event.currentTarget });
		}}
	>
		<span
			data-structural-boundary-anchor={boundary.afterBlockKey}
			data-annotation-boundary={annotation.target.kind === 'boundary'
				? annotation.target.afterBlockKey
				: undefined}
			data-visual-source={JSON.stringify(annotation.target)}
		>
			<BookmarkSimpleIcon class="size-3.5" weight="bold" />
		</span>
	</button>
{/if}
