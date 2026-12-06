import { extractGuideFrontmatter } from './frontmatter';
import type { GuideBlock, GuideDocument, GuideInline, GuideRole, GuideTocItem } from './types';

function slugifyHeading(text: string): string {
	return (
		text
			.toLowerCase()
			.replace(/[’'`]/g, '')
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '') || 'section'
	);
}

function plainTextFromInlines(nodes: readonly GuideInline[]): string {
	return nodes
		.map((node) => {
			switch (node.kind) {
				case 'text':
					return node.value;
				case 'emphasis':
				case 'strike':
				case 'link':
					return plainTextFromInlines(node.children);
			}
		})
		.join('');
}

function isExternalHref(href: string): boolean {
	return /^https?:\/\//i.test(href);
}

function isSafeHref(href: string): boolean {
	const trimmed = href.trim();
	return (
		trimmed.startsWith('/') ||
		trimmed.startsWith('#') ||
		/^https?:\/\//i.test(trimmed) ||
		/^mailto:/i.test(trimmed)
	);
}

function isWhitespace(char: string | undefined): boolean {
	return char === undefined || /\s/.test(char);
}

function findMatchingParen(text: string, openIndex: number): number {
	let depth = 0;
	for (let i = openIndex; i < text.length; i++) {
		if (text[i] === '\\' && i + 1 < text.length) {
			i += 1;
			continue;
		}
		if (text[i] === '(') depth += 1;
		else if (text[i] === ')') {
			depth -= 1;
			if (depth === 0) return i;
		}
	}
	return -1;
}

function findClosingEmphasis(text: string, openIndex: number): number {
	for (let i = openIndex + 1; i < text.length; i++) {
		if (text[i] === '\\' && i + 1 < text.length) {
			i += 1;
			continue;
		}
		if (text[i] === '*' && !isWhitespace(text[i - 1])) {
			return i;
		}
	}
	return -1;
}

export function parseInline(text: string): GuideInline[] {
	const nodes: GuideInline[] = [];
	const pushText = (value: string) => {
		if (!value) return;
		const previous = nodes.at(-1);
		if (previous?.kind === 'text') {
			nodes[nodes.length - 1] = { kind: 'text', value: previous.value + value };
		} else {
			nodes.push({ kind: 'text', value });
		}
	};

	let i = 0;
	while (i < text.length) {
		// Escaped punctuation
		if (text[i] === '\\' && i + 1 < text.length) {
			pushText(text[i + 1]);
			i += 2;
			continue;
		}

		// Link: [label](href) supporting balanced parentheses in href
		if (text[i] === '[') {
			const closeBracket = text.indexOf(']', i + 1);
			if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
				const closeParen = findMatchingParen(text, closeBracket + 1);
				if (closeParen !== -1) {
					const label = text.slice(i + 1, closeBracket);
					const href = text.slice(closeBracket + 2, closeParen).trim();
					if (isSafeHref(href)) {
						nodes.push({
							kind: 'link',
							href,
							children: parseInline(label),
							external: isExternalHref(href)
						});
						i = closeParen + 1;
						continue;
					}
				}
			}
		}

		// Strikethrough: ~~text~~
		if (text.startsWith('~~', i) && !isWhitespace(text[i + 2])) {
			const end = text.indexOf('~~', i + 2);
			if (end !== -1 && end > i + 2 && !isWhitespace(text[end - 1])) {
				nodes.push({ kind: 'strike', children: parseInline(text.slice(i + 2, end)) });
				i = end + 2;
				continue;
			}
		}

		// Italic: *text* (flanking whitespace check avoids matching literal `2 * 3 * 4`)
		if (text[i] === '*' && !isWhitespace(text[i + 1])) {
			const end = findClosingEmphasis(text, i);
			if (end !== -1 && end > i + 1) {
				nodes.push({ kind: 'emphasis', children: parseInline(text.slice(i + 1, end)) });
				i = end + 1;
				continue;
			}
		}

		pushText(text[i]);
		i += 1;
	}

	return nodes;
}

function parseDirectiveAttributes(attrString: string): Record<string, string | true> {
	const attrs: Record<string, string | true> = {};
	const regex = /([a-zA-Z0-9_-]+)(?:="([^"]*)"|='([^']*)')?/g;
	for (const match of attrString.matchAll(regex)) {
		const [, key, doubleQuoted, singleQuoted] = match;
		attrs[key] = doubleQuoted ?? singleQuoted ?? true;
	}
	return attrs;
}

function parseStandaloneFigure(line: string): GuideBlock | null {
	const match = line.match(/^!\[([^\]]*)\]\(([^\s)]+)\)$/);
	if (!match) return null;
	const [, rawAlt, src] = match;
	const wide = rawAlt.endsWith('|wide');
	const alt = (wide ? rawAlt.slice(0, -5) : rawAlt).trim();
	return {
		kind: 'figure',
		src: src.trim(),
		alt,
		wide
	};
}

function parseVideoDirective(line: string): GuideBlock | null {
	const match = line.match(/^::video\{([^}]*)\}$/);
	if (!match) return null;
	const attrs = parseDirectiveAttributes(match[1]);
	const id = typeof attrs.id === 'string' ? attrs.id.trim() : '';
	const title = typeof attrs.title === 'string' ? attrs.title.trim() : 'Walkthrough video';
	if (!id) return null;
	return {
		kind: 'video',
		id,
		title,
		poster: typeof attrs.poster === 'string' ? attrs.poster.trim() : undefined,
		wide: attrs.wide === true || attrs.wide === 'true'
	};
}

function isBlockStarter(lines: readonly string[], index: number): boolean {
	const trimmed = lines[index].trim();
	if (!trimmed) return true;
	if (/^#{2,3}\s+/.test(trimmed)) return true;
	if (/^([-*_])\1{2,}$/.test(trimmed)) return true;
	if (parseStandaloneFigure(trimmed) !== null) return true;
	return parseVideoDirective(trimmed) !== null;
}

export function parseGuideMarkdown(
	raw: string,
	role: GuideRole,
	sourcePath: string
): GuideDocument {
	const { summary, body } = extractGuideFrontmatter(raw, role, sourcePath);
	const lines = body.split('\n');
	const blocks: GuideBlock[] = [];
	const toc: GuideTocItem[] = [];
	const seenIds = new Map<string, number>();

	const uniqueHeadingId = (text: string) => {
		const base = slugifyHeading(text);
		const count = seenIds.get(base) ?? 0;
		seenIds.set(base, count + 1);
		return count === 0 ? base : `${base}-${count + 1}`;
	};

	let i = 0;
	while (i < lines.length) {
		const trimmed = lines[i].trim();

		if (!trimmed) {
			i += 1;
			continue;
		}

		// Divider
		if (/^([-*_])\1{2,}$/.test(trimmed)) {
			blocks.push({ kind: 'divider' });
			i += 1;
			continue;
		}

		// Heading (H2 / H3)
		const headingMatch = trimmed.match(/^(#{2,3})\s+(.+)$/);
		if (headingMatch) {
			const depth = headingMatch[1].length as 2 | 3;
			const children = parseInline(headingMatch[2].trim());
			const text = plainTextFromInlines(children);
			const id = uniqueHeadingId(text);
			blocks.push({ kind: 'heading', depth, id, text, children });
			toc.push({ id, title: text, depth });
			i += 1;
			continue;
		}

		// Standalone image figure
		const figure = parseStandaloneFigure(trimmed);
		if (figure) {
			blocks.push(figure);
			i += 1;
			continue;
		}

		// Video directive
		const video = parseVideoDirective(trimmed);
		if (video) {
			blocks.push(video);
			i += 1;
			continue;
		}

		// Paragraph
		const paragraphLines: string[] = [trimmed];
		i += 1;
		while (i < lines.length && !isBlockStarter(lines, i)) {
			paragraphLines.push(lines[i].trim());
			i += 1;
		}
		blocks.push({ kind: 'paragraph', children: parseInline(paragraphLines.join(' ')) });
	}

	return {
		...summary,
		toc,
		blocks
	};
}
