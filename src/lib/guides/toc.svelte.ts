import type { GuideTocItem } from './types';

interface HeadingRecord {
	isAboveLine: boolean;
	isIntersecting: boolean;
}

const CLICK_LOCK_FALLBACK_MS = 1500;
const HEADER_CLEARANCE_PX = 24;

function getHeaderHeight(): number {
	const header = document.querySelector<HTMLElement>('[data-app-header]');
	return header?.getBoundingClientRect().height ?? 0;
}

function getHeadingScrollTop(id: string): number | null {
	const element = document.getElementById(id);
	if (!element) return null;
	const absoluteTop = element.getBoundingClientRect().top + window.scrollY;
	return Math.max(0, absoluteTop - getHeaderHeight() - HEADER_CLEARANCE_PX);
}

export function scrollToHeading(id: string, { delayMs = 0 } = {}): void {
	const top = getHeadingScrollTop(id);
	if (top === null) return;
	const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
	const perform = () => {
		try {
			window.scrollTo({ top, behavior: reduced ? 'auto' : 'smooth' });
		} catch {
			window.scrollTo(0, top);
		}
	};
	if (delayMs > 0) {
		window.setTimeout(perform, delayMs);
	} else {
		perform();
	}
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

function resolveActiveId({
	atPageBottom,
	order,
	previous,
	records
}: {
	atPageBottom: boolean;
	order: readonly string[];
	previous: string | null;
	records: ReadonlyMap<string, HeadingRecord>;
}): string | null {
	const first = order[0];
	if (first === undefined) return null;
	if (atPageBottom) return order.at(-1) ?? first;
	const passed = order.filter((id) => records.get(id)?.isAboveLine === true);
	if (passed.length > 0) return passed.at(-1)!;
	// If we have observed headings and none are above the top line, the reader is back near the top.
	if (records.size > 0) return first;
	const fallbackPrevious = previous !== null && order.includes(previous) ? previous : null;
	return fallbackPrevious ?? first;
}

function resolveVisibleIds({
	activeId,
	atPageBottom,
	order,
	previous,
	records
}: {
	activeId: string | null;
	atPageBottom: boolean;
	order: readonly string[];
	previous: readonly string[];
	records: ReadonlyMap<string, HeadingRecord>;
}): string[] {
	const intersecting = order.filter((id) => records.get(id)?.isIntersecting === true);
	if (intersecting.length > 0) return intersecting;
	// At page bottom or back above the first heading with none intersecting, snap the pill to activeId.
	if (atPageBottom && activeId) return [activeId];
	const anyAboveLine = order.some((id) => records.get(id)?.isAboveLine === true);
	if (records.size > 0 && !anyAboveLine && activeId) return [activeId];
	const validPrevious = previous.filter((id) => order.includes(id));
	if (validPrevious.length > 0) return validPrevious;
	return activeId ? [activeId] : [];
}

function readInitialHash(): string | null {
	if (typeof window === 'undefined' || !window.location.hash) return null;
	try {
		const raw = window.location.hash.slice(1);
		return raw ? decodeURIComponent(raw) : null;
	} catch {
		return null;
	}
}

/**
 * Tracks all headings currently visible in the viewport plus the single active
 * heading so the desktop TOC can stretch a spring pill across visible sections.
 */
export class GuideTocController {
	activeId = $state<string | null>(null);
	visibleIds = $state<string[]>([]);

	#lockedId: string | null = null;
	#releaseLock: (() => void) | null = null;
	#recompute: (() => void) | null = null;

	constructor(items: readonly GuideTocItem[]) {
		const initial = items[0]?.id ?? null;
		this.activeId = initial;
		this.visibleIds = initial ? [initial] : [];
	}

	observe(items: readonly GuideTocItem[], sentinel: HTMLElement | null): () => void {
		const order = items.map((item) => item.id);
		const elements = order
			.map((id) => document.getElementById(id))
			.filter((element): element is HTMLElement => element !== null);

		if (elements.length === 0) {
			this.activeId = null;
			this.visibleIds = [];
			return () => {};
		}

		const records = new Map<string, HeadingRecord>();
		let atPageBottom = false;
		let observer: IntersectionObserver | null = null;

		const hash = readInitialHash();
		if (hash && order.includes(hash)) {
			this.activeId = hash;
			this.visibleIds = [hash];
		} else {
			this.activeId = order[0];
			this.visibleIds = [order[0]];
		}

		const recompute = () => {
			const locked = this.#lockedId;
			const nextActive =
				locked ??
				resolveActiveId({
					atPageBottom,
					order,
					previous: this.activeId,
					records
				});
			const nextVisible = locked
				? [locked]
				: resolveVisibleIds({
						activeId: nextActive,
						atPageBottom,
						order,
						previous: this.visibleIds,
						records
					});
			if (this.activeId !== nextActive) this.activeId = nextActive;
			if (!sameIds(this.visibleIds, nextVisible)) this.visibleIds = nextVisible;
		};

		this.#recompute = recompute;

		const attachObserver = () => {
			observer?.disconnect();
			const topLine = getHeaderHeight() + HEADER_CLEARANCE_PX;
			observer = new IntersectionObserver(
				(entries) => {
					for (const entry of entries) {
						if (sentinel && entry.target === sentinel) {
							atPageBottom = entry.isIntersecting;
						} else if (entry.target.id) {
							records.set(entry.target.id, {
								isAboveLine: entry.boundingClientRect.top <= topLine,
								isIntersecting: entry.isIntersecting
							});
						}
					}
					recompute();
				},
				{
					rootMargin: `-${topLine}px 0px 0px 0px`,
					threshold: [0, 1]
				}
			);
			for (const element of elements) observer.observe(element);
			if (sentinel) observer.observe(sentinel);
		};

		attachObserver();
		window.addEventListener('resize', attachObserver, { passive: true });

		return () => {
			observer?.disconnect();
			window.removeEventListener('resize', attachObserver);
			this.#releaseLock?.();
			this.#recompute = null;
		};
	}

	activate(id: string, { scroll = true, delayMs = 0 } = {}): void {
		this.#releaseLock?.();

		const targetTop = scroll ? getHeadingScrollTop(id) : null;
		const needsScroll = targetTop !== null && Math.abs(targetTop - window.scrollY) >= 2;

		if (!needsScroll) {
			this.activeId = id;
			this.visibleIds = [id];
			this.#recompute?.();
			return;
		}

		let timeoutId: number | null = null;
		const release = () => {
			window.removeEventListener('scrollend', release);
			window.removeEventListener('wheel', release);
			window.removeEventListener('touchstart', release);
			if (timeoutId !== null) {
				window.clearTimeout(timeoutId);
				timeoutId = null;
			}
			this.#releaseLock = null;
			this.#lockedId = null;
			this.#recompute?.();
		};

		this.#lockedId = id;
		this.#releaseLock = release;
		timeoutId = window.setTimeout(release, CLICK_LOCK_FALLBACK_MS);
		window.addEventListener('scrollend', release);
		window.addEventListener('wheel', release, { passive: true });
		window.addEventListener('touchstart', release, { passive: true });

		this.activeId = id;
		this.visibleIds = [id];
		scrollToHeading(id, { delayMs });
	}

	destroy(): void {
		this.#releaseLock?.();
		this.#recompute = null;
	}
}
