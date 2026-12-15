import { isTextTarget } from '$lib/document/source/source-model';
import { fragmentKey, type InlineToken, type PageFragment } from '$lib/document/pagination/types';

// INVARIANT: Visible token `<span>` elements are load-bearing DOM boundaries for native
// selection, source provenance mapping, range highlights, and profileMode parity.
// This builder is the single source of truth shared by LayoutProfileSurface and DocumentPage.
const tokenMeta = new WeakMap<HTMLElement, InlineToken>();

export function getTokenMeta(element: HTMLElement): InlineToken | undefined {
	return tokenMeta.get(element);
}

export interface RenderBlockOptions {
	collapsed?: boolean;
	/** Preserve layout markup while suppressing global IDs and interactive semantics. */
	profileMode?: boolean;
	interactive?: boolean;
}

export function blockTagName(fragment: PageFragment): 'h1' | 'h2' | 'p' | 'table' {
	if (fragment.type === 'table') return 'table';
	return fragment.role === 'title' ? 'h1' : fragment.role === 'heading' ? 'h2' : 'p';
}

function visualRange(token: InlineToken) {
	return token.visualSource && isTextTarget(token.visualSource)
		? token.visualSource.range
		: undefined;
}

function appendTableCells(
	doc: Document,
	rowElement: HTMLTableRowElement,
	tag: 'th' | 'td',
	cells: readonly { readonly tokens: readonly InlineToken[] }[],
	rowIndex: number
) {
	for (let cellIndex = 0; cellIndex < cells.length; cellIndex++) {
		const cell = doc.createElement(tag);
		if (tag === 'th') cell.setAttribute('scope', 'col');
		cell.setAttribute('data-source-row', String(rowIndex));
		cell.setAttribute('data-source-cell', String(cellIndex));
		for (const token of cells[cellIndex].tokens) {
			if (token.lineAnchor) {
				const span = doc.createElement('span');
				span.className = 'select-none';
				span.setAttribute('aria-hidden', 'true');
				span.setAttribute('data-selection-line-anchor', '');
				span.textContent = token.value;
				cell.appendChild(span);
			} else {
				cell.appendChild(doc.createTextNode(token.value));
			}
		}
		rowElement.appendChild(cell);
	}
}

export function populateBlockElement(
	element: HTMLElement,
	fragment: PageFragment,
	options: RenderBlockOptions = {}
): void {
	const { collapsed = false, profileMode = false, interactive = true } = options;
	const doc = element.ownerDocument;
	const isContinuation = Boolean(fragment.interval?.start);
	const marginBefore = `${isContinuation ? 0 : (fragment.gapBefore ?? 0)}px`;

	element.setAttribute('data-block-key', fragment.blockKey);
	if (collapsed) element.setAttribute('data-selection-collapsed', '');
	else element.removeAttribute('data-selection-collapsed');
	element.setAttribute('data-source-fragment-key', fragmentKey(fragment));
	element.style.setProperty('--document-block-margin-before', marginBefore);

	if (fragment.type === 'paragraph') {
		let className = 'document-block focus:outline-none';
		if (fragment.role !== 'body') className += ' document-heading';
		else className += ' document-paragraph';
		if (fragment.role === 'title') className += ' is-title';
		if (fragment.isFinal) className += ' is-final';
		element.className = className;

		if (!profileMode && !isContinuation && fragment.anchor) {
			element.id = fragment.anchor;
			if (interactive) element.setAttribute('tabindex', '-1');
			else element.removeAttribute('tabindex');
		} else {
			element.removeAttribute('id');
			element.removeAttribute('tabindex');
		}

		const content = doc.createDocumentFragment();
		const startIndex = fragment.interval?.start ?? 0;
		let currentRevision: 'normal' | 'removed' | 'added' = 'normal';
		let container: DocumentFragment | HTMLElement = content;

		for (let i = 0; i < fragment.tokens.length; i++) {
			const token = fragment.tokens[i];
			const revision = token.revision ?? 'normal';
			if (revision !== currentRevision) {
				currentRevision = revision;
				if (revision === 'normal') {
					container = content;
				} else if (revision === 'removed') {
					const del = doc.createElement('del');
					del.className = 'select-none';
					content.appendChild(del);
					container = del;
				} else {
					const ins = doc.createElement('ins');
					ins.className = 'no-underline';
					content.appendChild(ins);
					container = ins;
				}
			}

			const span = doc.createElement('span');
			span.setAttribute('data-document-token', '');
			if (token.lineAnchor) span.className = 'select-none';

			if (!profileMode) {
				tokenMeta.set(span, token);
				span.setAttribute('data-selection-token-index', String(startIndex + i));
				if (token.lineAnchor) {
					span.setAttribute('data-selection-line-anchor', '');
					span.setAttribute('aria-hidden', 'true');
				}
				if (token.source) {
					span.setAttribute('data-source-start-key', token.source.start.sourceKey);
					span.setAttribute('data-source-start-offset', String(token.source.start.offset));
					span.setAttribute('data-source-end-key', token.source.end.sourceKey);
					span.setAttribute('data-source-end-offset', String(token.source.end.offset));
				}
				const visual = visualRange(token);
				if (visual) {
					span.setAttribute('data-visual-source-start-key', visual.start.sourceKey);
					span.setAttribute('data-visual-source-start-offset', String(visual.start.offset));
					span.setAttribute('data-visual-source-end-key', visual.end.sourceKey);
					span.setAttribute('data-visual-source-end-offset', String(visual.end.offset));
				}
				if (token.discussion) {
					span.setAttribute('data-discussion-offset', String(token.discussion.offset));
					if (token.discussion.atomic) span.setAttribute('data-discussion-atomic', 'true');
				}
				if (token.sourceKind !== undefined) span.setAttribute('data-source-kind', token.sourceKind);
				if (token.generated !== undefined) span.setAttribute('data-generated', token.generated);
				if (token.revision !== undefined) span.setAttribute('data-revision', token.revision);
			}

			span.textContent = token.value;
			container.appendChild(span);
		}
		element.replaceChildren(content);
		return;
	}

	let className = 'document-block document-table';
	if (fragment.isFinal) className += ' is-final';
	if (fragment.variant === 'signature') className += ' signature-table';
	element.className = className;
	if (fragment.columnWidths) element.style.tableLayout = 'fixed';
	else element.style.removeProperty('table-layout');

	const content = doc.createDocumentFragment();
	if (fragment.columnWidths) {
		const colgroup = doc.createElement('colgroup');
		for (const width of fragment.columnWidths) {
			const col = doc.createElement('col');
			col.style.width = `${width}px`;
			colgroup.appendChild(col);
		}
		content.appendChild(colgroup);
	}

	const thead = doc.createElement('thead');
	for (let rowIndex = 0; rowIndex < fragment.headerRowCount; rowIndex++) {
		const tr = doc.createElement('tr');
		appendTableCells(doc, tr, 'th', fragment.rows[rowIndex], rowIndex);
		thead.appendChild(tr);
	}
	content.appendChild(thead);

	const tbody = doc.createElement('tbody');
	const bodyStart = fragment.interval?.start ?? 0;
	for (let rowIndex = fragment.headerRowCount; rowIndex < fragment.rows.length; rowIndex++) {
		const tr = doc.createElement('tr');
		appendTableCells(doc, tr, 'td', fragment.rows[rowIndex], bodyStart + rowIndex);
		tbody.appendChild(tr);
	}
	content.appendChild(tbody);
	element.replaceChildren(content);
}

export function renderBlockFragment(
	doc: Document,
	fragment: PageFragment,
	options: RenderBlockOptions = {}
): HTMLElement {
	const element = doc.createElement(blockTagName(fragment));
	populateBlockElement(element, fragment, options);
	return element;
}

export interface SyncBlockParams {
	fragment: PageFragment;
	collapsed: boolean;
	interactive: boolean;
}

/** Svelte action mounting an immutable PageFragment directly without per-word reactive effects. */
export function syncBlockElement(element: HTMLElement, initial: SyncBlockParams) {
	let current = initial;
	populateBlockElement(element, current.fragment, {
		collapsed: current.collapsed,
		interactive: current.interactive
	});
	return {
		update(next: SyncBlockParams) {
			if (next.fragment === current.fragment && next.collapsed === current.collapsed) {
				if (next.interactive !== current.interactive && next.fragment.type === 'paragraph') {
					const hasAnchor = Boolean(!next.fragment.interval?.start && next.fragment.anchor);
					if (hasAnchor && next.interactive) element.setAttribute('tabindex', '-1');
					else element.removeAttribute('tabindex');
				}
				current = next;
				return;
			}
			current = next;
			populateBlockElement(element, next.fragment, {
				collapsed: next.collapsed,
				interactive: next.interactive
			});
		}
	};
}
