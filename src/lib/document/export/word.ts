import { strToU8, zipSync } from 'fflate/browser';
import { NUMBERING_PART, numberingXml } from './numbering';
import type { ExportBlock } from './content';
import {
	DOCUMENT_FORMAT,
	DOCUMENT_WORD_STYLES as styles,
	documentFlowRole,
	DocumentSpacing,
	pixelsToTwips
} from '../format';

export const DOCX_MIME =
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CONTENT_TYPES_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';

// Strip XML 1.0 illegal control characters so untrusted text cannot corrupt a DOCX package.
const ILLEGAL_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu;
const isBlank = (value: string) => /^[\t ]*$/u.test(value);

function escapeXml(value: string): string {
	return value
		.replace(ILLEGAL_XML_CHARS, '')
		.replace(/&/gu, '&amp;')
		.replace(/</gu, '&lt;')
		.replace(/>/gu, '&gt;')
		.replace(/"/gu, '&quot;')
		.replace(/'/gu, '&apos;');
}

const pixelsToHalfPoints = (pixels: number) => Math.round(pixels * 1.5);

const BODY_SZ = pixelsToHalfPoints(DOCUMENT_FORMAT.fontSize);
const HEADING_SZ = pixelsToHalfPoints(DOCUMENT_FORMAT.headingFontSize);
const TITLE_SZ = pixelsToHalfPoints(DOCUMENT_FORMAT.titleFontSize);
const BODY_LINE = pixelsToTwips(DOCUMENT_FORMAT.lineHeight);
const TITLE_LINE = pixelsToTwips(DOCUMENT_FORMAT.titleLineHeight);

function runPropsXml(sizeHalfPoints: number): string {
	const font = escapeXml(DOCUMENT_FORMAT.font);
	return `<w:rPr><w:rFonts w:ascii="${font}" w:cs="${font}" w:eastAsia="${font}" w:hAnsi="${font}"/><w:b w:val="false"/><w:bCs w:val="false"/><w:i w:val="false"/><w:iCs w:val="false"/><w:color w:val="171717"/><w:sz w:val="${sizeHalfPoints}"/><w:szCs w:val="${sizeHalfPoints}"/></w:rPr>`;
}

function spacingXml(before: number, line: number): string {
	return `<w:spacing w:after="0" w:before="${before}" w:line="${line}" w:lineRule="exactly"/>`;
}

function paragraphPropsXml(options: {
	style?: string;
	keepNext?: boolean;
	keepLines?: boolean;
	widowControl?: boolean;
	spacing?: { before: number; line: number };
	align?: 'left' | 'center';
	outlineLevel?: number;
}): string {
	let inner = '';
	if (options.style) inner += `<w:pStyle w:val="${escapeXml(options.style)}"/>`;
	if (options.keepNext) inner += '<w:keepNext/>';
	if (options.keepLines) inner += '<w:keepLines/>';
	if (options.widowControl) inner += '<w:widowControl/>';
	if (options.spacing) inner += spacingXml(options.spacing.before, options.spacing.line);
	if (options.align) inner += `<w:jc w:val="${options.align}"/>`;
	if (options.outlineLevel !== undefined) inner += `<w:outlineLvl w:val="${options.outlineLevel}"/>`;
	return inner ? `<w:pPr>${inner}</w:pPr>` : '';
}

function paragraphStyleXml(options: {
	id: string;
	name: string;
	basedOn: string;
	next?: string;
	qFormat?: boolean;
	sizeHalfPoints: number;
	line: number;
	align?: 'left' | 'center';
	keepNext?: boolean;
	keepLines?: boolean;
	outlineLevel?: number;
}): string {
	const pPr = paragraphPropsXml({
		keepNext: options.keepNext,
		keepLines: options.keepLines,
		spacing: { before: 0, line: options.line },
		align: options.align ?? 'left',
		outlineLevel: options.outlineLevel
	});
	return `<w:style w:type="paragraph" w:styleId="${escapeXml(options.id)}"><w:name w:val="${escapeXml(options.name)}"/><w:basedOn w:val="${escapeXml(options.basedOn)}"/>${options.next ? `<w:next w:val="${escapeXml(options.next)}"/>` : ''}${options.qFormat ? '<w:qFormat/>' : ''}${pPr}${runPropsXml(options.sizeHalfPoints)}</w:style>`;
}

const STYLES_XML = (() => {
	const bodyRun = runPropsXml(BODY_SZ);
	const parts: string[] = [
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W_NS}">`,
		`<w:docDefaults><w:rPrDefault>${bodyRun}</w:rPrDefault><w:pPrDefault>${paragraphPropsXml({ spacing: { before: 0, line: BODY_LINE }, align: 'left' })}</w:pPrDefault></w:docDefaults>`,
		`<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/><w:qFormat/></w:style>`,
		paragraphStyleXml({
			id: 'Heading1',
			name: 'Heading 1',
			basedOn: 'Normal',
			next: 'Normal',
			qFormat: true,
			sizeHalfPoints: HEADING_SZ,
			line: BODY_LINE,
			keepNext: true,
			keepLines: true
		}),
		paragraphStyleXml({
			id: 'Heading2',
			name: 'Heading 2',
			basedOn: 'Normal',
			next: 'Normal',
			qFormat: true,
			sizeHalfPoints: HEADING_SZ,
			line: BODY_LINE,
			keepNext: true,
			keepLines: true
		}),
		paragraphStyleXml({
			id: styles.body,
			name: styles.body,
			basedOn: 'Normal',
			sizeHalfPoints: BODY_SZ,
			line: BODY_LINE
		}),
		paragraphStyleXml({
			id: styles.heading,
			name: styles.heading,
			basedOn: 'Heading2',
			sizeHalfPoints: HEADING_SZ,
			line: BODY_LINE,
			keepNext: true,
			keepLines: true,
			outlineLevel: 1
		})
	];
	// Legal depth travels separately from the flat Heading 2 outline.
	for (let depth = 1; depth <= 9; depth++) {
		for (const name of [styles.clause, styles.section]) {
			const id = `${name}${depth}`;
			const headingId = `${name === styles.section ? styles.headingSection : styles.headingClause}${depth}`;
			parts.push(
				paragraphStyleXml({
					id,
					name: id,
					basedOn: 'Normal',
					sizeHalfPoints: BODY_SZ,
					line: BODY_LINE
				}),
				paragraphStyleXml({
					id: headingId,
					name: headingId,
					basedOn: 'Heading2',
					sizeHalfPoints: HEADING_SZ,
					line: BODY_LINE,
					keepNext: true,
					keepLines: true,
					outlineLevel: 1
				})
			);
		}
	}
	parts.push(
		paragraphStyleXml({
			id: styles.title,
			name: styles.title,
			basedOn: 'Heading1',
			sizeHalfPoints: TITLE_SZ,
			line: TITLE_LINE,
			align: 'center',
			keepNext: true,
			keepLines: true,
			outlineLevel: 0
		}),
		paragraphStyleXml({
			id: styles.tableGap,
			name: styles.tableGap,
			basedOn: 'Normal',
			sizeHalfPoints: BODY_SZ,
			line: 1
		}),
		paragraphStyleXml({
			id: styles.emptyBlock,
			name: styles.emptyBlock,
			basedOn: 'Normal',
			sizeHalfPoints: BODY_SZ,
			line: 1
		}),
		paragraphStyleXml({
			id: 'ContractTable',
			name: 'Contract Table',
			basedOn: 'Normal',
			sizeHalfPoints: BODY_SZ,
			line: BODY_LINE
		}),
		'</w:styles>'
	);
	return parts.join('');
})();

const SETTINGS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W_NS}"><w:displayBackgroundShape/><w:evenAndOddHeaders w:val="false"/><w:compat><w:compatSetting w:val="15" w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word"/></w:compat></w:settings>`;

const ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${RELS_NS}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;

const DOCUMENT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${RELS_NS}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/><Relationship Id="rIdDinuNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../${NUMBERING_PART}"/></Relationships>`;

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${CONTENT_TYPES_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/${NUMBERING_PART}" ContentType="application/xml"/></Types>`;

const SINGLE_BORDERS_XML =
	'<w:tblBorders>' +
	'<w:top w:val="single" w:color="171717" w:sz="6"/>' +
	'<w:left w:val="single" w:color="171717" w:sz="6"/>' +
	'<w:bottom w:val="single" w:color="171717" w:sz="6"/>' +
	'<w:right w:val="single" w:color="171717" w:sz="6"/>' +
	'<w:insideH w:val="single" w:color="171717" w:sz="6"/>' +
	'<w:insideV w:val="single" w:color="171717" w:sz="6"/>' +
	'</w:tblBorders>';

const NONE_BORDERS_XML =
	'<w:tblBorders>' +
	'<w:top w:val="none" w:color="auto" w:sz="0"/>' +
	'<w:left w:val="none" w:color="auto" w:sz="0"/>' +
	'<w:bottom w:val="none" w:color="auto" w:sz="0"/>' +
	'<w:right w:val="none" w:color="auto" w:sz="0"/>' +
	'<w:insideH w:val="none" w:color="auto" w:sz="0"/>' +
	'<w:insideV w:val="none" w:color="auto" w:sz="0"/>' +
	'</w:tblBorders>';

const SECTION_PR_XML =
	'<w:sectPr>' +
	'<w:pgSz w:w="12240" w:h="15840" w:orient="portrait"/>' +
	'<w:pgMar w:top="1440" w:right="1440" w:bottom="1320" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>' +
	'<w:docGrid w:linePitch="360"/>' +
	'</w:sectPr>';

const STATIC_PARTS = {
	'[Content_Types].xml': strToU8(CONTENT_TYPES_XML),
	'_rels/.rels': strToU8(ROOT_RELS_XML),
	'word/_rels/document.xml.rels': strToU8(DOCUMENT_RELS_XML),
	'word/styles.xml': strToU8(STYLES_XML),
	'word/settings.xml': strToU8(SETTINGS_XML)
} as const;

function runsXml(content: string): string {
	if (!content) return '';
	const lines = content.split('\n');
	let out = '';
	for (let index = 0; index < lines.length; index++) {
		const text = lines[index];
		const br = index > 0 ? '<w:br/>' : '';
		const t = text ? `<w:t xml:space="preserve">${escapeXml(text)}</w:t>` : '';
		if (br || t) out += `<w:r>${br}${t}</w:r>`;
	}
	return out;
}

function corePropertiesXml(title: string): string {
	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(title)}</dc:title></cp:coreProperties>`;
}

export function generateWordBytes(blocks: ExportBlock[], title: string): Uint8Array<ArrayBuffer> {
	// Empty title source anchors have no visible allocation or Word paragraph.
	const visible = blocks.filter(
		(block) => block.kind === 'table' || block.role !== 'title' || !isBlank(block.content)
	);
	const flow = new DocumentSpacing();
	let headingChain = false;
	let nextBookmarkId = 1;
	const body: string[] = [];
	const numbered = [];

	for (let index = 0; index < visible.length; index++) {
		const block = visible[index];
		const next = visible[index + 1];
		const role = documentFlowRole(block);
		const gapBefore = flow.next(role);
		const isEmpty = block.kind !== 'table' && isBlank(block.content);
		const keepEmptyWithNext: boolean = isEmpty && headingChain;
		headingChain =
			block.kind !== 'table' &&
			(block.role === 'heading' ||
				block.role === 'title' ||
				role === 'contact-start' ||
				keepEmptyWithNext);

		if (block.kind !== 'table') {
			const style =
				block.role === 'title'
					? styles.title
					: isEmpty
						? styles.emptyBlock
						: block.numberingDepth
							? `${block.continueNumbering === false ? (block.role === 'heading' ? styles.headingSection : styles.section) : block.role === 'heading' ? styles.headingClause : styles.clause}${block.numberingDepth}`
							: block.role === 'heading'
								? styles.heading
								: styles.body;
			const isTitle = block.role === 'title';
			const pPr = paragraphPropsXml({
				style,
				keepNext: Boolean(next) && (isTitle || keepEmptyWithNext || role === 'contact-start'),
				keepLines: isTitle,
				widowControl: true,
				spacing: {
					before: pixelsToTwips(gapBefore),
					line: role === 'title' ? TITLE_LINE : role === 'empty' ? 1 : BODY_LINE
				},
				align: isTitle ? 'center' : undefined
			});
			const contentRuns = runsXml(block.content);
			if (block.numbering) {
				numbered.push(block.numbering);
				const id = nextBookmarkId++;
				body.push(
					`<w:p>${pPr}<w:bookmarkStart w:id="${id}" w:name="${escapeXml(block.numbering.itemKey)}"/>${contentRuns}<w:bookmarkEnd w:id="${id}"/></w:p>`
				);
			} else {
				body.push(`<w:p>${pPr}${contentRuns}</w:p>`);
			}
			continue;
		}

		const columnCount = block.rows[0]?.length ?? 0;
		if (!columnCount) continue;
		const signature = block.variant === 'signature';
		const columnWidth = Math.floor(9360 / columnCount);

		if (gapBefore) {
			const gapPr = paragraphPropsXml({
				style: styles.tableGap,
				keepNext: true,
				spacing: { before: 0, line: pixelsToTwips(gapBefore) }
			});
			body.push(`<w:p>${gapPr}</w:p>`);
		}

		const margins = signature
			? '<w:tblCellMar><w:top w:w="135" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="135" w:type="dxa"/><w:right w:w="180" w:type="dxa"/></w:tblCellMar>'
			: '<w:tblCellMar><w:top w:w="120" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar>';
		const tblPr =
			`<w:tblPr><w:tblW w:w="9360" w:type="dxa"/>` +
			(signature ? NONE_BORDERS_XML : SINGLE_BORDERS_XML) +
			`<w:tblLayout w:type="${signature ? 'autofit' : 'fixed'}"/>` +
			margins +
			'</w:tblPr>';
		const tblGrid = `<w:tblGrid>${`<w:gridCol w:w="${columnWidth}"/>`.repeat(columnCount)}</w:tblGrid>`;
		const rowsXml = block.rows
			.map((row, rowIndex) => {
				const isHeader = rowIndex < block.headerRowCount;
				const trPr = `<w:trPr><w:cantSplit/>${isHeader ? '<w:tblHeader/>' : ''}</w:trPr>`;
				const cellPPr = paragraphPropsXml({
					style: 'ContractTable',
					keepNext: signature && rowIndex < block.rows.length - 1,
					keepLines: signature
				});
				const shd = !signature && isHeader ? '<w:shd w:val="clear" w:fill="E8EAED"/>' : '';
				const cellsXml = row
					.map(
						(cell) =>
							`<w:tc><w:tcPr><w:tcW w:w="${columnWidth}" w:type="dxa"/>${shd}</w:tcPr><w:p>${cellPPr}${runsXml(cell)}</w:p></w:tc>`
					)
					.join('');
				return `<w:tr>${trPr}${cellsXml}</w:tr>`;
			})
			.join('');

		body.push(`<w:tbl>${tblPr}${tblGrid}${rowsXml}</w:tbl>`);
		body.push(`<w:p>${paragraphPropsXml({ style: styles.tableGap })}</w:p>`);
	}

	const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W_NS}"><w:body>${body.join('')}${SECTION_PR_XML}</w:body></w:document>`;

	return zipSync(
		{
			...STATIC_PARTS,
			'docProps/core.xml': strToU8(corePropertiesXml(title)),
			'word/document.xml': strToU8(documentXml),
			[NUMBERING_PART]: strToU8(numberingXml(numbered))
		},
		{ level: 1 }
	) as Uint8Array<ArrayBuffer>;
}

export function generateWord(blocks: ExportBlock[], title: string): Blob {
	return new Blob([generateWordBytes(blocks, title)], { type: DOCX_MIME });
}
