import { HIGHLIGHT_THEME, type HighlightKind } from './theme';
import { countSearchWork } from '../runtime/render-perf';

export type { HighlightKind } from './theme';

const TEXT_CONTAINER_SELECTOR = 'p, h1, h2, h3, td, th';

export interface HighlightRect {
	page: number;
	x: number;
	y: number;
	width: number;
	height: number;
	kind: HighlightKind;
	triggerState?: 'default' | 'hover' | 'selected';
}

/**
 * A real structural margin has no DOM range, so it is measured as an explicit page-local target.
 * `bounds` remains in viewport coordinates for pointer input and floating UI positioning.
 */
export interface StructuralBoundaryTarget {
	key: string;
	page: number;
	bounds: DOMRect;
	left: number;
	top: number;
	width: number;
	height: number;
}

export type StructuralBoundaryRect = Pick<HighlightRect, 'x' | 'y' | 'width' | 'height'>;

/** The committed gap measured from its stable owner, clipped to the page and text column. */
export function measureSelectionBreak(owner: HTMLElement, gap: number) {
	const page = owner.closest<HTMLElement>('.document-page');
	const content = owner.closest<HTMLElement>('.document-page__content');
	if (
		!page ||
		!content ||
		!owner.isConnected ||
		!Number.isFinite(gap) ||
		gap <= 0 ||
		owner.dataset.selectionGap !== String(gap)
	)
		return null;
	const pageBounds = page.getBoundingClientRect();
	const contentBounds = content.getBoundingClientRect();
	const scale = pageBounds.width / page.offsetWidth;
	if (!Number.isFinite(scale) || scale <= 0) return null;
	const ownerBounds = owner.getBoundingClientRect();
	const top = Math.max(ownerBounds.top, pageBounds.top);
	const bottom = Math.min(ownerBounds.top + gap * scale, pageBounds.bottom);
	const left = Math.max(ownerBounds.left, contentBounds.left, pageBounds.left);
	const right = Math.min(ownerBounds.right, contentBounds.right, pageBounds.right);
	if (bottom <= top || right <= left) return null;
	return {
		page: Number(page.dataset.pageNumber),
		bounds: new DOMRect(left, top, right - left, bottom - top),
		left: (left - pageBounds.left) / scale,
		top: (top - pageBounds.top) / scale,
		width: (right - left) / scale,
		height: (bottom - top) / scale
	};
}

interface Band {
	y: number;
	height: number;
	center: number;
}
interface TextEntry {
	node: Text;
	length: number;
	rects: TextRect[];
	revision: string | undefined;
	selectable: boolean;
	presentation: boolean;
}
interface TextRect extends Band {
	left: number;
	right: number;
	band: Band;
}
interface TextContainer {
	element: HTMLElement;
	texts: TextEntry[];
	bands: Band[];
	carets: Map<
		Band,
		{ node: Text; offset: number; x: number; affinity: 'upstream' | 'downstream' }[]
	>;
}
export interface PageGeometry {
	element: HTMLElement;
	number: number;
	containers: TextContainer[];
	/** DOM order, including nested text containers and table cells. */
	textIndex: { entry: TextEntry; container: TextContainer }[];
	textPositions: WeakMap<Text, number>;
}

/** Coordinate helper only. Selection state and source validation belong to the document. */
export function selectionTextHit(page: PageGeometry, clientX: number, clientY: number) {
	const { bounds, scale } = pageSpace(page.element);
	if (!scale) return null;
	const x = (clientX - bounds.left) / scale,
		y = (clientY - bounds.top) / scale;
	const distance = (point: number, low: number, high: number) =>
		Math.max(low - point, 0, point - high);
	const populated = (container: TextContainer) =>
		container.bands.length > 0 &&
		container.texts.some((entry) => !entry.presentation && entry.length);
	const regions = new Map<HTMLElement, TextContainer[]>();
	for (const container of page.containers) {
		const region = container.element.closest<HTMLElement>('table') ?? container.element;
		const values = regions.get(region) ?? [];
		values.push(container);
		regions.set(region, values);
	}
	let chosen: { element: HTMLElement; containers: TextContainer[]; distance: number } | undefined;
	for (const [element, containers] of regions) {
		if (!containers.some(populated) && !element.matches('table')) continue;
		const rect = element.getBoundingClientRect();
		const next = distance(clientY, rect.top, rect.bottom);
		if (!chosen || next < chosen.distance) chosen = { element, containers, distance: next };
	}
	if (!chosen) return null;
	const real = page.textIndex.filter(
		({ entry, container }) => !entry.presentation && entry.length && container.bands.length
	);
	if (real.length) {
		const first = real[0],
			last = real.at(-1)!;
		if (
			clientY <
			Math.min(...[...regions.keys()].map((element) => element.getBoundingClientRect().top))
		)
			return { node: first.entry.node, offset: 0, affinity: 'downstream' as const };
		if (
			clientY >
			Math.max(...[...regions.keys()].map((element) => element.getBoundingClientRect().bottom))
		)
			return { node: last.entry.node, offset: last.entry.length, affinity: 'upstream' as const };
	}
	let container = chosen.containers[0];
	if (chosen.element.matches('table')) {
		if (!chosen.containers.some(populated)) return null;
		let bestY = Infinity,
			bestX = Infinity;
		for (const candidate of chosen.containers) {
			const rect = candidate.element.getBoundingClientRect();
			const dy = distance(clientY, rect.top, rect.bottom),
				dx = distance(clientX, rect.left, rect.right);
			if (dy < bestY || (dy === bestY && dx < bestX)) {
				container = candidate;
				bestY = dy;
				bestX = dx;
			}
		}
		if (!populated(container)) {
			const row = container.element.parentElement;
			const sameRow = chosen.containers.filter(
				(candidate) => candidate.element.parentElement === row && populated(candidate)
			);
			const candidates = sameRow.length ? sameRow : chosen.containers.filter(populated);
			let nearest = Infinity;
			for (const candidate of candidates) {
				const rect = candidate.element.getBoundingClientRect();
				const d = Math.hypot(
					distance(clientX, rect.left, rect.right),
					distance(clientY, rect.top, rect.bottom)
				);
				if (d < nearest) {
					nearest = d;
					container = candidate;
				}
			}
		}
	}
	const band = nearestBand(container.bands, y);
	if (!band) return null;
	const insideBand = (rect: DOMRect) =>
		rect.height > 0 &&
		Math.abs((rect.top + rect.height / 2 - bounds.top) / scale - band.center) < band.height / 2;
	const doc = page.element.ownerDocument as Document & {
		caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
		caretRangeFromPoint?: (x: number, y: number) => Range | null;
	};
	const regionRect = container.element.getBoundingClientRect();
	const probeX = Math.max(regionRect.left, Math.min(regionRect.right, clientX)),
		probeY = bounds.top + band.center * scale;
	const position = doc.caretPositionFromPoint?.(probeX, probeY),
		nativeRange = position ? null : doc.caretRangeFromPoint?.(probeX, probeY);
	const node = position?.offsetNode ?? nativeRange?.startContainer,
		offset = position?.offset ?? nativeRange?.startOffset;
	if (
		node?.nodeType === Node.TEXT_NODE &&
		offset !== undefined &&
		container.texts.some((entry) => !entry.presentation && entry.node === node)
	) {
		const caret = doc.createRange();
		caret.setStart(node, offset);
		caret.collapse(true);
		if (Array.from(caret.getClientRects()).some(insideBand))
			return { node: node as Text, offset, affinity: 'downstream' as const };
	}
	// Lazy actual caret rectangles belong to the existing page geometry, including bidi/wrap edges.
	let carets = container.carets.get(band);
	if (!carets) {
		carets = [];
		const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
		const caret = doc.createRange();
		for (const [i, entry] of container.texts.entries()) {
			if (entry.presentation) {
				if (!entry.rects.some((rect) => rect.band === band)) continue;
				const next = container.texts.slice(i + 1).find((text) => !text.presentation && text.length);
				const previous = container.texts
					.slice(0, i)
					.findLast((text) => !text.presentation && text.length);
				const endpoint = next
					? { node: next.node, offset: 0 }
					: previous
						? { node: previous.node, offset: previous.length }
						: null;
				if (endpoint)
					carets.push({
						...endpoint,
						x: entry.rects[0].left,
						affinity: next ? 'downstream' : 'upstream'
					});
				continue;
			}
			if (!entry.rects.some((rect) => rect.band === band)) continue;
			const offsets = new Set([0, entry.length]);
			for (const part of segmenter.segment(entry.node.data)) {
				offsets.add(part.index);
				offsets.add(part.index + part.segment.length);
			}
			for (const offset of offsets) {
				caret.setStart(entry.node, offset);
				caret.collapse(true);
				for (const rect of caret.getClientRects())
					if (insideBand(rect))
						carets.push({
							node: entry.node,
							offset,
							x: (rect.left - bounds.left) / scale,
							affinity: offset === entry.length ? 'upstream' : 'downstream'
						});
			}
		}
		container.carets.set(band, carets);
	}
	let nearest: (typeof carets)[number] | undefined;
	for (const caret of carets)
		if (!nearest || Math.abs(caret.x - x) < Math.abs(nearest.x - x)) nearest = caret;
	return nearest
		? { node: nearest.node, offset: nearest.offset, affinity: nearest.affinity }
		: null;
}

export interface ContainerLayout {
	element: HTMLElement;
	top: number;
	lineHeight: number;
	bands: Band[];
	hasExcluded: boolean;
	hasNonSelectable: boolean;
	hasNestedContainers: boolean;
}

export interface PageLayout {
	element: HTMLElement;
	content: HTMLElement | null;
	number: number;
	containers: Map<HTMLElement, ContainerLayout>;
}

export interface MeasuredInterval {
	page: PageLayout;
	container: ContainerLayout;
	band: Band;
	left: number;
	right: number;
	kind: HighlightKind;
	owner?: HTMLElement;
}

/** Endpoint ancestors bound membership without probing a range against every page. */
function rangePageInterval(range: Range): [number, number] | undefined {
	const page = (node: Node) =>
		(node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('.document-page');
	const start = page(range.startContainer),
		end = page(range.endContainer);
	if (!start || !end || !start.isConnected || !end.isConnected) return;
	return [Number(start.dataset.pageNumber), Number(end.dataset.pageNumber)];
}

export function rangePageNumbers(range: Range): number[] {
	const interval = rangePageInterval(range);
	if (!interval) return [];
	const [first, last] = interval;
	return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

function pageSpace(page: HTMLElement) {
	const bounds = page.getBoundingClientRect();
	const scale = bounds.width / page.offsetWidth;
	return { bounds, scale };
}

/** Measure the explicit hit target placed over a source-owned structural margin. */
export function measureStructuralBoundaryTarget(
	target: HTMLElement
): StructuralBoundaryTarget | null {
	const key = target.dataset.structuralBoundary;
	const owner = target.closest<HTMLElement>('[data-selection-break-owner]');
	const gap = Number(owner?.dataset.selectionGap);
	// Subpixel gaps use the existing gutter target instead of a content-width bar.
	if (key && owner && gap >= 1) {
		const measured = measureSelectionBreak(owner, gap);
		return measured ? { key, ...measured } : null;
	}
	const page = target.closest<HTMLElement>('.document-page');
	const content = target.closest<HTMLElement>('.document-page__content');
	if (!key || !page || !content || !target.isConnected) return null;
	const pageSpace = page.getBoundingClientRect();
	const contentBounds = content.getBoundingClientRect();
	const targetBounds = target.getBoundingClientRect();
	const scale = pageSpace.width / page.offsetWidth;
	if (!Number.isFinite(scale) || scale <= 0) return null;
	// Text gaps are bounded horizontally by the text column. Gutter controls and end-of-page
	// insertion points live outside the content box, but always inside the physical page.
	const gutter = 'boundaryGutter' in target.dataset;
	const top = Math.max(targetBounds.top, pageSpace.top);
	const bottom = Math.min(targetBounds.bottom, pageSpace.bottom);
	const left = Math.max(
		targetBounds.left,
		gutter ? pageSpace.left : contentBounds.left,
		pageSpace.left
	);
	const right = Math.min(
		targetBounds.right,
		gutter ? pageSpace.right : contentBounds.right,
		pageSpace.right
	);
	if ((bottom - top) / scale < 1 || (right - left) / scale < 1) return null;
	return {
		key,
		page: Number(page.dataset.pageNumber),
		bounds: new DOMRect(left, top, right - left, bottom - top),
		left: (left - pageSpace.left) / scale,
		top: (top - pageSpace.top) / scale,
		width: (right - left) / scale,
		height: (bottom - top) / scale
	};
}

/** A structural insertion point is selected as one complete gap or gutter control. */
export function structuralBoundaryRect(target: StructuralBoundaryTarget): StructuralBoundaryRect {
	return { x: target.left, y: target.top, width: target.width, height: target.height };
}

export function structuralBoundaryHighlight(
	target: StructuralBoundaryTarget,
	kind: HighlightKind
): HighlightRect {
	return { page: target.page, ...structuralBoundaryRect(target), kind };
}

/** Audited `.document-page` non-selectable rules: `.select-none`, `[data-selection-line-anchor]`, `del`, or inline `user-select: none`. */
function isElementSelectable(element: HTMLElement | null, boundary: HTMLElement): boolean {
	for (
		let cursor: HTMLElement | null = element;
		cursor && cursor !== boundary;
		cursor = cursor.parentElement
	) {
		if (
			cursor.tagName === 'DEL' ||
			cursor.classList.contains('select-none') ||
			cursor.hasAttribute('data-selection-line-anchor') ||
			cursor.style.userSelect === 'none'
		)
			return false;
	}
	return boundary.style.userSelect !== 'none';
}

/** All text on a container's line supplies the same band, including unhighlighted runs. */
export function buildLineMaps(
	stage: HTMLElement,
	pageNumbers?: ReadonlySet<number>
): PageGeometry[] {
	const range = document.createRange();
	return Array.from(stage.querySelectorAll<HTMLElement>('.document-page'))
		.filter((element) => !pageNumbers || pageNumbers.has(Number(element.dataset.pageNumber)))
		.map((element) => {
			const { bounds, scale } = pageSpace(element);
			const content = element.querySelector('.document-page__content');
			const containers: TextContainer[] = [];
			let hasNestedContainers = false;
			for (const container of element.querySelectorAll<HTMLElement>(TEXT_CONTAINER_SELECTOR)) {
				if (!hasNestedContainers && container.parentElement?.closest(TEXT_CONTAINER_SELECTOR))
					hasNestedContainers = true;
				const style = getComputedStyle(container);
				const lineHeight = parseFloat(style.lineHeight);
				const collapsedCell =
					container.matches('td, th') &&
					getComputedStyle(container.closest('table')!).borderCollapse === 'collapse';
				const top =
					(container.getBoundingClientRect().top - bounds.top) / scale +
					parseFloat(style.borderTopWidth || '0') / (collapsedCell ? 2 : 1) +
					parseFloat(style.paddingTop || '0');
				const texts: (Omit<TextEntry, 'rects'> & { rects: Omit<TextRect, 'band'>[] })[] = [];
				const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
				for (let node = walker.nextNode(); node; node = walker.nextNode()) {
					// Page-local geometry depends on document content and layout.
					// Outer wrappers govern accessibility and interaction, not text measurements.
					const parent = node.parentElement;
					const anchor = parent?.closest('[data-selection-line-anchor]');
					const hidden = parent?.closest('[aria-hidden="true"], [data-document-control]');
					if (
						(hidden && content?.contains(hidden) && !anchor) ||
						parent?.closest(
							'[data-selection-collapsed], [data-generated="empty-hit-target"]:not([data-selection-line-anchor])'
						) ||
						parent?.closest(TEXT_CONTAINER_SELECTOR) !== container
					)
						continue;
					const rects: Omit<TextRect, 'band'>[] = [];
					range.selectNodeContents(node);
					for (const rect of range.getClientRects()) {
						if (!rect.height) continue;
						const y = (rect.top - bounds.top) / scale,
							height = rect.height / scale;
						rects.push({
							y,
							height,
							center: y + height / 2,
							left: (rect.left - bounds.left) / scale,
							right: (rect.right - bounds.left) / scale
						});
					}
					// Hard-break characters can have no ink rectangle in a browser. Their real
					// collapsed carets still supply line bands, including CRLF-only cells.
					for (const match of (node as Text).data.matchAll(/\r\n|[\r\n]/gu)) {
						for (const offset of [match.index, match.index + match[0].length]) {
							range.setStart(node, offset);
							range.collapse(true);
							for (const rect of range.getClientRects()) {
								if (!rect.height) continue;
								const y = (rect.top - bounds.top) / scale,
									height = rect.height / scale;
								rects.push({
									y,
									height,
									center: y + height / 2,
									left: (rect.left - bounds.left) / scale,
									right: (rect.right - bounds.left) / scale
								});
							}
						}
					}
					texts.push({
						node: node as Text,
						length: (node as Text).length,
						rects,
						revision: parent?.closest<HTMLElement>('[data-revision]')?.dataset.revision,
						selectable: !anchor && isElementSelectable(parent, element),
						presentation: Boolean(anchor)
					});
				}
				const bands: Band[] = [];
				const metrics = texts.flatMap((entry) => entry.rects);
				for (const metric of metrics.sort((a, b) => a.center - b.center)) {
					if (Number.isFinite(lineHeight) && lineHeight > 0) {
						const y =
							top +
							Math.max(0, Math.round((metric.center - top - lineHeight / 2) / lineHeight)) *
								lineHeight;
						if (!bands.some((band) => Math.abs(band.y - y) < 0.01))
							bands.push({ y, height: lineHeight, center: y + lineHeight / 2 });
					} else {
						// Zero/normal line height uses the union of text metrics on that line.
						const band = bands.find(
							(band) =>
								Math.abs(band.center - metric.center) < Math.min(band.height, metric.height) / 2
						);
						if (band) {
							const bottom = Math.max(band.y + band.height, metric.y + metric.height);
							band.y = Math.min(band.y, metric.y);
							band.height = bottom - band.y;
							band.center = band.y + band.height / 2;
						} else bands.push({ y: metric.y, height: metric.height, center: metric.center });
					}
				}
				containers.push({
					element: container,
					bands,
					carets: new Map(),
					texts: texts.map((entry) => ({
						...entry,
						rects: entry.rects.map((rect) => ({ ...rect, band: nearestBand(bands, rect.center)! }))
					}))
				});
			}
			const textIndex = containers.flatMap((container) =>
				container.texts.map((entry) => ({ entry, container }))
			);
			// Preserve exact DOM order when nested containers (e.g. `p` inside `td`/`th`) are present;
			// flat containers are already emitted in exact document order by `querySelectorAll`.
			if (hasNestedContainers) {
				textIndex.sort((a, b) =>
					a.entry.node.compareDocumentPosition(b.entry.node) & Node.DOCUMENT_POSITION_FOLLOWING
						? -1
						: 1
				);
			}
			const textPositions = new WeakMap<Text, number>();
			textIndex.forEach(({ entry }, i) => textPositions.set(entry.node, i));
			return {
				element,
				number: Number(element.dataset.pageNumber),
				containers,
				textIndex,
				textPositions
			};
		});
}

function nearestBand(bands: Band[], center: number): Band | undefined {
	return bands.reduce<Band | undefined>(
		(best, next) =>
			!best || Math.abs(next.center - center) < Math.abs(best.center - center) ? next : best,
		undefined
	);
}

function textInterval(range: Range, node: Text): [number, number] | null {
	if (!node.isConnected || !range.startContainer.isConnected || !range.endContainer.isConnected)
		return null;
	try {
		if (!range.intersectsNode(node)) return null;
		const start =
			range.startContainer === node
				? range.startOffset
				: range.comparePoint(node, 0) >= 0
					? 0
					: node.length;
		const end =
			range.endContainer === node
				? range.endOffset
				: range.comparePoint(node, node.length) <= 0
					? node.length
					: 0;
		return start < end ? [start, end] : null;
	} catch {
		return null;
	}
}

const EXCLUDED_CONTENT_SELECTOR =
	'[aria-hidden="true"], [data-document-control], [data-selection-collapsed], [data-generated="empty-hit-target"]';
const NON_SELECTABLE_SELECTOR = 'del, .select-none, [data-selection-line-anchor], [style*="user-select"]';
const FILTER_PROBE_SELECTOR = `${EXCLUDED_CONTENT_SELECTOR}, ${NON_SELECTABLE_SELECTOR}, ${TEXT_CONTAINER_SELECTOR}`;

export function createPageLayout(element: HTMLElement): PageLayout {
	let content: HTMLElement | null = null;
	for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
		if (child instanceof HTMLElement && child.classList.contains('document-page__content')) {
			content = child;
			break;
		}
	}
	return {
		element,
		content: content ?? element.querySelector<HTMLElement>('.document-page__content'),
		number: Number(element.dataset.pageNumber),
		containers: new Map()
	};
}

function getContainerLayout(
	page: PageLayout,
	container: HTMLElement,
	space: { bounds: DOMRect; scale: number }
): ContainerLayout {
	let layout = page.containers.get(container);
	if (layout) return layout;
	const style = getComputedStyle(container);
	const lineHeight = parseFloat(style.lineHeight);
	const collapsedCell =
		container.matches('td, th') &&
		getComputedStyle(container.closest('table')!).borderCollapse === 'collapse';
	const top =
		(container.getBoundingClientRect().top - space.bounds.top) / space.scale +
		parseFloat(style.borderTopWidth || '0') / (collapsedCell ? 2 : 1) +
		parseFloat(style.paddingTop || '0');
	const ancestorNonSelectable = !isElementSelectable(container, page.element);
	const hasAnySpecial = Boolean(container.querySelector(FILTER_PROBE_SELECTOR));
	layout = {
		element: container,
		top,
		lineHeight,
		bands: [],
		hasExcluded: hasAnySpecial && Boolean(container.querySelector(EXCLUDED_CONTENT_SELECTOR)),
		hasNonSelectable:
			ancestorNonSelectable ||
			(hasAnySpecial && Boolean(container.querySelector(NON_SELECTABLE_SELECTOR))),
		hasNestedContainers: hasAnySpecial && Boolean(container.querySelector(TEXT_CONTAINER_SELECTOR))
	};
	page.containers.set(container, layout);
	return layout;
}

function snapBand(container: ContainerLayout, y: number, height: number): Band {
	const center = y + height / 2;
	if (Number.isFinite(container.lineHeight) && container.lineHeight > 0) {
		const bandY =
			container.top +
			Math.max(0, Math.round((center - container.top - container.lineHeight / 2) / container.lineHeight)) *
				container.lineHeight;
		for (const band of container.bands) {
			if (Math.abs(band.y - bandY) < 0.01) return band;
		}
		const band: Band = {
			y: bandY,
			height: container.lineHeight,
			center: bandY + container.lineHeight / 2
		};
		container.bands.push(band);
		return band;
	}
	const existing = container.bands.find(
		(band) => Math.abs(band.center - center) < Math.min(band.height, height) / 2
	);
	if (existing) {
		const bottom = Math.max(existing.y + existing.height, y + height);
		existing.y = Math.min(existing.y, y);
		existing.height = bottom - existing.y;
		existing.center = existing.y + existing.height / 2;
		return existing;
	}
	const band: Band = { y, height, center };
	container.bands.push(band);
	return band;
}

function pushRangeRects(
	page: PageLayout,
	container: ContainerLayout,
	range: Range,
	space: { bounds: DOMRect; scale: number },
	kind: HighlightKind,
	contributions: MeasuredInterval[]
) {
	const { bounds, scale } = space;
	for (const rect of range.getClientRects()) {
		if (!rect.width || !rect.height) continue;
		const y = (rect.top - bounds.top) / scale;
		const height = rect.height / scale;
		const band = snapBand(container, y, height);
		contributions.push({
			page,
			container,
			band,
			left: (rect.left - bounds.left) / scale,
			right: (rect.right - bounds.left) / scale,
			kind
		});
	}
}

function isTextNodeExcluded(
	parent: HTMLElement | null,
	container: HTMLElement,
	content: Element | null
): boolean {
	if (!parent) return true;
	const anchor = parent.closest('[data-selection-line-anchor]');
	if (anchor) return true;
	const hidden = parent.closest('[aria-hidden="true"], [data-document-control]');
	if (hidden && content?.contains(hidden)) return true;
	if (
		parent.closest(
			'[data-selection-collapsed], [data-generated="empty-hit-target"]:not([data-selection-line-anchor])'
		)
	)
		return true;
	if (parent.closest(TEXT_CONTAINER_SELECTOR) !== container) return true;
	return false;
}

function measureRangeInContainer(
	page: PageLayout,
	containerEl: HTMLElement,
	range: Range,
	space: { bounds: DOMRect; scale: number },
	kind: HighlightKind,
	scratchRange: Range,
	measured: Map<ContainerLayout, MeasuredInterval[]>,
	stats?: { nodes: number; measurements: number }
) {
	if (range.collapsed) return;
	if (containerEl.closest('[data-selection-collapsed]')) return;
	const container = getContainerLayout(page, containerEl, space);
	let contributions = measured.get(container);
	if (!contributions) measured.set(container, (contributions = []));
	const content = page.content;

	// Fast path: range inside a single text node.
	if (range.startContainer === range.endContainer && range.startContainer.nodeType === Node.TEXT_NODE) {
		const parent = range.startContainer.parentElement;
		if (isTextNodeExcluded(parent, containerEl, content)) return;
		if (kind === 'native-selection' && !isElementSelectable(parent, page.element)) return;
		if (stats) {
			stats.nodes++;
			stats.measurements++;
		}
		pushRangeRects(page, container, range, space, kind, contributions);
		return;
	}

	// Fast path: container has no excluded / nested / non-selectable descendants.
	const needsFilter =
		container.hasExcluded ||
		container.hasNestedContainers ||
		(kind === 'native-selection' && container.hasNonSelectable);
	if (!needsFilter) {
		if (stats) {
			stats.nodes++;
			stats.measurements++;
		}
		pushRangeRects(page, container, range, space, kind, contributions);
		return;
	}

	// Filtered path: walk only intersecting eligible text nodes within this single container.
	const walker = document.createTreeWalker(containerEl, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const text = node as Text;
		const interval = textInterval(range, text);
		if (!interval) continue;
		const parent = text.parentElement;
		if (isTextNodeExcluded(parent, containerEl, content)) continue;
		if (kind === 'native-selection' && !isElementSelectable(parent, page.element)) continue;
		if (stats) {
			stats.nodes++;
			stats.measurements++;
		}
		scratchRange.setStart(text, interval[0]);
		scratchRange.setEnd(text, interval[1]);
		pushRangeRects(page, container, scratchRange, space, kind, contributions);
	}
}

export function measureRanges(
	pages: PageLayout[],
	ranges: readonly Range[],
	kind: HighlightKind
): MeasuredInterval[] {
	const intervals: MeasuredInterval[] = [];
	if (!ranges.length) return intervals;
	const search = kind === 'search-match' || kind === 'search-active';
	const stats = search ? { nodes: 0, measurements: 0 } : undefined;
	const memberships = ranges.map(rangePageInterval);
	const scratchRange = document.createRange();
	const innerScratchRange = document.createRange();
	const includesPage = (interval: [number, number] | undefined, number: number) =>
		interval !== undefined && number >= interval[0] && number <= interval[1];
	const closestContainer = (node: Node) =>
		(node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
			TEXT_CONTAINER_SELECTOR
		) ?? null;

	for (const page of pages) {
		if (!memberships.some((interval) => includesPage(interval, page.number))) continue;
		const space = pageSpace(page.element);
		if (!Number.isFinite(space.scale) || space.scale <= 0) continue;
		const measured = new Map<ContainerLayout, MeasuredInterval[]>();
		for (const [i, input] of ranges.entries()) {
			if (!includesPage(memberships[i], page.number)) continue;
			if (!input.startContainer.isConnected || !input.endContainer.isConnected || input.collapsed)
				continue;
			const startInPage = page.element.contains(input.startContainer);
			const endInPage = page.element.contains(input.endContainer);
			const startContainer = startInPage ? closestContainer(input.startContainer) : null;
			const endContainer = endInPage ? closestContainer(input.endContainer) : null;
			if (startContainer && startContainer === endContainer) {
				measureRangeInContainer(
					page,
					startContainer,
					input,
					space,
					kind,
					scratchRange,
					measured,
					stats
				);
				continue;
			}
			// Multi-container or cross-page range: intersect only containers on this page.
			for (const containerEl of page.element.querySelectorAll<HTMLElement>(TEXT_CONTAINER_SELECTOR)) {
				let intersects = false;
				try {
					intersects = input.intersectsNode(containerEl);
				} catch {
					continue;
				}
				if (!intersects) continue;
				scratchRange.selectNodeContents(containerEl);
				try {
					if (input.compareBoundaryPoints(Range.START_TO_START, scratchRange) > 0)
						scratchRange.setStart(input.startContainer, input.startOffset);
					if (input.compareBoundaryPoints(Range.END_TO_END, scratchRange) < 0)
						scratchRange.setEnd(input.endContainer, input.endOffset);
				} catch {
					continue;
				}
				if (!scratchRange.collapsed)
					measureRangeInContainer(
						page,
						containerEl,
						scratchRange,
						space,
						kind,
						innerScratchRange,
						measured,
						stats
					);
			}
		}
		const containers = [...measured.keys()];
		if (containers.length > 1) {
			containers.sort((a, b) =>
				a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
			);
		}
		for (const container of containers) intervals.push(...mergeIntervals(measured.get(container)!));
	}
	if (stats) {
		countSearchWork('measuredNodes', stats.nodes);
		countSearchWork('rangeMeasurements', stats.measurements);
	}
	return intervals;
}

export function measureRevisions(pages: PageLayout[]): MeasuredInterval[] {
	const result: MeasuredInterval[] = [];
	const scratchRange = document.createRange();
	for (const page of pages) {
		const revisionNodes = page.element.querySelectorAll<HTMLElement>(
			'[data-revision="added"], [data-revision="removed"]'
		);
		if (!revisionNodes.length) continue;
		const space = pageSpace(page.element);
		if (!Number.isFinite(space.scale) || space.scale <= 0) continue;
		const content = page.content;
		const measured = new Map<ContainerLayout, MeasuredInterval[]>();

		// Coalesce adjacent same-revision siblings inside the same parent into one Range per run.
		let runStart: HTMLElement | null = null;
		let runEnd: HTMLElement | null = null;
		let runRevision: 'added' | 'removed' | null = null;
		let runContainerEl: HTMLElement | null = null;

		const flush = () => {
			if (!runStart || !runEnd || !runRevision || !runContainerEl) return;
			const container = getContainerLayout(page, runContainerEl, space);
			let contributions = measured.get(container);
			if (!contributions) measured.set(container, (contributions = []));
			scratchRange.setStartBefore(runStart);
			scratchRange.setEndAfter(runEnd);
			pushRangeRects(
				page,
				container,
				scratchRange,
				space,
				runRevision === 'added' ? 'revision-added' : 'revision-removed',
				contributions
			);
			runStart = null;
			runEnd = null;
			runRevision = null;
			runContainerEl = null;
		};

		for (const node of revisionNodes) {
			const revision = node.dataset.revision;
			if (revision !== 'added' && revision !== 'removed') continue;
			if (
				node.hasAttribute('data-selection-line-anchor') ||
				node.closest('[data-selection-collapsed], [data-generated="empty-hit-target"]:not([data-selection-line-anchor])')
			)
				continue;
			const hidden = node.closest('[aria-hidden="true"], [data-document-control]');
			if (hidden && content?.contains(hidden)) continue;
			const containerEl = node.closest<HTMLElement>(TEXT_CONTAINER_SELECTOR);
			if (!containerEl || !page.element.contains(containerEl)) continue;

			if (
				runEnd &&
				runRevision === revision &&
				runContainerEl === containerEl &&
				runEnd.parentElement === node.parentElement &&
				runEnd.nextSibling === node
			) {
				runEnd = node;
			} else {
				flush();
				runStart = node;
				runEnd = node;
				runRevision = revision;
				runContainerEl = containerEl;
			}
		}
		flush();

		for (const intervals of measured.values()) result.push(...mergeIntervals(intervals));
	}
	return result;
}

function mergeIntervals(intervals: MeasuredInterval[]): MeasuredInterval[] {
	const result: MeasuredInterval[] = [];
	// Bands belong to a single container; keep each kind and owner independent.
	const bands = new Map<Band, Map<HighlightKind, Map<HTMLElement | undefined, MeasuredInterval>>>();
	for (const interval of intervals.sort((a, b) => a.band.y - b.band.y || a.left - b.left)) {
		let kinds = bands.get(interval.band);
		if (!kinds) bands.set(interval.band, (kinds = new Map()));
		let owners = kinds.get(interval.kind);
		if (!owners) kinds.set(interval.kind, (owners = new Map()));
		const last = owners.get(interval.owner);
		if (last && interval.left <= last.right + 0.01)
			last.right = Math.max(last.right, interval.right);
		else {
			const merged = { ...interval };
			result.push(merged);
			owners.set(interval.owner, merged);
		}
	}
	return result;
}

/** Subtract within vertically overlapping groups on each page before painting. */
export function resolveOverlaps(
	intervals: MeasuredInterval[],
	hoveredAnnotationId: string | null = null
): HighlightRect[] {
	const pages = new Map<PageLayout, MeasuredInterval[]>();
	for (const interval of intervals) {
		const page = pages.get(interval.page);
		if (page) page.push(interval);
		else pages.set(interval.page, [interval]);
	}
	return Array.from(pages.values()).flatMap((page) => {
		const groups: MeasuredInterval[][] = [];
		let bottom = -Infinity;
		for (const interval of page.sort((a, b) => a.band.y - b.band.y)) {
			if (interval.band.y >= bottom) {
				groups.push([]);
				bottom = -Infinity;
			}
			groups.at(-1)!.push(interval);
			bottom = Math.max(bottom, interval.band.y + interval.band.height);
		}
		return groups.flatMap((group) => subtractGroup(group, hoveredAnnotationId));
	});
}

export function compareIntervalPriority(a: MeasuredInterval, b: MeasuredInterval) {
	return (
		HIGHLIGHT_THEME[b.kind].priority - HIGHLIGHT_THEME[a.kind].priority ||
		Number(b.owner?.dataset.discussionId === 'composer') -
			Number(a.owner?.dataset.discussionId === 'composer') ||
		Number(a.owner?.dataset.annotationPriority ?? 0) -
			Number(b.owner?.dataset.annotationPriority ?? 0) ||
		(a.owner?.dataset.annotationId ?? '').localeCompare(b.owner?.dataset.annotationId ?? '')
	);
}

function subtractRect<T extends { x: number; y: number; width: number; height: number }>(
	pieces: T[],
	cover: { x: number; y: number; width: number; height: number }
): T[] {
	return pieces.flatMap((piece) => {
		const left = Math.max(piece.x, cover.x),
			right = Math.min(piece.x + piece.width, cover.x + cover.width);
		const top = Math.max(piece.y, cover.y),
			bottom = Math.min(piece.y + piece.height, cover.y + cover.height);
		if (left >= right || top >= bottom) return [piece];
		return [
			{ ...piece, height: top - piece.y },
			{ ...piece, y: bottom, height: piece.y + piece.height - bottom },
			{ ...piece, y: top, height: bottom - top, width: left - piece.x },
			{ ...piece, x: right, y: top, height: bottom - top, width: piece.x + piece.width - right }
		].filter((part) => part.width > 0 && part.height > 0);
	});
}

export function resolveRectOverlaps(rects: readonly HighlightRect[]): HighlightRect[] {
	if (rects.length <= 1) return [...rects];
	const result: HighlightRect[] = [];
	for (const rect of [...rects].sort(
		(a, b) => HIGHLIGHT_THEME[b.kind].priority - HIGHLIGHT_THEME[a.kind].priority
	)) {
		let pieces: HighlightRect[] = [rect];
		for (const cover of result) {
			pieces = subtractRect(pieces, cover);
			if (!pieces.length) break;
		}
		result.push(...pieces);
	}
	return result;
}

function formatHighlightRect(
	interval: MeasuredInterval,
	x: number,
	y: number,
	width: number,
	height: number,
	hoveredAnnotationId: string | null
): HighlightRect {
	const owner = interval.owner;
	return {
		x,
		y,
		width,
		height,
		page: interval.page.number,
		kind: interval.kind,
		...(owner
			? {
					triggerState:
						owner.dataset.annotationSelected === 'true'
							? ('selected' as const)
							: hoveredAnnotationId !== null && owner.dataset.annotationId === hoveredAnnotationId
								? ('hover' as const)
								: ('default' as const)
				}
			: {})
	};
}

function subtractGroup(
	intervals: MeasuredInterval[],
	hoveredAnnotationId: string | null
): HighlightRect[] {
	if (!intervals.length) return [];
	const sorted = intervals.sort(compareIntervalPriority);
	const firstBand = sorted[0].band;
	let uniformBand = true;
	for (let i = 1; i < sorted.length; i++) {
		const band = sorted[i].band;
		if (band !== firstBand && (band.y !== firstBand.y || band.height !== firstBand.height)) {
			uniformBand = false;
			break;
		}
	}
	// Fast O(M log M) sorted 1D interval sweep for same-band highlights (e.g. search matches).
	if (uniformBand) {
		const covered: [number, number][] = [];
		const rects: HighlightRect[] = [];
		for (const interval of sorted) {
			let left = interval.left;
			const right = interval.right;
			if (right <= left) continue;
			// Binary search for the first covered segment ending after `left`.
			let low = 0;
			let high = covered.length;
			while (low < high) {
				const mid = (low + high) >>> 1;
				if (covered[mid][1] <= left) low = mid + 1;
				else high = mid;
			}
			const startIdx = low;
			let cursor = left;
			let endIdx = startIdx;
			while (endIdx < covered.length && covered[endIdx][0] < right) {
				const [cLeft, cRight] = covered[endIdx];
				if (cLeft > cursor) {
					rects.push(
						formatHighlightRect(
							interval,
							cursor,
							interval.band.y,
							cLeft - cursor,
							interval.band.height,
							hoveredAnnotationId
						)
					);
				}
				if (cRight > cursor) cursor = cRight;
				if (cursor >= right) break;
				endIdx++;
			}
			if (cursor < right) {
				rects.push(
					formatHighlightRect(
						interval,
						cursor,
						interval.band.y,
						right - cursor,
						interval.band.height,
						hoveredAnnotationId
					)
				);
			}
			// Merge `[left, right]` into `covered` while keeping it disjoint and sorted.
			let mergeStart = startIdx;
			let mergeEnd = startIdx;
			let mergedLeft = left;
			let mergedRight = right;
			if (mergeStart > 0 && covered[mergeStart - 1][1] >= mergedLeft) {
				mergeStart--;
				mergedLeft = covered[mergeStart][0];
				mergedRight = Math.max(mergedRight, covered[mergeStart][1]);
			}
			while (mergeEnd < covered.length && covered[mergeEnd][0] <= mergedRight) {
				mergedLeft = Math.min(mergedLeft, covered[mergeEnd][0]);
				mergedRight = Math.max(mergedRight, covered[mergeEnd][1]);
				mergeEnd++;
			}
			covered.splice(mergeStart, mergeEnd - mergeStart, [mergedLeft, mergedRight]);
		}
		return rects;
	}

	type Piece = { interval: MeasuredInterval; x: number; y: number; width: number; height: number };
	const result: Piece[] = [];
	for (const interval of sorted) {
		let pieces: Piece[] = [
			{
				interval,
				x: interval.left,
				y: interval.band.y,
				width: interval.right - interval.left,
				height: interval.band.height
			}
		];
		for (const cover of result) {
			pieces = subtractRect(pieces, cover);
			if (!pieces.length) break;
		}
		result.push(...pieces);
	}
	return result.map(({ interval, x, y, width, height }) =>
		formatHighlightRect(interval, x, y, width, height, hoveredAnnotationId)
	);
}

export function selectedLineBounds(intervals: MeasuredInterval[]): DOMRect | null {
	// Measurements preserve page and container DOM order, then line order.
	const last = intervals.at(-1);
	if (!last) return null;
	const { bounds, scale } = pageSpace(last.page.element);
	const line = intervals.filter(
		(interval) => interval.container === last.container && interval.band === last.band
	);
	const left = Math.min(...line.map((interval) => interval.left)),
		right = Math.max(...line.map((interval) => interval.right));
	return new DOMRect(
		bounds.left + left * scale,
		bounds.top + last.band.y * scale,
		(right - left) * scale,
		last.band.height * scale
	);
}
