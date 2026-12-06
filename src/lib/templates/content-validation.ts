import type { TemplateContent } from './model';
import { MAX_DOCUMENT_BLOCKS, MAX_PLAYBOOK_ITEMS } from '$lib/playbook/limits';
import { validSourceBlock } from '$lib/document/source/content-validation';
import { validPlaybookItem } from '$lib/playbook/content-validation';
import { object, natural, array } from '$lib/utils/value-predicates';

// Immutable content is checked once for an exact object/company pair. A disk
// read creates a new object and must pass all checks before joining shared memory.
const validatedTemplates = new WeakMap<object, string>();
export function validTemplate(value: unknown, companyId: string): value is TemplateContent {
	if (!object(value)) return false;
	if (validatedTemplates.get(value) === companyId) return true;
	if (
		!natural(value.blockCount) ||
		!natural(value.itemCount) ||
		!Array.isArray(value.blocks) ||
		value.blockCount !== value.blocks.length ||
		!Array.isArray(value.items) ||
		value.itemCount !== value.items.length ||
		value.blockCount > MAX_DOCUMENT_BLOCKS ||
		value.itemCount > MAX_PLAYBOOK_ITEMS
	)
		return false;
	if (
		!array(value.blocks, validSourceBlock, MAX_DOCUMENT_BLOCKS) ||
		!array(value.items, (entry) => validPlaybookItem(entry, companyId), MAX_PLAYBOOK_ITEMS)
	)
		return false;
	validatedTemplates.set(value, companyId);
	return true;
}
