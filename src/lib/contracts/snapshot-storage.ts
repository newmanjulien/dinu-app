import type { TemplateContent } from '../templates/model';
import type { CacheScope } from './browser-storage';
import { validTemplate } from '$lib/templates/content-validation';
import { ImmutableSourceStorage } from '$lib/data/immutable-source-storage';
import { SAVED_CONTENT_SCHEMA } from '$lib/data/content-addresses';

export const SNAPSHOT_ENTRIES = 24;
/** Complete persisted-record UTF-8 JSON budget; not a physical IndexedDB limit. */
export const SNAPSHOT_BYTES = 32 * 1024 * 1024;
/** Preview memory accounting remains a UTF-16 JSON string estimate. */
export type SnapshotSize = { bytes: number; immutableBytes: number };
export type SnapshotEntry = SnapshotSize & { data: import('./saved').ReadyContract };

/** Saved immutable versions use their own membership-scoped database and company validation. */
export class SnapshotStorage extends ImmutableSourceStorage<TemplateContent> {
	constructor(scope: CacheScope) {
		super({
			cache: {
				kind: 'contracts',
				databaseName: `${scope.namespace}:snapshots`,
				userId: scope.userId ?? '',
				membershipId: scope.membershipId ?? ''
			},
			store: 'snapshots',
			schema: SAVED_CONTENT_SCHEMA,
			countLimit: SNAPSHOT_ENTRIES,
			byteLimit: SNAPSHOT_BYTES
		});
	}
	getVersion(id: string, companyId: string, signal?: AbortSignal) {
		return this.readVersion(
			id,
			companyId,
			(value, identity): value is TemplateContent =>
				validTemplate(value, companyId) &&
				value.blockCount === identity.blockCount &&
				value.itemCount === identity.itemCount,
			signal
		);
	}
}
