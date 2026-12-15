import { measureStructuralBoundaryTarget } from '../highlights/geometry';
import { characterBounds } from '../character-bounds';
import { fragmentKey, type InlineToken } from '../pagination/types';
import { validateTarget } from '../ranges';
import { pointPosition } from '../source/source-index';
import { isTextTarget, sameSourceTarget, type SourceTarget } from '../source/source-model';
import type { AnnotationProjectionDocument, RenderSnapshot } from '../runtime/types';
import {
	boundaryTargetBreakGroups,
	legacyTextNavigationGroups,
	presentationToken,
	type BreakGroup,
	type SelectionDocument
} from '../selection/model';
import { isSelectionPageMounted } from '../selection/surface';

type Candidate = {
	page: number;
	fragment: string;
	tokenIndex: number;
	token: InlineToken;
	priority: number;
	position: number;
	offset: number;
	order: number;
};

function tokenBounds(element: HTMLElement, offset: number, text: boolean): DOMRect | null {
	if (element.closest('[aria-hidden="true"], [data-document-control]')) return null;
	if (text) {
		const node = element.firstChild;
		return node ? characterBounds(node, offset) : null;
	}
	for (const bounds of element.getClientRects()) if (bounds.height || bounds.width) return bounds;
	return null;
}

type PanelAnchorDocument = AnnotationProjectionDocument & {
	readonly selectionDocument?: SelectionDocument;
};

/** Canonical opening geometry only. An open panel holds this result through content updates. */
export function panelTargetBounds(
	root: HTMLElement,
	target: SourceTarget,
	snapshot: PanelAnchorDocument
): DOMRect | null {
	const context = snapshot.selectionDocument;
	const index = snapshot.source.sourceIndex;
	try {
		validateTarget(index, target);
	} catch {
		return null;
	}
	if (context && context.index !== index) return null;
	const mountedPages = new Map<number, HTMLElement>();
	for (const page of root.querySelectorAll<HTMLElement>('.document-page')) {
		const number = Number(page.dataset.pageNumber);
		if (context && !isSelectionPageMounted(page, snapshot as RenderSnapshot)) continue;
		mountedPages.set(number, page);
	}
	function boundaryBounds(groups: readonly BreakGroup[]): DOMRect | null {
		if (!context) return null;
		const ids = new Set(groups.map((group) => group.id));
		for (const occurrence of context.occurrences) {
			if (occurrence.kind !== 'break' || !ids.has(occurrence.group.id)) continue;
			const owner = mountedPages
				.get(occurrence.page)
				?.querySelector<HTMLElement>(`[data-selection-break-owner="${occurrence.order}"]`);
			for (const element of owner?.querySelectorAll<HTMLElement>('[data-structural-boundary]') ??
				[]) {
				const bounds = measureStructuralBoundaryTarget(element)?.bounds;
				if (bounds) return bounds;
			}
		}
		return null;
	}
	if (!isTextTarget(target))
		return context ? boundaryBounds(boundaryTargetBreakGroups(context, target)) : null;
	const start = pointPosition(index, target.range.start);
	const end = pointPosition(index, target.range.end);
	const candidates: Candidate[] = [];
	let order = 0;
	for (const page of snapshot.pages) {
		if (!mountedPages.has(page.number)) continue;
		for (const placement of page.placements) {
			const fragment = placement.fragment;
			if (fragment.type !== 'paragraph') continue;
			const fragKey = fragmentKey(fragment);
			const startIndex = fragment.interval?.start ?? 0;
			for (let i = 0; i < fragment.tokens.length; i++) {
				const token = fragment.tokens[i];
				const tokenOrder = order++;
				if (
					!token.value.length ||
					presentationToken(token) ||
					token.generated === 'separator'
				)
					continue;
				if (snapshot.view === 'effective' && (token.revision === 'removed' || !token.value.trim()))
					continue;
				const original = token.source;
				const range =
					snapshot.view === 'effective' && token.visualSource
						? token.visualSource.kind === 'text'
							? token.visualSource.range
							: null
						: (original ??
							(token.visualSource?.kind === 'text' ? token.visualSource.range : null));
				if (!range) continue;
				let from: number, to: number;
				try {
					from = pointPosition(index, range.start);
					to = pointPosition(index, range.end);
				} catch {
					continue;
				}
				const matches =
					snapshot.view === 'effective' && start === end
						? Boolean(token.visualSource && sameSourceTarget(target, token.visualSource))
						: start === end
							? from <= start && start <= to
							: snapshot.view === 'effective' && token.visualSource
								? start <= from && end >= to
								: from < end && to > start;
				if (!matches) continue;
				candidates.push({
					page: page.number,
					fragment: fragKey,
					tokenIndex: startIndex + i,
					token,
					priority: snapshot.view === 'redline' && !original ? 1 : 0,
					position: Math.max(start, from),
					offset: original && token.sourceKind === 'text' ? Math.max(0, start - from) : 0,
					order: tokenOrder
				});
			}
		}
	}
	candidates.sort(
		(a, b) =>
			a.priority - b.priority ||
			a.position - b.position ||
			(snapshot.view === 'redline'
				? (a.token.generatedOffset ?? 0) - (b.token.generatedOffset ?? 0)
				: 0) ||
			a.order - b.order
	);
	for (const candidate of candidates) {
		const block = mountedPages
			.get(candidate.page)
			?.querySelector<HTMLElement>(
				`[data-source-fragment-key="${CSS.escape(candidate.fragment)}"]`
			);
		const element = block?.querySelector<HTMLElement>(
			`[data-selection-token-index="${candidate.tokenIndex}"]`
		);
		if (!element || element.textContent !== candidate.token.value) continue;
		const bounds = tokenBounds(
			element,
			candidate.offset,
			!candidate.token.source || candidate.token.sourceKind === 'text'
		);
		if (bounds) return bounds;
	}
	return snapshot.view === 'effective' || !context
		? null
		: boundaryBounds(legacyTextNavigationGroups(context, target));
}
