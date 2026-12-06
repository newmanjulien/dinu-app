import { getDocumentViewportMetrics } from '../document-viewport';
import { PAGE_FORMAT } from '../pagination/page-format';

export interface InitialRevealGeometry {
	viewportTop: number;
	viewportBottom: number;
	pageTop: number;
	pageHeight: number;
	pageGap: number;
}

/** A closed prefix covering the visible region and a small bounded scroll buffer. */
export function initialRevealPageCount(geometry: InitialRevealGeometry): number {
	const { viewportTop, viewportBottom, pageTop, pageHeight, pageGap } = geometry;
	if (
		![viewportTop, viewportBottom, pageTop, pageHeight, pageGap].every(Number.isFinite) ||
		viewportBottom <= viewportTop ||
		pageHeight <= 0 ||
		pageGap < 0
	)
		return 1;
	const buffer = Math.min(128, (viewportBottom - viewportTop) * 0.15, pageHeight * 0.2);
	const extent = Math.max(0, viewportBottom - pageTop) + buffer;
	return Math.max(1, Math.ceil((extent + pageGap) / (pageHeight + pageGap)));
}

/** Read the loading stage, which remains measurable while its page content is hidden. */
export function readInitialRevealGeometry(
	stage?: HTMLElement | null,
	initialScrollTop?: number
): InitialRevealGeometry {
	let viewport = getDocumentViewportMetrics(stage);
	const bounds = stage?.getBoundingClientRect();
	const measured = Boolean(bounds?.width && stage?.offsetWidth);
	const scale = measured ? bounds!.width / stage!.offsetWidth : 1;
	const scroller = viewport.scroller;
	const scrollScale = scroller?.offsetHeight
		? scroller.getBoundingClientRect().height / scroller.offsetHeight
		: 1;
	const currentScrollTop = scroller?.scrollTop ?? 0;
	const desiredScrollTop = initialScrollTop ?? currentScrollTop;
	if (viewport.bottom <= viewport.top) viewport = getDocumentViewportMetrics();
	return {
		viewportTop: viewport.top,
		viewportBottom: viewport.bottom,
		pageTop: measured
			? bounds!.top + (currentScrollTop - desiredScrollTop) * scrollScale
			: viewport.top - desiredScrollTop,
		pageHeight: PAGE_FORMAT.height * scale,
		pageGap: PAGE_FORMAT.gap * scale
	};
}
