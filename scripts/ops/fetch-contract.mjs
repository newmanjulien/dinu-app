import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * @typedef {{
 *   tagName: string;
 *   textContent: string | null;
 *   children: Iterable<HtmlElement>;
 *   querySelectorAll(selector: string): Iterable<HtmlElement>;
 *   remove(): void;
 * }} HtmlElement
 */

/**
 * @typedef {{
 *   title: string;
 *   body: HtmlElement | null;
 *   querySelector(selector: string): HtmlElement | null;
 *   querySelectorAll(selector: string): Iterable<HtmlElement>;
 * }} HtmlDocument
 */

/**
 * @typedef {new (html: string, options?: { url?: string }) => { window: { document: HtmlDocument } }} JsdomConstructor
 */

const CHROME_SELECTORS = [
	'script',
	'style',
	'noscript',
	'svg',
	'iframe',
	'nav',
	'header',
	'footer',
	'aside',
	'form',
	'button',
	'[aria-hidden="true"]',
	'[role="navigation"]',
	'[role="banner"]',
	'[role="contentinfo"]',
	'[role="complementary"]'
].join(', ');

const BLOCK_TAGS = new Set([
	'ADDRESS',
	'ARTICLE',
	'BLOCKQUOTE',
	'DD',
	'DETAILS',
	'DIV',
	'DL',
	'DT',
	'FIELDSET',
	'FIGCAPTION',
	'FIGURE',
	'H1',
	'H2',
	'H3',
	'H4',
	'H5',
	'H6',
	'HR',
	'LI',
	'MAIN',
	'OL',
	'P',
	'PRE',
	'SECTION',
	'TABLE',
	'UL'
]);

/** @param {string[]} argv */
function parseArgs(argv) {
	const [rawUrl, outPath, ...rest] = argv;
	if (!rawUrl || !outPath || rest.length > 0 || rawUrl.startsWith('--') || outPath.startsWith('--')) {
		throw new Error('Usage: npm run ops:fetch-contract -- <https-url> <output-contract.md>');
	}
	const url = new URL(rawUrl);
	if (url.protocol !== 'https:' && url.protocol !== 'http:') {
		throw new Error(`Unsupported URL protocol: ${url.protocol}`);
	}
	return { url: url.toString(), outPath: path.resolve(outPath) };
}

/** @param {string} text */
function cleanText(text) {
	return text.replace(/\u00A0/gu, ' ').replace(/\s+/gu, ' ').trim();
}

/** @param {HtmlElement} el */
function hasBlockChild(el) {
	for (const child of el.children) {
		if (BLOCK_TAGS.has(child.tagName)) return true;
	}
	return false;
}

/**
 * Convert an HTML table element into a Markdown pipe table.
 * @param {HtmlElement} table
 * @returns {string | null}
 */
function tableToMarkdown(table) {
	const trs = Array.from(table.querySelectorAll('tr'));
	/** @type {string[][]} */
	const rows = [];
	for (const tr of trs) {
		const cells = Array.from(tr.querySelectorAll('th, td')).map((cell) =>
			cleanText(cell.textContent ?? '').replace(/\|/gu, '\\|')
		);
		if (cells.some(Boolean)) rows.push(cells);
	}
	if (rows.length === 0) return null;
	const width = Math.max(...rows.map((row) => row.length));
	const padded = rows.map((row) => Array.from({ length: width }, (_, i) => row[i] ?? ''));
	const header = `| ${padded[0].join(' | ')} |`;
	const sep = `| ${Array.from({ length: width }, () => '---').join(' | ')} |`;
	const body = padded.slice(1).map((row) => `| ${row.join(' | ')} |`);
	return [header, sep, ...body].join('\n');
}

/**
 * Walk a DOM container and collect clean Markdown blocks.
 * @param {HtmlElement} root
 * @returns {string[]}
 */
function extractBlocks(root) {
	/** @type {string[]} */
	const blocks = [];

	/** @param {HtmlElement} el */
	function visit(el) {
		const tag = el.tagName;
		if (tag === 'TABLE') {
			const md = tableToMarkdown(el);
			if (md) blocks.push(md);
			return;
		}
		if (/^H[1-6]$/u.test(tag)) {
			const text = cleanText(el.textContent ?? '');
			if (!text) return;
			const level = Math.min(Number(tag[1]), 3);
			blocks.push(`${'#'.repeat(level)} ${text}`);
			return;
		}
		if (tag === 'P' || tag === 'PRE') {
			const text = cleanText(el.textContent ?? '');
			if (text) blocks.push(text);
			return;
		}
		if (tag === 'LI') {
			if (hasBlockChild(el)) {
				for (const child of el.children) visit(child);
			} else {
				const text = cleanText(el.textContent ?? '');
				if (text) blocks.push(text);
			}
			return;
		}
		if (hasBlockChild(el)) {
			for (const child of el.children) visit(child);
			return;
		}
		const text = cleanText(el.textContent ?? '');
		if (text) blocks.push(text);
	}

	visit(root);
	return blocks;
}

/**
 * Detect common anti-bot / CAPTCHA challenge pages so we fail clearly rather than writing junk.
 * @param {string} title
 * @param {string} text
 */
function looksLikeBotChallenge(title, text) {
	const t = title.toLowerCase();
	if (t.includes('just a moment') || t.includes('attention required')) return true;
	if (text.length < 600 && /cloudflare|verify you are human|captcha|enable javascript and cookies/iu.test(text)) {
		return true;
	}
	return false;
}

const { url, outPath } = parseArgs(process.argv.slice(2));

const response = await fetch(url, {
	headers: {
		'User-Agent': 'Mozilla/5.0 (compatible; DinuContractFetcher/1.0)',
		Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9'
	},
	signal: AbortSignal.timeout(30_000)
});

if (!response.ok) {
	throw new Error(`Failed to fetch ${url}: HTTP ${response.status} ${response.statusText}`);
}

const html = await response.text();
const jsdomModule = /** @type {{ JSDOM: JsdomConstructor }} */ (
	await import(/** @type {string} */ ('jsdom'))
);
const dom = new jsdomModule.JSDOM(html, { url });
const { document } = dom.window;

const pageTitle = cleanText(document.title ?? '');
for (const node of document.querySelectorAll(CHROME_SELECTORS)) {
	node.remove();
}

const root =
	document.querySelector('main') ??
	document.querySelector('article') ??
	document.querySelector('[role="main"]') ??
	document.body;

if (!root) {
	throw new Error(`Could not find HTML body in ${url}.`);
}

const blocks = extractBlocks(root);
const joined = blocks.join('\n\n');

if (looksLikeBotChallenge(pageTitle, joined)) {
	throw new Error(
		`Blocked by an anti-bot/CAPTCHA challenge at ${url}. Save or copy the contract text manually instead.`
	);
}
if (joined.length < 200) {
	throw new Error(
		`Extracted very little text (${joined.length} chars) from ${url}. The page may be client-side JS-rendered — open it in a browser and save/copy the text instead.`
	);
}

// Ensure the output starts with a level-1 heading if the page didn't have an <h1>.
const hasH1 = blocks.some((block) => /^#\s+/u.test(block));
const finalMarkdown = hasH1
	? `${joined}\n`
	: `# ${pageTitle || 'Contract'}\n\n${joined}\n`;

await mkdir(path.dirname(outPath), { recursive: true });
await writeFile(outPath, finalMarkdown, 'utf8');

console.log(`Fetched contract from ${url}`);
console.log(`  Output: ${outPath}`);
console.log(`  Blocks: ${blocks.length} (${finalMarkdown.length} chars)`);
