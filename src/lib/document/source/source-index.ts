import {
	computeStructuralBoundaries,
	type ValidationSourceFacts,
	type ValidationUnit
} from './validation-source';
import { PlaybookValidationError } from '../../playbook/validation-error';
import type { SourceBlock, InlineSource, SourcePoint } from './source-model';
import { numberSourceKey } from './source-model';
import {
	iterateNumberAddresses,
	numberAddresses,
	referenceText,
	type Address
} from '../numbering/numbering';

export interface SourceUnit {
	readonly sourceKey: string;
	readonly kind: InlineSource['kind'] | 'number';
	readonly blockKey: string;
	readonly containerKey: string;
	readonly position: number;
	/** UTF-16 code units for text (same as DOM offsets), 1 for atomic units. */
	readonly length: number;
	readonly displayText: string;
}
export interface SourceContainer {
	readonly blockKey: string;
	readonly containerKey: string;
	/** Tables separate selectable text regions, even when every cell is empty. */
	readonly region: number;
	readonly units: readonly SourceUnit[];
}
export interface SourceIndex {
	readonly units: readonly SourceUnit[];
	readonly byKey: ReadonlyMap<string, SourceUnit>;
	readonly containers: ReadonlyMap<string, SourceContainer>;
	readonly blocks: ReadonlyMap<string, SourceBlock>;
	readonly orderedBlocks: readonly SourceBlock[];
	readonly blockOrdinals: ReadonlyMap<string, number>;
	readonly numberingItems: ReadonlyMap<string, SourceBlock>;
	/** Source numbering only; composed numbering and merge aliases are separate. */
	readonly addresses: ReadonlyMap<string, Address>;
	/** Selectable document boundaries. They are never source units or source containers. */
	readonly structuralBoundaries: ReadonlyMap<string, StructuralBoundary>;
}
export interface StructuralBoundary {
	/** The boundary is the trailing edge of this real source block. */
	readonly afterBlockKey: string;
	/** The next source block, when the boundary is internal rather than document-final. */
	readonly nextBlockKey?: string;
	/** Source break group shared by adjacent boundaries separated only by empty paragraphs. */
	readonly breakGroup: number;
}
/** Matches documentFlowRole's empty-paragraph classification on unedited source units. */
export function isEmptyParagraphUnits(units: readonly Pick<SourceUnit, 'displayText'>[]): boolean {
	return units.every((unit) => /^[\t ]*$/u.test(unit.displayText));
}
function createSourceIndexBuilder(addresses: ReadonlyMap<string, Address>) {
	const units: SourceUnit[] = [];
	const byKey = new Map<string, SourceUnit>();
	const containers = new Map<string, SourceContainer>();
	const blockMap = new Map<string, SourceBlock>();
	const orderedBlocks: SourceBlock[] = [];
	const blockOrdinals = new Map<string, number>();
	const numberingItems = new Map<string, SourceBlock>();
	const emptyParagraphs = new Set<string>();
	let position = 0;
	let region = 0;
	let previousOrder = -1;

	function addBlock(block: SourceBlock) {
		if (
			!block.blockKey.trim() ||
			block.blockKey.startsWith('gap:') ||
			block.blockKey.startsWith('insert:') ||
			block.blockKey !== block.blockKey.trim() ||
			blockMap.has(block.blockKey)
		)
			throw new PlaybookValidationError(`Invalid or duplicate block: ${block.blockKey}`);
		if (!Number.isSafeInteger(block.order) || block.order <= previousOrder)
			throw new PlaybookValidationError(`Invalid block order: ${block.blockKey}`);
		previousOrder = block.order;
		blockOrdinals.set(block.blockKey, orderedBlocks.length);
		orderedBlocks.push(block);
		blockMap.set(block.blockKey, block);
		if (block.numbering) numberingItems.set(block.numbering.itemKey, block);
		if (block.kind === 'table') {
			// Static tables have no selectable source, but separate flow even when empty.
			region++;
			return;
		}
		const local: SourceUnit[] = [];
		const addUnit = (
			sourceKey: string,
			kind: SourceUnit['kind'],
			length: number,
			displayText: string
		) => {
			if (!sourceKey.trim() || sourceKey !== sourceKey.trim() || byKey.has(sourceKey))
				throw new PlaybookValidationError(`Invalid or duplicate source: ${sourceKey}`);
			const unit = Object.freeze({
				sourceKey,
				kind,
				length,
				displayText,
				blockKey: block.blockKey,
				containerKey: block.blockKey,
				position
			});
			units.push(unit);
			local.push(unit);
			byKey.set(sourceKey, unit);
			position += length;
		};
		if (block.numbering)
			addUnit(
				numberSourceKey(block.numbering.itemKey),
				'number',
				1,
				addresses.get(block.numbering.itemKey)?.label ?? ''
			);
		for (const atom of block.content) {
			if (atom.sourceKey.startsWith('number:') || atom.sourceKey.startsWith('gap:'))
				throw new PlaybookValidationError(`Reserved source namespace: ${atom.sourceKey}`);
			addUnit(
				atom.sourceKey,
				atom.kind,
				atom.kind === 'text' ? atom.text.length : 1,
				atom.kind === 'text' ? atom.text : referenceText(atom, addresses)
			);
		}
		if (!local.length)
			throw new PlaybookValidationError(
				`Container needs a persisted empty text anchor: ${block.blockKey}`
			);
		if (containers.has(block.blockKey))
			throw new PlaybookValidationError(`Duplicate container: ${block.blockKey}`);
		const frozenLocal = Object.freeze(local);
		containers.set(
			block.blockKey,
			Object.freeze({
				blockKey: block.blockKey,
				containerKey: block.blockKey,
				region,
				units: frozenLocal
			})
		);
		position++; // Structural boundaries are distinct even for two empty containers.
		if (isEmptyParagraphUnits(frozenLocal)) emptyParagraphs.add(block.blockKey);
	}

	function finish(): SourceIndex {
		// Structural boundaries are metadata, not zero-length source text. In particular they never
		// enter `units`, `byKey`, or `containers`, so text algorithms cannot mistake one for content.
		const structuralBoundaries = computeStructuralBoundaries(orderedBlocks, (key) =>
			emptyParagraphs.has(key)
		);
		return {
			units: Object.freeze(units),
			byKey,
			containers,
			blocks: blockMap,
			orderedBlocks: Object.freeze(orderedBlocks),
			blockOrdinals,
			numberingItems,
			addresses,
			structuralBoundaries
		};
	}

	return { addBlock, finish };
}

/** Copies display/coordinate data; generated display changes never change source coordinates. */
export function buildSourceIndex(blocks: readonly SourceBlock[]): SourceIndex {
	const builder = createSourceIndexBuilder(numberAddresses(blocks));
	for (const block of blocks) builder.addBlock(block);
	return builder.finish();
}

export function* iterateSourceIndex(
	blocks: readonly SourceBlock[]
): Generator<undefined, SourceIndex> {
	const addresses = yield* iterateNumberAddresses(blocks);
	const builder = createSourceIndexBuilder(addresses);
	for (const block of blocks) {
		builder.addBlock(block);
		yield undefined;
	}
	return builder.finish();
}
export function resolvePoint(index: SourceIndex, point: SourcePoint): SourceUnit;
export function resolvePoint(index: ValidationSourceFacts, point: SourcePoint): ValidationUnit;
export function resolvePoint(index: ValidationSourceFacts, point: SourcePoint): ValidationUnit {
	const unit = index.byKey.get(point.sourceKey);
	if (
		!unit ||
		!Number.isSafeInteger(point.offset) ||
		point.offset < 0 ||
		point.offset > unit.length
	)
		throw new PlaybookValidationError(`Invalid source point: ${point.sourceKey}@${point.offset}`);
	return unit;
}
export function pointPosition(index: ValidationSourceFacts, point: SourcePoint): number {
	return resolvePoint(index, point).position + point.offset;
}
