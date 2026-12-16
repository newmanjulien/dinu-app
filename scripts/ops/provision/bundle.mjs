import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * @typedef {{
 *   companyName: string;
 *   repName: string;
 *   contractTitle: string;
 * }} AccountSpec
 */

/**
 * @typedef {{
 *   label: string;
 *   quote: string;
 *   body: string;
 *   occurrence?: number;
 * }} AnnotatedNote
 */

/**
 * @typedef {{
 *   dir: string;
 *   account: AccountSpec;
 *   contractMarkdown: string;
 *   buyerGuidance: AnnotatedNote[];
 *   comments: AnnotatedNote[];
 * }} ProvisionBundle
 */

/** @param {string} filePath */
async function readOptionalFile(filePath) {
	try {
		return await readFile(filePath, 'utf8');
	} catch (error) {
		if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
		throw error;
	}
}

/** @param {string} raw */
function unquoteYamlValue(raw) {
	const trimmed = raw.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"))
	) {
		return trimmed.slice(1, -1).trim();
	}
	return trimmed;
}

export const DEFAULT_REP_NAME = 'Julien Newman';
export const DEFAULT_CONTRACT_TITLE = 'Demo';
export const DEMO_EMAIL_DOMAIN = 'dinu.co';

/**
 * Generated rep email for a demo company: `<companyname>@dinu.co`, then `<companyname>2@dinu.co`, ...
 * @param {string} companyName
 * @param {number} [attempt] 1-based; attempts after the first append the number.
 */
export function demoRepEmail(companyName, attempt = 1) {
	const localPart = companyName
		.normalize('NFKD')
		.toLowerCase()
		.replace(/[^a-z0-9]/gu, '');
	if (!localPart)
		throw new Error(
			`account.md companyName "${companyName}" has no letters or digits to build a rep email from.`
		);
	return `${localPart}${attempt > 1 ? attempt : ''}@${DEMO_EMAIL_DOMAIN}`;
}

/**
 * Parse account.md frontmatter or key: value lines.
 * @param {string} markdown
 * @returns {AccountSpec}
 */
export function parseAccountMarkdown(markdown) {
	const normalized = markdown
		.replace(/^\uFEFF/u, '')
		.replace(/\r\n?/gu, '\n')
		.trim();
	const frontmatterMatch = normalized.match(/^---\n([\s\S]*?)\n---(?:\n[\s\S]*)?$/u);
	const body = frontmatterMatch ? frontmatterMatch[1] : normalized;
	/** @type {Record<string, string>} */
	const fields = {};
	for (const line of body.split('\n')) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;
		const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.+)$/u);
		if (!match) continue;
		const key = match[1].toLowerCase().replace(/[-_]/gu, '');
		fields[key] = unquoteYamlValue(match[2]);
	}

	const companyName = (fields.companyname ?? fields.company ?? '').trim();
	const repName = (fields.repname ?? fields.name ?? DEFAULT_REP_NAME).trim();
	const contractTitle = (
		fields.contracttitle ??
		fields.contract ??
		fields.title ??
		DEFAULT_CONTRACT_TITLE
	).trim();

	if (!companyName) throw new Error('account.md is missing required field: companyName');
	if (companyName.length > 120)
		throw new Error('account.md companyName must be 120 characters or fewer.');
	if (!repName) throw new Error('account.md repName cannot be empty.');
	if (repName.length > 32) throw new Error('account.md repName must be 32 characters or fewer.');
	if (fields.repemail !== undefined || fields.email !== undefined)
		throw new Error('account.md must not set repEmail; it is generated as <companyname>@dinu.co.');
	demoRepEmail(companyName);
	if (!contractTitle) throw new Error('account.md contractTitle cannot be empty.');
	if (contractTitle.length > 200)
		throw new Error('account.md contractTitle must be 200 characters or fewer.');

	return { companyName, repName, contractTitle };
}

/**
 * Parse buyer-guidance.md or comments.md sections.
 * Each section starts with `##` or `###`, contains a `> quote` block, optional `Occurrence: N`, and body text.
 * @param {string} markdown
 * @param {string} filename
 * @returns {AnnotatedNote[]}
 */
export function parseAnnotatedNotesMarkdown(markdown, filename) {
	const lines = markdown
		.replace(/^\uFEFF/u, '')
		.replace(/\r\n?/gu, '\n')
		.split('\n');
	/** @type {{ label: string; lines: string[] }[]} */
	const sections = [];
	/** @type {{ label: string; lines: string[] } | null} */
	let current = null;

	for (const line of lines) {
		const trimmed = line.trim();
		const sectionHeading = trimmed.match(/^#{2,3}\s+(.+?)\s*#*$/u);
		if (sectionHeading) {
			current = { label: sectionHeading[1].trim(), lines: [] };
			sections.push(current);
			continue;
		}
		if (current) current.lines.push(line);
	}

	/** @type {AnnotatedNote[]} */
	const notes = [];
	for (const section of sections) {
		/** @type {string[]} */
		const quoteLines = [];
		/** @type {string[]} */
		const bodyLines = [];
		/** @type {number | undefined} */
		let occurrence;
		let inQuote = false;
		let finishedQuote = false;

		for (const rawLine of section.lines) {
			const trimmed = rawLine.trim();
			if (!inQuote && !finishedQuote && !trimmed) {
				continue;
			}
			if (!finishedQuote && trimmed.startsWith('>')) {
				inQuote = true;
				const content = trimmed.replace(/^>\s?/u, '').trim();
				if (content) quoteLines.push(content);
				continue;
			}
			if (inQuote && !trimmed) {
				inQuote = false;
				finishedQuote = true;
				continue;
			}
			if (inQuote && trimmed) {
				inQuote = false;
				finishedQuote = true;
			}

			const occComment = trimmed.match(/^<!--\s*occurrence\s*:\s*(\d+)\s*-->$/iu);
			const occLine = trimmed.match(/^occurrence\s*:\s*(\d+)$/iu);
			const occMatch = occComment ?? occLine;
			if (occMatch && bodyLines.every((line) => !line.trim())) {
				occurrence = Number(occMatch[1]);
				if (!Number.isSafeInteger(occurrence) || occurrence < 1) {
					throw new Error(`${filename} [${section.label}]: Occurrence must be a positive integer.`);
				}
				continue;
			}

			bodyLines.push(rawLine);
		}

		const quote = quoteLines.join(' ').replace(/\s+/gu, ' ').trim();
		const body = bodyLines.join('\n').trim();
		if (!quote) {
			throw new Error(
				`${filename} [${section.label}]: missing blockquote (> verbatim quote from contract.md).`
			);
		}
		if (!body) {
			throw new Error(`${filename} [${section.label}]: missing explanation/comment body text.`);
		}
		notes.push({
			label: section.label,
			quote,
			body,
			...(occurrence !== undefined ? { occurrence } : {})
		});
	}

	return notes;
}

/**
 * Load and parse a provisioning bundle directory.
 * @param {string} dirPath
 * @returns {Promise<ProvisionBundle>}
 */
export async function loadProvisionBundle(dirPath) {
	const dir = path.resolve(dirPath);
	const [accountRaw, contractRaw, guidanceRaw, commentsRaw] = await Promise.all([
		readOptionalFile(path.join(dir, 'account.md')),
		readOptionalFile(path.join(dir, 'contract.md')),
		readOptionalFile(path.join(dir, 'buyer-guidance.md')),
		readOptionalFile(path.join(dir, 'comments.md'))
	]);

	if (accountRaw === null) {
		throw new Error(`Missing required file: ${path.join(dir, 'account.md')}`);
	}
	if (contractRaw === null) {
		throw new Error(`Missing required file: ${path.join(dir, 'contract.md')}`);
	}

	return {
		dir,
		account: parseAccountMarkdown(accountRaw),
		contractMarkdown: contractRaw,
		buyerGuidance:
			guidanceRaw === null ? [] : parseAnnotatedNotesMarkdown(guidanceRaw, 'buyer-guidance.md'),
		comments: commentsRaw === null ? [] : parseAnnotatedNotesMarkdown(commentsRaw, 'comments.md')
	};
}
