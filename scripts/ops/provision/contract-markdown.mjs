/**
 * @typedef {import('../../../src/lib/document/source/source-model').SourceBlock} SourceBlock
 */

/**
 * Strip inline markdown syntax into plain text while preserving URLs and legal punctuation.
 * @param {string} raw
 */
export function stripInlineMarkdown(raw) {
	let text = raw.replace(/\r\n?/gu, '\n');
	// Markdown links: [label](url) -> label
	text = text.replace(/\[([^\]]+)\]\(([^)\s]+(?:\s+"[^"]*")?)\)/gu, '$1');
	// Inline code: `code` -> code
	text = text.replace(/`([^`]+)`/gu, '$1');
	// Bold: **text** or __text__
	text = text.replace(/\*\*([\s\S]+?)\*\*/gu, '$1');
	text = text.replace(/(^|[^\w])__([\s\S]+?)__(?=[^\w]|$)/gu, '$1$2');
	// Italic: *text* or _text_ (avoiding underscores inside identifiers/URLs)
	text = text.replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/gu, '$1');
	text = text.replace(/(^|[^\w])_([^_\n]+?)_(?=[^\w]|$)/gu, '$1$2');
	// Unescape common markdown backslash escapes
	text = text.replace(/\\([\\`*_{}[\]()#+\-.!|>])/gu, '$1');
	return text.replace(/[ \t]+/gu, ' ').trim();
}

/** @param {string} line */
function isHorizontalRule(line) {
	return /^(?:[-*_]\s*){3,}$/u.test(line.trim());
}

/** @param {string} line */
function isTableSeparator(line) {
	const trimmed = line.trim();
	if (!trimmed.includes('|')) return false;
	const cells = splitTableRow(trimmed);
	return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/u.test(cell));
}

/** @param {string} line */
function splitTableRow(line) {
	let trimmed = line.trim();
	if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
	if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
	return trimmed.split('|').map((cell) => stripInlineMarkdown(cell));
}

/**
 * Parse contract markdown into canonical SourceBlock[] for Convex template storage.
 * @param {string} markdown
 * @returns {{ blocks: SourceBlock[]; titleBlock: Extract<SourceBlock, { kind: 'paragraph' }> }}
 */
export function parseContractMarkdown(markdown) {
	const lines = markdown.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n').split('\n');
	/** @type {SourceBlock[]} */
	const blocks = [];
	/** @type {Extract<SourceBlock, { kind: 'paragraph' }> | null} */
	let titleBlock = null;
	let blockCounter = 0;
	let sourceCounter = 0;

	/**
	 * @param {'title' | 'heading' | 'body'} role
	 * @param {string} text
	 */
	function pushParagraph(role, text) {
		const cleaned = stripInlineMarkdown(text);
		if (!cleaned) return;
		blockCounter += 1;
		sourceCounter += 1;
		/** @type {Extract<SourceBlock, { kind: 'paragraph' }>} */
		const block = {
			kind: 'paragraph',
			blockKey: `block-${blockCounter}`,
			order: blocks.length,
			role,
			content: [
				{
					kind: 'text',
					sourceKey: `text-${sourceCounter}`,
					text: cleaned
				}
			]
		};
		if (role === 'title' && !titleBlock) titleBlock = block;
		blocks.push(block);
	}

	/** @param {string[][]} rows */
	function pushTable(rows) {
		if (!rows.length) return;
		const width = Math.max(...rows.map((row) => row.length));
		const normalized = rows.map((row) =>
			Array.from({ length: width }, (_, index) => row[index] ?? '')
		);
		blockCounter += 1;
		blocks.push({
			kind: 'table',
			blockKey: `block-${blockCounter}`,
			order: blocks.length,
			headerRowCount: normalized.length > 1 ? 1 : 0,
			rows: normalized
		});
	}

	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		const trimmed = line.trim();
		if (!trimmed || isHorizontalRule(trimmed)) {
			i += 1;
			continue;
		}

		const headingMatch = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/u);
		if (headingMatch) {
			const level = headingMatch[1].length;
			const role = level === 1 && !titleBlock ? 'title' : 'heading';
			pushParagraph(role, headingMatch[2]);
			i += 1;
			continue;
		}

		// Markdown pipe table: header line followed by separator line
		if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
			const rows = [splitTableRow(trimmed)];
			i += 2;
			while (i < lines.length) {
				const rowLine = lines[i].trim();
				if (!rowLine || !rowLine.includes('|')) break;
				rows.push(splitTableRow(rowLine));
				i += 1;
			}
			pushTable(rows);
			continue;
		}

		// Collect contiguous paragraph lines until blank line, heading, rule, or table start
		/** @type {string[]} */
		const paragraphLines = [];
		while (i < lines.length) {
			const current = lines[i];
			const currentTrimmed = current.trim();
			if (!currentTrimmed || isHorizontalRule(currentTrimmed)) break;
			if (/^#{1,6}\s+/u.test(currentTrimmed)) break;
			if (
				currentTrimmed.includes('|') &&
				i + 1 < lines.length &&
				isTableSeparator(lines[i + 1])
			) {
				break;
			}
			paragraphLines.push(currentTrimmed);
			i += 1;
		}
		pushParagraph('body', paragraphLines.join(' '));
	}

	if (!blocks.length) {
		throw new Error('contract.md produced no blocks.');
	}
	if (!titleBlock) {
		throw new Error(
			'contract.md must start with a level-1 markdown heading (# Contract Title) to identify the contract title.'
		);
	}

	return { blocks, titleBlock };
}
