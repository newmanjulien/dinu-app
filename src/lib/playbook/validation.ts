import type { DeepReadonly } from '../utils/immutable';
import { validateStorageArrays } from '../document/source/storage-limits';
import { PlaybookValidationError } from './validation-error';
export { MAX_DOCUMENT_BLOCKS, MAX_PLAYBOOK_ITEM_BYTES, MAX_PLAYBOOK_ITEMS } from './limits';
export { PlaybookValidationError } from './validation-error';

import type { CompiledDocument } from '../document/compose/compiled-document';
import { targetContainers } from '../document/ranges';
import type { ValidationSourceFacts } from '../document/source/validation-source';
import { createChangeConflictChecker } from './conflicts';
import type { ChangeStructure } from './structure';
import { equalConcession } from './content';
import { changeTriggerOwner, triggersIntersect, validateTriggerRange } from './geometry';
import {
	hasMeaningfulReplacement,
	hasRepItemContent,
	isNonBlankText,
	isValidPlaybookId,
	isValidSourceOffset
} from './item-content-predicates';
import {
	instructionKeys,
	type Concession,
	type ContractChange,
	type RepInstruction,
	type TemplateItem,
	type Trigger
} from './model';

import { MAX_PLAYBOOK_ITEM_BYTES } from './limits';

export function validateConcessions(concessions: DeepReadonly<Concession[]>): void {
	for (const concession of concessions)
		if (concession.changes.length > 2)
			throw new PlaybookValidationError('A concession can affect at most two selections');
}

/** Retained concessions are read-only. All content uses the same authoring limits. */
export function validateConcessionUpdate(
	saved: DeepReadonly<RepInstruction>,
	proposed: DeepReadonly<RepInstruction>
): void {
	const retained = new Map(saved.concessions.map((concession) => [concession.id, concession]));
	for (const concession of proposed.concessions) {
		const existing = retained.get(concession.id);
		if (existing && !equalConcession(existing, concession))
			throw new PlaybookValidationError(
				'Existing concessions are read-only. Delete the concession and add a new one to change it.'
			);
	}
}

function unique(seen: Set<string>, id: string, label: string): void {
	if (!isValidPlaybookId(id)) throw new PlaybookValidationError(`Invalid ${label}`);
	if (seen.has(id)) throw new PlaybookValidationError(`Duplicate ${label}: ${id}`);
	seen.add(id);
}

/** Also used by source picking, while an item can still be incomplete. */
export function validateTriggers(index: ValidationSourceFacts, triggers: readonly Trigger[]): void {
	const ids = new Set<string>();
	for (const [i, trigger] of triggers.entries()) {
		unique(ids, trigger.id, 'Trigger ID');
		validateTriggerRange(index, trigger.target);
		for (const other of triggers.slice(0, i))
			if (triggersIntersect(index, other.target, trigger.target))
				throw new PlaybookValidationError(`Overlapping Triggers: ${other.id}, ${trigger.id}`);
	}
}

/** Validate change ownership and conflicts independently of replacement wording. */
export function validateChangeGeometry(
	index: ValidationSourceFacts,
	triggers: readonly Trigger[],
	changes: readonly DeepReadonly<ChangeStructure>[]
): void {
	const conflicts = createChangeConflictChecker(index);
	for (const [i, change] of changes.entries()) {
		if (
			change.paragraphBreaks > 0 &&
			targetContainers(index, change.target).some(
				(container) =>
					change.target.kind !== 'boundary' &&
					index.blocks.get(container.blockKey)?.kind !== 'paragraph'
			)
		)
			throw new PlaybookValidationError('Paragraph replacements must target contract paragraphs');
		changeTriggerOwner(index, triggers, change);
		for (let j = 0; j < i; j++)
			if (conflicts(changes[j], change))
				throw new PlaybookValidationError(`Conflicting changes: ${i + 1}`);
	}
}

/** Final items cannot reserve a structural location without changing the contract. */
export function validateStructuralReplacementContent(item: {
	concessions: DeepReadonly<{ changes: DeepReadonly<ContractChange>[] }[]>;
}): void {
	for (const concession of item.concessions)
		for (const change of concession.changes)
			if (change.target.kind === 'boundary' && !hasMeaningfulReplacement(change.replacement))
				throw new PlaybookValidationError('A structural concession needs text or a reference.');
}

/** Source-independent checks shared by structural validation and wording-only saves. */
export function validateTemplateItemContent(item: DeepReadonly<TemplateItem>): void {
	validateStorageArrays(item);
	if (
		item.audience === 'rep' &&
		item.approvalPolicy.kind === 'required' &&
		!isNonBlankText(item.approvalPolicy.instructions)
	)
		throw new PlaybookValidationError('Approval instructions cannot be blank');
	if (new TextEncoder().encode(JSON.stringify(item)).byteLength > MAX_PLAYBOOK_ITEM_BYTES)
		throw new PlaybookValidationError(
			item.audience === 'buyer' ? 'Explanation exceeds 500 KB' : 'Instructions exceed 500 KB'
		);
	for (const target of [
		item.trigger.target,
		...(item.audience === 'rep' ? item.concessions : []).flatMap((concession) =>
			concession.changes.map((change) => change.target)
		)
	]) {
		if (target.kind !== 'text') continue;
		for (const point of [target.range.start, target.range.end])
			if (!isValidSourceOffset(point.offset))
				throw new PlaybookValidationError(
					`Invalid source point: ${point.sourceKey}@${point.offset}`
				);
	}
	unique(new Set(), item.trigger.id, 'Trigger ID');
	if (item.audience === 'buyer') {
		if (!isNonBlankText(item.explanation))
			throw new PlaybookValidationError('Explanation cannot be blank');
		return;
	}
	validateStructuralReplacementContent(item);
	validateConcessions(item.concessions);
	const concessionIds = new Set<string>();
	for (const concession of item.concessions) {
		unique(concessionIds, concession.id, 'concession ID');
		if (!isNonBlankText(concession.description))
			throw new PlaybookValidationError('Concession description cannot be blank');
		if (concession.changes.length === 0)
			throw new PlaybookValidationError('Each concession must include at least one change.');
		if (concession.tier !== 'preferred' && concession.tier !== 'rare')
			throw new PlaybookValidationError('Invalid concession tier');
	}
	for (const key of instructionKeys) {
		const text = item.instructions[key];
		if (text === undefined) continue;
		if (!isNonBlankText(text))
			throw new PlaybookValidationError('Instruction fields cannot be blank');
	}
	if (!hasRepItemContent(item))
		throw new PlaybookValidationError(
			'Add instructions, approval guidance, or a concession before saving.'
		);
}

/** Reference checks are independent of cross-item geometry and safe on every keystroke. */
export function validateChangeReferences(
	{ validateReference }: Pick<CompiledDocument, 'validateReference'>,
	item: { concessions: DeepReadonly<{ changes: DeepReadonly<ContractChange>[] }[]> }
): void {
	for (const concession of item.concessions)
		for (const change of concession.changes)
			for (const atom of change.replacement) if (atom.kind === 'reference') validateReference(atom);
}
