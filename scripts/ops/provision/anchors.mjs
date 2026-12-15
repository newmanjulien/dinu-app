import { parseContractMarkdown, stripInlineMarkdown } from './contract-markdown.mjs';

/**
 * @typedef {import('../../../src/lib/document/source/source-model').SourceBlock} SourceBlock
 * @typedef {import('../../../src/lib/document/source/source-model').SourcePoint} SourcePoint
 * @typedef {import('../../../src/lib/document/source/source-model').SourceRange} SourceRange
 * @typedef {import('../../../src/lib/playbook/model').TemplateItem} TemplateItem
 * @typedef {import('../../../src/lib/discussions/validators').DiscussionAnchor} DiscussionAnchor
 * @typedef {import('./bundle.mjs').ProvisionBundle} ProvisionBundle
 * @typedef {import('./bundle.mjs').AnnotatedNote} AnnotatedNote
 */

export const DEFAULT_REP_INSTRUCTION_SUMMARY =
	'Standard contract template. Review key terms with the buyer before sharing.';

/**
 * Default rep welcome comment. The count is the number of green-highlighted buyer guidance triggers.
 * @param {number} count
 */
export function defaultRepCommentText(count) {
	return `Hi! We found ${count} ${count === 1 ? 'place' : 'places'} where a short explanation would avoid legal pushback. Scroll down and click on the text that's highlighted in green.`;
}

/**
 * Normalize a character for forgiving quote matching (smart quotes, dashes, whitespace).
 * @param {string} ch
 */
function normalizeChar(ch) {
	if (ch === '\u2018' || ch === '\u2019' || ch === '\u2032') return "'";
	if (ch === '\u201C' || ch === '\u201D' || ch === '\u2033') return '"';
	if (ch === '\u2013' || ch === '\u2014') return '-';
	if (/\s/u.test(ch)) return ' ';
	return ch;
}

/**
 * Normalize a quote string identically to the document corpus.
 * @param {string} raw
 */
function normalizeQuote(raw) {
	const stripped = stripInlineMarkdown(raw);
	let out = '';
	let lastSpace = false;
	for (const ch of stripped) {
		const norm = normalizeChar(ch);
		if (norm === ' ') {
			if (out.length > 0 && !lastSpace) {
				out += ' ';
				lastSpace = true;
			}
		} else {
			out += norm;
			lastSpace = false;
		}
	}
	return out.trim();
}

/**
 * Build a normalized linear text index across all paragraph SourceBlocks so quotes
 * can be matched with forgiving punctuation/whitespace and mapped back to exact SourcePoints.
 * @param {readonly SourceBlock[]} blocks
 */
function buildMatchCorpus(blocks) {
	let normalized = '';
	/** @type {{ sourceKey: string; offset: number; nextOffset: number }[]} */
	const positions = [];
	let lastWasSpace = true;

	for (const block of blocks) {
		if (block.kind !== 'paragraph') continue;
		if (normalized.length > 0 && !lastWasSpace) {
			normalized += ' ';
			// Synthetic separator between paragraphs cannot be a match start/end
			positions.push({ sourceKey: '', offset: -1, nextOffset: -1 });
			lastWasSpace = true;
		}
		for (const atom of block.content) {
			if (atom.kind !== 'text') continue;
			for (let offset = 0; offset < atom.text.length; offset += 1) {
				const norm = normalizeChar(atom.text[offset]);
				if (norm === ' ') {
					if (!lastWasSpace) {
						normalized += ' ';
						positions.push({ sourceKey: atom.sourceKey, offset, nextOffset: offset + 1 });
						lastWasSpace = true;
					}
				} else {
					normalized += norm;
					positions.push({ sourceKey: atom.sourceKey, offset, nextOffset: offset + 1 });
					lastWasSpace = false;
				}
			}
		}
	}

	return { normalized, positions };
}

/**
 * Extract the exact verbatim text from blocks between two SourcePoints (inclusive-exclusive).
 * @param {readonly SourceBlock[]} blocks
 * @param {SourceRange} range
 */
function extractRangeText(blocks, range) {
	/** @type {string[]} */
	const parts = [];
	let capturing = false;
	for (const block of blocks) {
		if (block.kind !== 'paragraph') continue;
		for (const atom of block.content) {
			if (atom.kind !== 'text') continue;
			const isStart = atom.sourceKey === range.start.sourceKey;
			const isEnd = atom.sourceKey === range.end.sourceKey;
			if (isStart && isEnd) {
				return atom.text.slice(range.start.offset, range.end.offset);
			}
			if (isStart) {
				capturing = true;
				parts.push(atom.text.slice(range.start.offset));
			} else if (isEnd) {
				parts.push(atom.text.slice(0, range.end.offset));
				return parts.join('\n');
			} else if (capturing) {
				parts.push(atom.text);
			}
		}
	}
	return parts.join('\n');
}

/**
 * Resolve a quoted string against the corpus into an exact SourceRange and span indices.
 * @param {ReturnType<typeof buildMatchCorpus>} corpus
 * @param {readonly SourceBlock[]} blocks
 * @param {AnnotatedNote} note
 * @param {string} sourceFile
 */
function resolveQuote(corpus, blocks, note, sourceFile) {
	const needle = normalizeQuote(note.quote);
	if (!needle) {
		throw new Error(`${sourceFile} [${note.label}]: quote is empty after normalization.`);
	}

	/** @type {number[]} */
	const matches = [];
	let searchFrom = 0;
	while (searchFrom <= corpus.normalized.length) {
		const idx = corpus.normalized.indexOf(needle, searchFrom);
		if (idx < 0) break;
		matches.push(idx);
		searchFrom = idx + 1;
	}

	if (matches.length === 0) {
		const preview = note.quote.length > 100 ? `${note.quote.slice(0, 100)}...` : note.quote;
		throw new Error(`${sourceFile} [${note.label}]: quote not found in contract.md: "${preview}"`);
	}

	let matchIndex;
	if (note.occurrence !== undefined) {
		if (note.occurrence > matches.length) {
			throw new Error(
				`${sourceFile} [${note.label}]: requested Occurrence: ${note.occurrence}, but quote only matched ${matches.length} time(s).`
			);
		}
		matchIndex = matches[note.occurrence - 1];
	} else if (matches.length > 1) {
		const preview = note.quote.length > 100 ? `${note.quote.slice(0, 100)}...` : note.quote;
		throw new Error(
			`${sourceFile} [${note.label}]: quote matched ${matches.length} times in contract.md ("${preview}"). Use a longer unique quote or add "Occurrence: N".`
		);
	} else {
		matchIndex = matches[0];
	}

	const endCharIndex = matchIndex + needle.length - 1;
	const startPos = corpus.positions[matchIndex];
	const endPos = corpus.positions[endCharIndex];
	if (!startPos?.sourceKey || !endPos?.sourceKey) {
		throw new Error(
			`${sourceFile} [${note.label}]: matched quote landed on a synthetic paragraph boundary.`
		);
	}

	/** @type {SourceRange} */
	const range = {
		start: { sourceKey: startPos.sourceKey, offset: startPos.offset },
		end: { sourceKey: endPos.sourceKey, offset: endPos.nextOffset }
	};

	return {
		range,
		spanStart: matchIndex,
		spanEnd: matchIndex + needle.length,
		exactQuote: extractRangeText(blocks, range)
	};
}

/**
 * Build the complete Convex provisioning payload from a parsed bundle.
 * @param {ProvisionBundle} bundle
 */
export function buildProvisionPayload(bundle) {
	const { blocks, titleBlock } = parseContractMarkdown(bundle.contractMarkdown);
	const titleAtom = titleBlock.content.find((atom) => atom.kind === 'text');
	if (!titleAtom) {
		throw new Error('Title block in contract.md has no text content.');
	}

	const corpus = buildMatchCorpus(blocks);

	/** @type {TemplateItem[]} */
	const items = [
		{
			audience: 'rep',
			approvalPolicy: { kind: 'none' },
			trigger: {
				id: 'trigger-rep-title',
				target: {
					kind: 'text',
					range: {
						start: { sourceKey: titleAtom.sourceKey, offset: 0 },
						end: { sourceKey: titleAtom.sourceKey, offset: titleAtom.text.length }
					}
				}
			},
			instructions: {
				summary: DEFAULT_REP_INSTRUCTION_SUMMARY
			},
			concessions: []
		}
	];

	// Track occupied spans for playbook triggers so overlapping quotes fail with section labels.
	const titleStart = corpus.positions.findIndex((pos) => pos.sourceKey === titleAtom.sourceKey);
	let titleEnd = titleStart;
	while (
		titleEnd >= 0 &&
		titleEnd < corpus.positions.length &&
		corpus.positions[titleEnd].sourceKey === titleAtom.sourceKey
	) {
		titleEnd += 1;
	}
	/** @type {{ label: string; start: number; end: number }[]} */
	const occupiedSpans =
		titleStart >= 0
			? [{ label: 'automatic rep instruction (# Title)', start: titleStart, end: titleEnd }]
			: [];

	for (const [index, note] of bundle.buyerGuidance.entries()) {
		const resolved = resolveQuote(corpus, blocks, note, 'buyer-guidance.md');
		for (const existing of occupiedSpans) {
			if (resolved.spanStart < existing.end && existing.start < resolved.spanEnd) {
				throw new Error(
					`buyer-guidance.md [${note.label}]: quote overlaps with [${existing.label}]. Playbook triggers must not overlap; pick distinct non-overlapping spans.`
				);
			}
		}
		occupiedSpans.push({
			label: note.label,
			start: resolved.spanStart,
			end: resolved.spanEnd
		});

		items.push({
			audience: 'buyer',
			trigger: {
				id: `trigger-buyer-${index + 1}`,
				target: {
					kind: 'text',
					range: resolved.range
				}
			},
			explanation: note.body
		});
	}

	/** @type {{ label: string; anchor: DiscussionAnchor; text: string }[]} */
	const comments =
		bundle.comments.length > 0
			? bundle.comments.map((note) => {
					const resolved = resolveQuote(corpus, blocks, note, 'comments.md');
					return {
						label: note.label,
						anchor: {
							start: { kind: 'source', point: resolved.range.start },
							end: { kind: 'source', point: resolved.range.end },
							quote: resolved.exactQuote
						},
						text: note.body
					};
				})
			: [
					{
						label: 'Default rep welcome comment (# Title)',
						anchor: {
							start: {
								kind: 'source',
								point: { sourceKey: titleAtom.sourceKey, offset: 0 }
							},
							end: {
								kind: 'source',
								point: { sourceKey: titleAtom.sourceKey, offset: titleAtom.text.length }
							},
							quote: titleAtom.text
						},
						text: defaultRepCommentText(bundle.buyerGuidance.length)
					}
				];

	return {
		account: bundle.account,
		blocks,
		items,
		comments
	};
}
