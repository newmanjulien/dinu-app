import type { Concession } from './model';
import {
	hasMeaningfulReplacement,
	hasRepItemContent,
	isNonBlankText,
	isValidPlaybookId,
	PLAYBOOK_INSTRUCTION_KEYS
} from './item-content-predicates';
import { validSourceTarget, validReplacementPart } from '$lib/document/source/content-validation';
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
const CONCESSION_TIERS: Record<Concession['tier'], true> = {
	preferred: true,
	rare: true
};
function instructions(value: unknown): value is Record<string, string | undefined> {
	return (
		object(value) &&
		PLAYBOOK_INSTRUCTION_KEYS.every(
			(key) => value[key] === undefined || (text(value[key]) && isNonBlankText(value[key]))
		)
	);
}
export function validPlaybookItem(value: unknown, companyId: string) {
	return (
		object(value) &&
		value.companyId === companyId &&
		text(value._id) &&
		finite(value._creationTime) &&
		natural(value.contentRevision) &&
		object(value.trigger) &&
		text(value.trigger.id) &&
		isValidPlaybookId(value.trigger.id) &&
		validSourceTarget(value.trigger.target) &&
		(value.audience === 'buyer'
			? object(value.trigger.target) &&
				value.trigger.target.kind === 'text' &&
				text(value.explanation) &&
				isNonBlankText(value.explanation)
			: value.audience === 'rep' &&
				object(value.approvalPolicy) &&
				(value.approvalPolicy.kind === 'none' ||
					(value.approvalPolicy.kind === 'required' &&
						text(value.approvalPolicy.instructions) &&
						isNonBlankText(value.approvalPolicy.instructions))) &&
				instructions(value.instructions) &&
				array(
					value.concessions,
					(concession) =>
						object(concession) &&
						text(concession.id) &&
						isValidPlaybookId(concession.id) &&
						text(concession.description) &&
						isNonBlankText(concession.description) &&
						hasEnumKey(CONCESSION_TIERS, concession.tier) &&
						array(
							concession.changes,
							(change) =>
								object(change) &&
								validSourceTarget(change.target) &&
								array(change.replacement, validReplacementPart) &&
								((change.target as { kind: string }).kind !== 'boundary' ||
									hasMeaningfulReplacement(
										change.replacement as Parameters<typeof hasMeaningfulReplacement>[0]
									)),
							2
						) &&
						(concession.changes as unknown[]).length > 0
				) &&
				hasRepItemContent({
					instructions: value.instructions,
					approvalPolicy: value.approvalPolicy as { kind: 'none' | 'required' },
					concessions: value.concessions as unknown[]
				}))
	);
}
