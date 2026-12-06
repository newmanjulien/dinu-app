import type { SourceBlock } from './source-model';
import { isValidSourceOffset } from '$lib/playbook/item-content-predicates';
import {
	object,
	text,
	finite,
	natural,
	hasEnumKey,
	array as boundedArray
} from '$lib/utils/value-predicates';
import { MAX_STORAGE_ARRAY_ENTRIES } from '$lib/document/source/storage-limits';
const array = (
	value: unknown,
	check: (entry: unknown) => boolean,
	max = MAX_STORAGE_ARRAY_ENTRIES
) => boundedArray(value, check, max);
const PARAGRAPH_ROLES: Record<Extract<SourceBlock, { kind: 'paragraph' }>['role'], true> = {
	title: true,
	heading: true,
	body: true
};
const TABLE_VARIANTS: Record<
	NonNullable<Extract<SourceBlock, { kind: 'table' }>['variant']>,
	true
> = {
	signature: true
};
const NUMBERING_STYLES: Record<NonNullable<SourceBlock['numbering']>['style'], true> = {
	decimal: true,
	'lower-alpha': true,
	'lower-roman': true,
	'upper-alpha': true,
	'upper-roman': true
};
const ALPHABETIC_STYLES: Record<
	NonNullable<NonNullable<SourceBlock['numbering']>['alphabeticStyle']>,
	true
> = {
	sequential: true,
	repeated: true
};
const PATTERN_CASES: Record<
	NonNullable<
		Extract<
			NonNullable<SourceBlock['numbering']>['labelPattern'][number],
			{ level: number }
		>['case']
	>,
	true
> = {
	upper: true,
	lower: true
};
function point(value: unknown) {
	return (
		object(value) &&
		text(value.sourceKey) &&
		typeof value.offset === 'number' &&
		isValidSourceOffset(value.offset)
	);
}
function range(value: unknown) {
	return object(value) && point(value.start) && point(value.end);
}
export function validSourceTarget(value: unknown) {
	return (
		object(value) &&
		((value.kind === 'text' && range(value.range)) ||
			(value.kind === 'boundary' && text(value.afterBlockKey)))
	);
}
function pattern(value: unknown) {
	return array(
		value,
		(part) =>
			object(part) &&
			(Object.hasOwn(part, 'text')
				? Object.keys(part).every((key) => key === 'text') && text(part.text)
				: Object.keys(part).every((key) => ['level', 'case', 'minimumDigits'].includes(key)) &&
					finite(part.level) &&
					(part.case === undefined || hasEnumKey(PATTERN_CASES, part.case)) &&
					(part.minimumDigits === undefined || finite(part.minimumDigits)))
	);
}
function reference(value: Record<string, unknown>) {
	return (
		text(value.targetItemKey) &&
		(value.endTargetItemKey === undefined || text(value.endTargetItemKey)) &&
		object(value.display) &&
		pattern(value.display.start) &&
		(value.display.end === undefined || pattern(value.display.end)) &&
		(value.display.separator === undefined || text(value.display.separator))
	);
}
function inline(value: unknown) {
	return (
		object(value) &&
		text(value.sourceKey) &&
		((value.kind === 'text' && text(value.text)) ||
			(value.kind === 'reference' && reference(value)))
	);
}
export function validReplacementPart(value: unknown) {
	return (
		object(value) &&
		(value.kind === 'paragraph-break' ||
			(value.kind === 'text' && text(value.text)) ||
			(value.kind === 'reference' && reference(value)))
	);
}
function numbering(value: unknown) {
	return (
		object(value) &&
		text(value.itemKey) &&
		text(value.sequenceKey) &&
		(value.parentItemKey === undefined || text(value.parentItemKey)) &&
		(value.continueSequence === undefined || value.continueSequence === false) &&
		(value.start === undefined || finite(value.start)) &&
		pattern(value.labelPattern) &&
		(value.referencePattern === undefined || pattern(value.referencePattern)) &&
		(value.minimumDigits === undefined || finite(value.minimumDigits)) &&
		(value.alphabeticStyle === undefined || hasEnumKey(ALPHABETIC_STYLES, value.alphabeticStyle)) &&
		hasEnumKey(NUMBERING_STYLES, value.style)
	);
}
export function validSourceBlock(value: unknown) {
	if (
		!object(value) ||
		!text(value.blockKey) ||
		!finite(value.order) ||
		(value.numbering !== undefined && !numbering(value.numbering))
	)
		return false;
	if (value.kind === 'table' && (value.role !== undefined || value.anchor !== undefined))
		return false;
	switch (value.kind) {
		case 'paragraph':
			return (
				hasEnumKey(PARAGRAPH_ROLES, value.role) &&
				(value.anchor === undefined || text(value.anchor)) &&
				value.level === undefined &&
				array(value.content, inline)
			);
		case 'table':
			return (
				value.numbering === undefined &&
				(value.variant === undefined || hasEnumKey(TABLE_VARIANTS, value.variant)) &&
				natural(value.headerRowCount) &&
				array(value.rows, (row) => array(row, (cell) => typeof cell === 'string'))
			);
		default:
			return false;
	}
}
