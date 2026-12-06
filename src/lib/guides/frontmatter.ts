import type { GuideAccent, GuideIconName, GuideRole, GuideSummary } from './types';

const VALID_ICONS = new Set<GuideIconName>([
	'file-text',
	'book-open',
	'users',
	'check-circle',
	'link',
	'chat-circle',
	'plugs-connected',
	'shield-check',
	'sliders'
]);

const VALID_ACCENTS = new Set<GuideAccent>(['warm', 'cool', 'violet']);

type RawFrontmatter = Record<string, string | string[]>;

function stripQuotes(value: string): string {
	const trimmed = value.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"))
	) {
		return trimmed.slice(1, -1);
	}
	return trimmed;
}

function parseFrontmatter(raw: string, sourcePath: string): { meta: RawFrontmatter; body: string } {
	const normalized = raw.replace(/\r\n?/g, '\n');
	if (!normalized.startsWith('---\n')) {
		throw new Error(`Guide ${sourcePath} must start with YAML frontmatter.`);
	}
	const endIndex = normalized.indexOf('\n---\n', 4);
	if (endIndex === -1) {
		throw new Error(`Guide ${sourcePath} has unterminated frontmatter.`);
	}
	const header = normalized.slice(4, endIndex);
	const body = normalized.slice(endIndex + 5).trim();
	const meta: RawFrontmatter = {};
	for (const rawLine of header.split('\n')) {
		const line = rawLine.trim();
		if (!line || line.startsWith('#')) continue;
		const colon = line.indexOf(':');
		if (colon === -1) continue;
		const key = line.slice(0, colon).trim();
		const value = line.slice(colon + 1).trim();
		if (value.startsWith('[') && value.endsWith(']')) {
			meta[key] = value
				.slice(1, -1)
				.split(',')
				.map((entry) => stripQuotes(entry))
				.filter(Boolean);
		} else {
			meta[key] = stripQuotes(value);
		}
	}
	return { meta, body };
}

function requireString(meta: RawFrontmatter, key: string, sourcePath: string): string {
	const value = meta[key];
	if (typeof value !== 'string' || !value.trim()) {
		throw new Error(`Guide ${sourcePath} is missing required frontmatter field "${key}".`);
	}
	return value.trim();
}

function optionalString(meta: RawFrontmatter, key: string): string | undefined {
	const value = meta[key];
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function parseIcons(
	meta: RawFrontmatter,
	sourcePath: string
): readonly [GuideIconName, GuideIconName] {
	const raw = meta.icons;
	if (!Array.isArray(raw) || raw.length !== 2) {
		return ['file-text', 'check-circle'];
	}
	const [first, second] = raw;
	if (!VALID_ICONS.has(first as GuideIconName) || !VALID_ICONS.has(second as GuideIconName)) {
		throw new Error(`Guide ${sourcePath} specifies an unsupported icon name in frontmatter.`);
	}
	return [first as GuideIconName, second as GuideIconName];
}

function parseLabels(meta: RawFrontmatter): readonly [string, string] {
	const raw = meta.labels;
	if (Array.isArray(raw) && raw.length === 2) {
		return [raw[0], raw[1]];
	}
	return ['Guide', 'Walkthrough'];
}

function parseAccent(meta: RawFrontmatter): GuideAccent {
	const raw = optionalString(meta, 'accent');
	if (raw && VALID_ACCENTS.has(raw as GuideAccent)) {
		return raw as GuideAccent;
	}
	return 'warm';
}

export function extractGuideFrontmatter(
	raw: string,
	role: GuideRole,
	sourcePath: string
): { summary: GuideSummary; body: string } {
	const { meta, body } = parseFrontmatter(raw, sourcePath);
	const slug = requireString(meta, 'slug', sourcePath);
	const title = requireString(meta, 'title', sourcePath);
	const description = requireString(meta, 'description', sourcePath);
	const orderRaw = requireString(meta, 'order', sourcePath);
	const order = Number(orderRaw);
	if (!Number.isFinite(order)) {
		throw new Error(`Guide ${sourcePath} has invalid numeric "order": ${orderRaw}`);
	}

	return {
		body,
		summary: {
			role,
			slug,
			title,
			description,
			order,
			heroImage: optionalString(meta, 'heroImage'),
			heroAlt: optionalString(meta, 'heroAlt'),
			accent: parseAccent(meta),
			icons: parseIcons(meta, sourcePath),
			labels: parseLabels(meta)
		}
	};
}
