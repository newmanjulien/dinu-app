import { env } from '$env/dynamic/public';
import { ImmutableSourceStorage } from '$lib/data/immutable-source-storage';
import { buyerContentDatabase, BUYER_CONTENT_SCHEMA } from '$lib/data/content-addresses';
import { validTemplate } from '$lib/templates/content-validation';
import { MAX_PLAYBOOK_ITEMS } from '$lib/playbook/limits';
import {
	isValidPlaybookId,
	isValidSourceOffset,
	isNonBlankText
} from '$lib/playbook/item-content-predicates';
import type { BuyerTemplateContent } from './state/document-store.svelte';

export const BUYER_CONTENT_COUNT = 24;
export const BUYER_CONTENT_BYTES = 32 * 1024 * 1024;
export const BUYER_CONTENT_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const object = (value: unknown): value is Record<string, unknown> =>
	Boolean(value && typeof value === 'object' && !Array.isArray(value));
const text = (value: unknown): value is string => typeof value === 'string';
const exact = (value: Record<string, unknown>, keys: readonly string[]) =>
	Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const point = (value: unknown) =>
	object(value) &&
	exact(value, ['sourceKey', 'offset']) &&
	text(value.sourceKey) &&
	typeof value.offset === 'number' &&
	isValidSourceOffset(value.offset);

/** Disk holds only the backend's buyer projection, never live display state or rep metadata. */
function validBuyerContent(value: unknown, versionId: string): value is BuyerTemplateContent {
	if (
		!object(value) ||
		!exact(value, ['templateVersionId', 'blocks', 'explanations']) ||
		value.templateVersionId !== versionId ||
		!Array.isArray(value.blocks) ||
		!validTemplate(
			{ blocks: value.blocks, blockCount: value.blocks.length, items: [], itemCount: 0 },
			''
		) ||
		!Array.isArray(value.explanations) ||
		value.explanations.length > MAX_PLAYBOOK_ITEMS
	)
		return false;
	const ids = new Set<string>();
	return value.explanations.every((entry: unknown) => {
		if (
			!object(entry) ||
			!exact(entry, ['itemId', 'trigger', 'explanation']) ||
			!text(entry.itemId) ||
			!entry.itemId ||
			entry.itemId.length > 256 ||
			ids.has(entry.itemId) ||
			!text(entry.explanation) ||
			!isNonBlankText(entry.explanation) ||
			!object(entry.trigger) ||
			!exact(entry.trigger, ['id', 'target']) ||
			!text(entry.trigger.id) ||
			!isValidPlaybookId(entry.trigger.id)
		)
			return false;
		const target = entry.trigger.target;
		if (
			!object(target) ||
			!exact(target, ['kind', 'range']) ||
			target.kind !== 'text' ||
			!object(target.range) ||
			!exact(target.range, ['start', 'end']) ||
			!point(target.range.start) ||
			!point(target.range.end)
		)
			return false;
		ids.add(entry.itemId);
		return true;
	});
}

/** Each authorized shell owns access; the token-free deployment database bounds reuse. */
export class BuyerContentStorage extends ImmutableSourceStorage<BuyerTemplateContent> {
	constructor() {
		super({
			cache: {
				kind: 'buyer',
				databaseName: buyerContentDatabase(env.PUBLIC_CONVEX_URL ?? '')
			},
			store: 'versions',
			schema: BUYER_CONTENT_SCHEMA,
			countLimit: BUYER_CONTENT_COUNT,
			byteLimit: BUYER_CONTENT_BYTES,
			maxAge: BUYER_CONTENT_MAX_AGE
		});
	}
	getVersion(versionId: string, signal?: AbortSignal) {
		return this.readVersion(
			versionId,
			'buyer',
			(value): value is BuyerTemplateContent => validBuyerContent(value, versionId),
			signal
		);
	}
}
