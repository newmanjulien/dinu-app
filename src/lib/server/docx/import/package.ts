import { Unzip, UnzipInflate } from 'fflate';
import { NUMBERING_PART } from '../../../document/export/numbering';
import {
	DOCX_MAX_BYTES,
	DOCX_MAX_EXPANDED_BYTES,
	DOCX_MAX_RETAINED_XML_BYTES
} from '../../../document/source/import-limits';
import { child, children, indexBy, parseXml, type XmlNode } from './xml';

type Relationship = { id: string; type: string; target: string; external: boolean };

// Accept the original metadata part when reopening older Dinu exports.
const numberingParts = [NUMBERING_PART, 'customXml/oceans-numbering.xml'];

function isRetainableXml(name: string) {
	if (name === '[Content_Types].xml' || name === '_rels/.rels' || numberingParts.includes(name))
		return true;
	if (/(^|\/)_rels\/[^/]+\.rels$/iu.test(name)) return true;
	if (!/\.xml$/iu.test(name)) return false;
	if (/(^|\/)(?:media|embeddings|fonts|customXml)\//iu.test(name)) return false;
	if (/(^|\/)(?:comments(?:Extended|Extensible|Ids)?|footer\d*)\.xml$/iu.test(name)) return false;
	return true;
}

/** Single-pass ZIP scan enforcing expanded-byte and retained-XML caps without triple decompression. */
function extractSinglePass(input: Uint8Array) {
	const parts = new Map<string, Uint8Array>();
	const names = new Set<string>();
	let total = 0,
		retainedBytes = 0,
		completed = 0;
	const unzip = new Unzip((file) => {
		if (names.size >= 2000 || names.has(file.name) || /(^\/|\\|(^|\/)\.\.?(\/|$))/.test(file.name))
			throw new Error('The Word archive is invalid or too complex.');
		names.add(file.name);
		if ((file.originalSize ?? 0) > DOCX_MAX_EXPANDED_BYTES)
			throw new Error('The expanded Word file exceeds 50 MB.');
		const keep = isRetainableXml(file.name);
		const chunks: Uint8Array[] = [];
		let size = 0;
		file.ondata = (error, bytes, final) => {
			if (error) throw error;
			total += bytes.length;
			size += bytes.length;
			if (total > DOCX_MAX_EXPANDED_BYTES) throw new Error('The expanded Word file exceeds 50 MB.');
			if (keep) {
				retainedBytes += bytes.length;
				if (retainedBytes > DOCX_MAX_RETAINED_XML_BYTES)
					throw new Error('The Word XML exceeds supported size.');
				chunks.push(bytes);
			}
			if (final) {
				completed++;
				if (keep) {
					const joined = new Uint8Array(size);
					let offset = 0;
					for (const chunk of chunks) {
						joined.set(chunk, offset);
						offset += chunk.length;
					}
					parts.set(file.name, joined);
				}
			}
		};
		file.start();
	});
	unzip.register(UnzipInflate);
	for (let offset = 0; offset < input.length; offset += 4096)
		unzip.push(input.subarray(offset, offset + 4096), offset + 4096 >= input.length);
	if (completed !== names.size)
		throw new Error('The Word archive is incomplete. Save it again in Word.');
	return { parts, names };
}

export function openPackage(input: Uint8Array) {
	if (input.length > DOCX_MAX_BYTES) throw new Error('Choose a DOCX smaller than 10 MB.');
	const budget = { nodes: 0, characters: 0 };
	const { parts, names } = extractSinglePass(input);
	const manifest = parts.get('[Content_Types].xml');
	parts.delete('[Content_Types].xml');
	if (manifest) {
		const types = child(parseXml(manifest, budget, 'types'), 'Types');
		if (!types) throw new Error('Invalid Word package content types.');
		for (const node of types.children)
			if (!node.attrs.ContentType) throw new Error('Invalid Word package content types.');
		indexBy(children(types, 'Default'), 'Extension');
		indexBy(children(types, 'Override'), 'PartName');
	}
	const relationshipName = (source: string) => {
		const slash = source.lastIndexOf('/');
		return source
			? `${source.slice(0, slash + 1)}_rels/${source.slice(slash + 1)}.rels`
			: '_rels/.rels';
	};
	function relationships(source: string, bytes: Uint8Array | undefined): Relationship[] {
		const slash = source.lastIndexOf('/');
		if (!bytes) return [];
		const root = child(parseXml(bytes, budget, 'relationships'), 'Relationships');
		if (!root) throw new Error('Invalid Word package relationships.');
		const seen = new Set<string>();
		return children(root, 'Relationship').map((node) => {
			const { Id: id, Type: type, Target: raw, TargetMode } = node.attrs;
			if (!id || !type || !raw || seen.has(id))
				throw new Error('Invalid Word package relationships.');
			seen.add(id);
			const knownType = type.match(
				/^https?:\/\/(?:schemas\.openxmlformats\.org\/officeDocument\/2006|purl\.oclc\.org\/ooxml\/officeDocument)\/relationships\/([^/]+)$/
			)?.[1];
			const ignored =
				knownType === 'footer' || /\/comments(?:Extended|Extensible|Ids)?$/u.test(type);
			const external = TargetMode === 'External';
			let target = raw;
			if (!external) {
				if (/[\\?#]/.test(raw)) throw new Error('Unsupported Word package target.');
				const segments = (
					raw.startsWith('/') ? raw.slice(1) : source.slice(0, slash + 1) + raw
				).split('/');
				const resolved: string[] = [];
				for (const segment of segments) {
					if (segment === '..') {
						if (!resolved.length) throw new Error('Invalid Word package target.');
						resolved.pop();
					} else if (segment && segment !== '.') resolved.push(segment);
				}
				target = resolved.join('/');
				if (!ignored && !names.has(target))
					throw new Error(`The Word file is missing its referenced part: ${target}.`);
			}
			return { id, type: knownType ?? type, target, external };
		});
	}
	const rootRels = parts.get('_rels/.rels');
	parts.delete('_rels/.rels');
	const mains = relationships('', rootRels).filter(
		(r) => r.type === 'officeDocument' && !r.external
	);
	if (mains.length !== 1) throw new Error('Choose a valid DOCX with one main document part.');
	const main = mains[0].target;
	const relName = relationshipName(main);
	const relBytes = parts.get(relName);
	parts.delete(relName);
	const related = relationships(main, relBytes);
	const canonical = related.filter(
		(r) => r.type === 'customXml' && numberingParts.includes(r.target) && !r.external
	);
	const canonicalPart = canonical[0]?.target;
	if (
		canonical.length > 1 ||
		numberingParts.some((name) => names.has(name) !== (name === canonicalPart))
	)
		throw new Error('The document numbering metadata is incomplete. Export a fresh Word copy.');
	const consumed = new Set([
		main,
		...(canonicalPart ? [canonicalPart] : []),
		...related
			.filter((r) => !r.external && ['styles', 'numbering', 'header'].includes(r.type))
			.map((r) => r.target)
	]);
	for (const key of parts.keys()) if (!consumed.has(key)) parts.delete(key);
	const parsed = new Map<string, XmlNode>();
	function read(name: string): XmlNode {
		const cached = parsed.get(name);
		if (cached) return cached;
		const bytes = parts.get(name);
		if (!bytes) throw new Error(`The Word file is missing its referenced part: ${name}.`);
		const node = parseXml(bytes, budget, name === canonicalPart ? 'document' : 'word');
		parsed.set(name, node);
		parts.delete(name);
		return node;
	}
	function relatedPart(type: string) {
		const matches = related.filter((r) => r.type === type);
		if (matches.length > 1 || matches.some((r) => r.external))
			throw new Error(`Invalid Word ${type} relationship.`);
		return matches.length ? read(matches[0].target) : undefined;
	}
	return {
		document: read(main),
		canonicalNumbering: canonicalPart ? read(canonicalPart) : undefined,
		related,
		relatedPart,
		read
	};
}
