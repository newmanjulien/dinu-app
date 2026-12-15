import type { DiscussionAnchor, DiscussionPoint } from './validators';
import type { ResolvedRun } from '../document/model';
import { getTokenMeta } from '../document/render-dom';
import { runOffset, runPoint } from './anchors';
import { readSelectedDomEnvelope } from '../document/selection/dom-selection';

function tokenRun(token: HTMLElement): ResolvedRun | null {
	const meta = getTokenMeta(token);
	if (meta) {
		return {
			text: meta.value,
			source: meta.source,
			discussion: meta.discussion,
			sourceKind: meta.sourceKind,
			generated: meta.generated
		};
	}
	try {
		const source =
			token.dataset.sourceStartKey && token.dataset.sourceEndKey
				? {
						start: {
							sourceKey: token.dataset.sourceStartKey,
							offset: Number(token.dataset.sourceStartOffset)
						},
						end: {
							sourceKey: token.dataset.sourceEndKey,
							offset: Number(token.dataset.sourceEndOffset)
						}
					}
				: undefined;
		const discussion =
			token.dataset.discussionOrigin && token.dataset.discussionOffset !== undefined
				? {
						origin: JSON.parse(token.dataset.discussionOrigin) as NonNullable<
							ResolvedRun['generatedOrigin']
						>,
						offset: Number(token.dataset.discussionOffset),
						...(token.dataset.discussionAtomic === 'true' ? { atomic: true as const } : {})
					}
				: undefined;
		return {
			text: token.textContent ?? '',
			source,
			discussion,
			sourceKind: token.dataset.sourceKind as ResolvedRun['sourceKind'],
			generated: token.dataset.generated as ResolvedRun['generated']
		};
	} catch {
		return null;
	}
}

function concessionKey(origin: { itemId: string; concessionId: string; changeIndex: number }) {
	return `${origin.itemId}:${origin.concessionId}:${origin.changeIndex}`;
}

type TokenEntry = { token: HTMLElement; run: ResolvedRun; paragraph: number };
type RawPageToken = { token: HTMLElement; run: ResolvedRun; blockKey: string };
export type DiscussionDomIndex = {
	entries: TokenEntry[];
	sources: Map<string, number[]>;
	concessions: Map<string, number[]>;
};

function isExcludedGenerated(generated: string | undefined) {
	return generated === 'number' || generated === 'separator' || generated === 'empty-hit-target';
}

function scanDiscussionTokens(container: HTMLElement): RawPageToken[] {
	const raw: RawPageToken[] = [];
	const content = container.classList.contains('document-page')
		? (() => {
				for (let child = container.firstElementChild; child; child = child.nextElementSibling) {
					if (child instanceof HTMLElement && child.classList.contains('document-page__content'))
						return child;
				}
				return null;
			})()
		: null;

	if (content) {
		for (let block = content.firstElementChild; block; block = block.nextElementSibling) {
			if (!(block instanceof HTMLElement)) continue;
			if (block.tagName === 'TABLE' || block.getAttribute('aria-hidden') === 'true') continue;
			const blockKey = block.dataset.blockKey ?? '';
			for (let child = block.firstElementChild; child; child = child.nextElementSibling) {
				if (!(child instanceof HTMLElement)) continue;
				if (child.tagName === 'DEL' || child.getAttribute('aria-hidden') === 'true') continue;
				if (child.hasAttribute('data-document-token')) {
					if (
						child.dataset.revision === 'removed' ||
						isExcludedGenerated(child.dataset.generated) ||
						!child.textContent
					)
						continue;
					const run = tokenRun(child);
					if (run) raw.push({ token: child, run, blockKey });
					continue;
				}
				if (child.tagName === 'INS') {
					for (let span = child.firstElementChild; span; span = span.nextElementSibling) {
						if (!(span instanceof HTMLElement) || !span.hasAttribute('data-document-token'))
							continue;
						if (
							span.getAttribute('aria-hidden') === 'true' ||
							span.dataset.revision === 'removed' ||
							isExcludedGenerated(span.dataset.generated) ||
							!span.textContent
						)
							continue;
						const run = tokenRun(span);
						if (run) raw.push({ token: span, run, blockKey });
					}
				}
			}
		}
		return raw;
	}

	for (const token of container.querySelectorAll<HTMLElement>('[data-document-token]')) {
		if (
			token.closest('[aria-hidden="true"],del,[data-revision="removed"],table') ||
			isExcludedGenerated(token.dataset.generated) ||
			!token.textContent
		)
			continue;
		const run = tokenRun(token);
		if (!run) continue;
		const blockKey = token.closest<HTMLElement>('[data-block-key]')?.dataset.blockKey ?? '';
		raw.push({ token, run, blockKey });
	}
	return raw;
}

function appendRawTokens(
	index: DiscussionDomIndex,
	paragraphKeys: Map<string, number>,
	raw: readonly RawPageToken[]
) {
	for (const { token, run, blockKey } of raw) {
		let paragraph = paragraphKeys.get(blockKey);
		if (paragraph === undefined) {
			paragraph = paragraphKeys.size;
			paragraphKeys.set(blockKey, paragraph);
		}
		const entryIndex = index.entries.length;
		index.entries.push({ token, run, paragraph });
		if (run.discussion) {
			const key = concessionKey(run.discussion.origin),
				list = index.concessions.get(key) ?? [];
			list.push(entryIndex);
			index.concessions.set(key, list);
		} else if (!run.generated && run.source) {
			const key = run.source.start.sourceKey,
				list = index.sources.get(key) ?? [];
			list.push(entryIndex);
			index.sources.set(key, list);
		}
	}
}

export function indexDiscussionDom(root: HTMLElement): DiscussionDomIndex {
	const index: DiscussionDomIndex = {
		entries: [],
		sources: new Map(),
		concessions: new Map()
	};
	appendRawTokens(index, new Map(), scanDiscussionTokens(root));
	return index;
}

type DomRevisionLike = {
	layoutEpoch?: string;
	pages?: readonly { number: number }[];
};

function collectMountedPages(root: HTMLElement): { number: number; element: HTMLElement }[] {
	const pages: { number: number; element: HTMLElement }[] = [];
	const stack = root.querySelector<HTMLElement>('.page-stack') ?? root;
	for (let child = stack.firstElementChild; child; child = child.nextElementSibling) {
		if (child instanceof HTMLElement && child.classList.contains('document-page')) {
			pages.push({ number: Number(child.dataset.pageNumber), element: child });
		}
	}
	if (!pages.length) {
		for (const element of root.querySelectorAll<HTMLElement>('.document-page')) {
			pages.push({ number: Number(element.dataset.pageNumber), element });
		}
	}
	return pages;
}

/** Incrementally indexes mounted pages so progressive appends only scan newly mounted pages. */
export class DiscussionDomCache {
	private root: HTMLElement | undefined;
	private renderRevision: unknown;
	private domRevision: unknown;
	private layoutEpoch: string | undefined;
	private pageCache = new Map<
		number,
		{ element: HTMLElement; pageModel: unknown; tokens: RawPageToken[] }
	>();
	private builtPageNumbers: number[] = [];
	private paragraphKeys = new Map<string, number>();
	private built: DiscussionDomIndex | undefined;

	read(root: HTMLElement, renderRevision: unknown, domRevision: unknown): DiscussionDomIndex {
		const revision =
			domRevision && typeof domRevision === 'object' ? (domRevision as DomRevisionLike) : undefined;
		const domPages = Array.isArray(revision?.pages) ? revision.pages : undefined;
		const layoutEpoch = typeof revision?.layoutEpoch === 'string' ? revision.layoutEpoch : undefined;
		const mounted = collectMountedPages(root);

		if (!mounted.length) {
			if (
				!this.built ||
				this.root !== root ||
				this.renderRevision !== renderRevision ||
				this.domRevision !== domRevision
			) {
				this.clear();
				this.root = root;
				this.renderRevision = renderRevision;
				this.domRevision = domRevision;
				this.built = indexDiscussionDom(root);
			}
			return this.built;
		}

		const reset =
			this.root !== root ||
			this.renderRevision !== renderRevision ||
			(layoutEpoch !== undefined && this.layoutEpoch !== layoutEpoch) ||
			(!domPages && this.domRevision !== domRevision);
		if (reset) {
			this.clear();
			this.root = root;
			this.renderRevision = renderRevision;
			this.layoutEpoch = layoutEpoch;
		}
		this.domRevision = domRevision;

		const pageModelByNumber = domPages
			? new Map(domPages.map((page) => [page.number, page]))
			: undefined;
		const mountedSet = new Set<number>();
		let dirtyFrom = mounted.length;

		for (let i = 0; i < mounted.length; i++) {
			const { number, element } = mounted[i];
			mountedSet.add(number);
			const pageModel = pageModelByNumber ? pageModelByNumber.get(number) : domRevision;
			const cached = this.pageCache.get(number);
			const unchanged = cached && cached.element === element && cached.pageModel === pageModel;
			if (!unchanged) {
				this.pageCache.set(number, {
					element,
					pageModel,
					tokens: scanDiscussionTokens(element)
				});
				if (i < dirtyFrom) dirtyFrom = i;
			} else if (i >= this.builtPageNumbers.length || this.builtPageNumbers[i] !== number) {
				if (i < dirtyFrom) dirtyFrom = i;
			}
		}

		let removed = false;
		for (const number of this.pageCache.keys()) {
			if (!mountedSet.has(number)) {
				this.pageCache.delete(number);
				removed = true;
			}
		}

		if (
			this.built &&
			!removed &&
			mounted.length === this.builtPageNumbers.length &&
			dirtyFrom === mounted.length
		) {
			return this.built;
		}

		// Strictly append-only: reuse the existing entries and maps and append only the new tail pages.
		if (
			this.built &&
			!removed &&
			mounted.length > this.builtPageNumbers.length &&
			dirtyFrom >= this.builtPageNumbers.length
		) {
			for (let i = this.builtPageNumbers.length; i < mounted.length; i++) {
				const number = mounted[i].number;
				appendRawTokens(this.built, this.paragraphKeys, this.pageCache.get(number)!.tokens);
				this.builtPageNumbers.push(number);
			}
			return this.built;
		}

		// Structural replacement or page removal: rebuild combined index from cached per-page tokens.
		const index: DiscussionDomIndex = {
			entries: [],
			sources: new Map(),
			concessions: new Map()
		};
		const paragraphKeys = new Map<string, number>();
		const builtPageNumbers: number[] = [];
		for (const { number } of mounted) {
			appendRawTokens(index, paragraphKeys, this.pageCache.get(number)!.tokens);
			builtPageNumbers.push(number);
		}
		this.built = index;
		this.paragraphKeys = paragraphKeys;
		this.builtPageNumbers = builtPageNumbers;
		return index;
	}

	clear() {
		this.root = undefined;
		this.renderRevision = undefined;
		this.domRevision = undefined;
		this.layoutEpoch = undefined;
		this.pageCache.clear();
		this.builtPageNumbers = [];
		this.paragraphKeys.clear();
		this.built = undefined;
	}
}

export function captureDiscussionAnchor(
	root: HTMLElement,
	range: Range,
	entries = indexDiscussionDom(root).entries
): DiscussionAnchor | null {
	if (!root.contains(range.startContainer) || !root.contains(range.endContainer) || range.collapsed)
		return null;
	// Validate the whole native selection, including text outside indexed paragraph tokens.
	// Otherwise table text can silently disappear from the anchor and target another passage.
	const eligible = new Set(entries.map(({ token }) => token));
	const ancestor = range.commonAncestorContainer;
	const scope =
		ancestor.nodeType === Node.ELEMENT_NODE ? (ancestor as Element) : ancestor.parentElement;
	if (
		!scope ||
		scope.closest('table') ||
		[...scope.querySelectorAll('table')].some((table) => range.intersectsNode(table)) ||
		!readSelectedDomEnvelope(root, range, (text) => {
			const parent = text.parentElement;
			if (!parent) return false;
			if (parent.closest('[aria-hidden="true"],del,[data-revision="removed"]')) return true;
			const token = parent.closest<HTMLElement>('[data-document-token]');
			if (
				token &&
				['number', 'separator', 'empty-hit-target'].includes(token.dataset.generated ?? '')
			)
				return true;
			return Boolean(token && eligible.has(token));
		})
	)
		return null;
	let start: DiscussionAnchor['start'] | null = null,
		end: DiscussionAnchor['end'] | null = null,
		quote = '',
		previous: number | undefined;
	for (const { token, run, paragraph } of entries) {
		if (!range.intersectsNode(token)) continue;
		let from = 0,
			to = run.text.length;
		if (token.contains(range.startContainer)) {
			const before = range.cloneRange();
			before.selectNodeContents(token);
			before.setEnd(range.startContainer, range.startOffset);
			from = before.toString().length;
		}
		if (token.contains(range.endContainer)) {
			const before = range.cloneRange();
			before.selectNodeContents(token);
			before.setEnd(range.endContainer, range.endOffset);
			to = before.toString().length;
		}
		if (from >= to) continue;
		const a = runPoint(run, from),
			b = runPoint(run, to);
		if (!a || !b) return null;
		if (start && paragraph !== previous) quote += '\n'.repeat(paragraph - previous!);
		start ??= a;
		end = b;
		quote += run.text.slice(from, to);
		previous = paragraph;
	}
	return start && end && quote.trim() && quote.length <= 20_000 ? { start, end, quote } : null;
}

/** Verify that a captured range matches the saved anchor quote, tolerating cross-reference
 * and clause-number renumbering (e.g. "Section 5" -> "Section 6", "2." -> "3.") in O(N) time. */
function matchesQuoteWithReferences(
	slice: readonly TokenEntry[],
	startOffset: number,
	endOffset: number,
	savedQuote: string
): boolean {
	const literals: string[] = [''];
	let hasRenumberable = false;
	let previousParagraph: number | undefined;
	for (let i = 0; i < slice.length; i++) {
		const { run, paragraph } = slice[i];
		const from = i === 0 ? startOffset : 0;
		const to = i === slice.length - 1 ? endOffset : run.text.length;
		if (from >= to) continue;
		if (previousParagraph !== undefined && paragraph !== previousParagraph) {
			literals[literals.length - 1] += '\n'.repeat(paragraph - previousParagraph);
		}
		previousParagraph = paragraph;
		if (run.sourceKind === 'reference' || run.sourceKind === 'number' || run.discussion?.atomic) {
			hasRenumberable = true;
			literals.push('');
		} else {
			literals[literals.length - 1] += run.text.slice(from, to);
		}
	}
	if (!hasRenumberable) return false;
	const first = literals[0];
	const last = literals[literals.length - 1];
	if (!savedQuote.startsWith(first) || !savedQuote.endsWith(last)) return false;
	let pos = first.length;
	const limit = savedQuote.length - last.length;
	if (pos >= limit) return false;

	// Each gap between literals matches [^\n]+ (at least one non-newline char).
	// If a middle literal contains '\n' at offset `segNl`, it can match only at `lineEnd - segNl`;
	// otherwise the earliest match >= pos + 1 on the current line strictly dominates later matches.
	let nextNl = savedQuote.indexOf('\n', pos);
	for (let i = 1; i < literals.length - 1; i++) {
		const segment = literals[i];
		if (nextNl >= 0 && nextNl < pos) nextNl = savedQuote.indexOf('\n', pos);
		const lineEnd = nextNl < 0 || nextNl > limit ? limit : nextNl;
		if (!segment) {
			if (pos + 1 >= lineEnd) return false;
			pos += 1;
			continue;
		}
		const segNl = segment.indexOf('\n');
		if (segNl >= 0) {
			if (lineEnd === limit || savedQuote[lineEnd] !== '\n') return false;
			const found = lineEnd - segNl;
			if (found < pos + 1 || found + segment.length > limit) return false;
			if (!savedQuote.startsWith(segment, found)) return false;
			pos = found + segment.length;
		} else {
			const found = savedQuote.indexOf(segment, pos + 1);
			if (found < 0 || found + segment.length > lineEnd) return false;
			pos = found + segment.length;
		}
	}
	if (pos >= limit) return false;
	if (nextNl >= 0 && nextNl < pos) nextNl = savedQuote.indexOf('\n', pos);
	return nextNl < 0 || nextNl >= limit;
}

export function discussionDomRange(
	root: HTMLElement,
	anchor: DiscussionAnchor,
	index = indexDiscussionDom(root)
): Range | null {
	const endpoint = (point: DiscussionPoint, ending: boolean) => {
		const candidates =
			point.kind === 'source'
				? index.sources.get(point.point.sourceKey)
				: index.concessions.get(concessionKey(point));
		for (const i of candidates ?? []) {
			const entry = index.entries[i],
				offset = runOffset(entry.run, point);
			if (
				offset === null ||
				(!ending && offset === entry.run.text.length) ||
				entry.token.childNodes.length !== 1 ||
				entry.token.firstChild?.nodeType !== Node.TEXT_NODE
			)
				continue;
			return { i, node: entry.token.firstChild, offset };
		}
		return null;
	};
	const start = endpoint(anchor.start, false),
		end = endpoint(anchor.end, true);
	if (!start || !end || end.i < start.i) return null;
	const range = document.createRange();
	range.setStart(start.node, start.offset);
	range.setEnd(end.node, end.offset);
	const slice = index.entries.slice(start.i, end.i + 1);
	const captured = captureDiscussionAnchor(root, range, slice);
	if (!captured) return null;
	if (captured.quote === anchor.quote) return range;
	return matchesQuoteWithReferences(slice, start.offset, end.offset, anchor.quote) ? range : null;
}
