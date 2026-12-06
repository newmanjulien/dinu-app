import type { SourceBlock } from '$lib/document/model';
import type { TemplateAudience } from '$lib/playbook/model';
import type { StructureSnapshot, TemplateContentSnapshot } from '$lib/playbook/structure';
import { validTemplate } from '$lib/templates/content-validation';
import { immutable } from '$lib/utils/immutable';
import { immutableDocumentSource } from '$lib/document/source/immutable-source';
import { sourceFingerprint } from '$lib/document/source/content-wire';
import { StorageMaintenance, trimStorageStore, freshStorageRecord } from './storage-maintenance';
import { waitForRead } from './attempt';
import { ContentManifest } from './content-manifest';
import { clearContentHints } from './content-hint-browser';
import type { ContentHint, ContentHintStore } from './content-hint-codec';
import {
	storageRecordBytes,
	retimeStorageRecord,
	STORAGE_BYTE_FORMAT
} from '$lib/utils/json-bytes';
import { WORKSPACE_CONTENT_SCHEMA } from './content-addresses';
import {
	acquirePersistentCache,
	deletePersistentCache,
	registerPersistentCacheOwner,
	type PersistentCacheLease,
	type PersistentCache,
	type PersistentCacheRegistration
} from './persistent-cache-registry';

const record = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, limit = 256): value is string =>
	typeof value === 'string' && value.length <= limit;
const id = (value: unknown) => text(value, 256) && value.length > 0;
const number = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value) && value >= 0;
const workspaceReadStores: ContentHintStore[] = ['templateSources', 'templateDetails'];

/** Optional storage shared by the retained workspace and both template audiences. */
export class TemplateStorage {
	private database?: IDBDatabase;
	private opening?: Promise<IDBDatabase | undefined>;
	private releaseOpening?: () => void;
	private closed = false;
	private available = true;
	private generation = 0;
	private resetReady = true;
	private resetBarrier = Promise.resolve();
	private queue = Promise.resolve();
	private maintenance = new StorageMaintenance(12);
	private transactions = new Set<IDBTransaction>();
	private lifetime = new AbortController();
	private lease?: PersistentCacheLease;
	private registration: PersistentCacheRegistration;
	private hints: ContentManifest;
	private openingRequest?: IDBOpenDBRequest;
	private retryAt = 0;
	private openFailures = 0;
	constructor(
		cache: PersistentCache,
		private readonly companyId: string,
		private readonly onClose?: () => void
	) {
		this.registration = registerPersistentCacheOwner(cache, () => this.close());
		this.hints = new ContentManifest(this.registration, WORKSPACE_CONTENT_SCHEMA, 12);
	}
	/** Actual admitted source/detail demand can overlap opening with other route work. */
	demand() {
		if (this.isCurrent(this.generation) && this.hints.any()) void this.open();
	}
	hasTemplateSource(fingerprint: string) {
		return (
			this.isCurrent(this.generation) &&
			this.resetReady &&
			this.hints.has('templateSources', fingerprint)
		);
	}
	hasTemplateDetail(audience: TemplateAudience, structure: StructureSnapshot, itemId: string) {
		const head = structure.items.find((item) => item._id === itemId);
		return (
			!!head &&
			this.isCurrent(this.generation) &&
			this.resetReady &&
			this.hints.has('templateDetails', templateDetailKey(audience, structure, head))
		);
	}
	private isCurrent(generation: number) {
		return (
			!this.closed &&
			!this.registration.signal.aborted &&
			this.available &&
			generation === this.generation
		);
	}
	/** Hold is reversible; disposal is terminal. All resumed disk work follows the clear. */
	configure(available: boolean) {
		if (this.closed || this.available === available) return;
		this.available = available;
		if (available) return;
		const generation = ++this.generation;
		clearContentHints(this.registration.cache.databaseName);
		this.maintenance.clear();
		this.resetReady = false;
		this.abortTransactions();
		this.resetBarrier = this.resetBarrier
			.then(async () => {
				const current = () =>
					!this.closed && !this.registration.signal.aborted && generation === this.generation;
				if (!current()) return;
				const db = await this.open();
				if (!db || !current()) return;
				const cleared = await this.runTransaction(
					db,
					workspaceReadStores,
					'readwrite',
					async (tx) => {
						for (const store of workspaceReadStores) tx.objectStore(store).clear();
						return true;
					},
					current
				);
				// A failed optional reset disables disk reuse until a later successful reset.
				if (current()) this.resetReady = cleared === true;
			})
			.catch(() => {});
	}
	private enqueue(run: (generation: number) => Promise<unknown>) {
		const generation = this.generation;
		if (!this.isCurrent(generation)) return;
		this.queue = this.queue
			.then(() => (this.isCurrent(generation) ? run(generation) : undefined))
			.then(() => {})
			.catch(() => {});
		return this.queue;
	}
	private transaction(db: IDBDatabase, stores: string | string[], mode: IDBTransactionMode) {
		const tx = db.transaction(stores, mode);
		this.transactions.add(tx);
		const release = () => {
			this.transactions.delete(tx);
			if (this.closed) this.releaseDisk();
		};
		tx.addEventListener('complete', release, { once: true });
		tx.addEventListener('abort', release, { once: true });
		return tx;
	}
	private open() {
		if (this.closed || this.registration.signal.aborted || typeof indexedDB === 'undefined')
			return Promise.resolve(undefined);
		this.lease?.touch();
		if (this.database) return Promise.resolve(this.database);
		if (this.opening) return this.opening;
		if (Date.now() < this.retryAt) return Promise.resolve(undefined);
		let resolveOpen!: (db?: IDBDatabase) => void;
		const attempt = new Promise<IDBDatabase | undefined>((resolve) => {
			resolveOpen = resolve;
		});
		this.opening = attempt;
		let settled = false;
		const finish = (db?: IDBDatabase) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (this.releaseOpening === unavailable) this.releaseOpening = undefined;
			resolveOpen(db);
		};
		const unavailable = () => finish();
		this.releaseOpening = unavailable;
		const timer = setTimeout(unavailable, 250);
		void (async () => {
			const lease =
				this.lease ??
				(await acquirePersistentCache(this.registration, () => this.close(), this.lifetime.signal));
			if (!lease || this.closed || !lease.valid()) {
				lease?.release();
				if (this.opening === attempt) this.opening = undefined;
				this.retryAt = Date.now() + Math.min(5000, 250 * 2 ** Math.min(this.openFailures++, 5));
				unavailable();
				return;
			}
			this.lease = lease;
			try {
				const request = indexedDB.open(this.registration.cache.databaseName, 9);
				this.openingRequest = request;
				request.onupgradeneeded = () => {
					if (this.closed || !lease.valid()) {
						request.transaction?.abort();
						return;
					}
					const db = request.result;
					clearContentHints(this.registration.cache.databaseName);
					for (const name of [...db.objectStoreNames]) db.deleteObjectStore(name);
					for (const name of workspaceReadStores) db.createObjectStore(name, { keyPath: 'key' });
				};
				// Release optional callers, but keep one native request until its blocker closes.
				request.onblocked = unavailable;
				request.onerror = () => {
					this.openingRequest = undefined;
					this.releaseDisk();
					if (this.opening === attempt) this.opening = undefined;
					this.retryAt = Date.now() + Math.min(5000, 250 * 2 ** Math.min(this.openFailures++, 5));
					unavailable();
				};
				request.onsuccess = () => {
					this.openingRequest = undefined;
					const db = request.result;
					if (this.closed || !lease.valid()) {
						db.close();
						this.releaseDisk();
						unavailable();
						return;
					}
					db.onversionchange = () => this.close();
					// A late successful open is available to the next admitted cache read.
					this.database = db;
					this.openFailures = 0;
					this.retryAt = 0;
					this.opening = undefined;
					finish(db);
				};
			} catch {
				this.opening = undefined;
				this.releaseDisk();
				unavailable();
			}
		})().catch(() => {
			this.opening = undefined;
			this.releaseDisk();
			unavailable();
		});
		return attempt;
	}
	/** Only a caller's live fingerprint selects immutable prose from disk. */
	async readTemplateSource(
		fingerprint: string,
		signal?: AbortSignal
	): Promise<TemplateProse | undefined> {
		const generation = this.generation;
		const prose = await this.storageTransaction(
			['templateSources'],
			'readonly',
			async (tx) => {
				const value: unknown = await idbValue(tx.objectStore('templateSources').get(fingerprint));
				signal?.throwIfAborted();
				if (!this.isCurrent(generation)) return;
				if (value === undefined) {
					this.hints.reject('templateSources', fingerprint);
					this.deferAccess('templateSources', fingerprint, generation);
					return;
				}
				if (!validTemplateSource(value, this.companyId)) {
					this.hints.reject('templateSources', fingerprint);
					this.deferAccess('templateSources', fingerprint, generation);
					return;
				}
				this.deferAccess('templateSources', fingerprint, generation, {
					bytes: value.bytes,
					usedAt: value.usedAt
				});
				return immutable(value.prose) as TemplateProse;
			},
			generation,
			() => !signal?.aborted,
			250,
			signal
		);
		if (!prose) return;
		const digest = await sourceFingerprint(prose.blocks);
		signal?.throwIfAborted();
		if (!this.isCurrent(generation)) return;
		if (digest !== fingerprint) {
			this.hints.reject('templateSources', fingerprint);
			return;
		}
		return prose;
	}
	writeTemplateSource(prose: TemplateProse, valid: () => boolean) {
		this.enqueue(async (generation) => {
			if (!valid() || !prose.templateSourceFingerprint) return;
			const source = immutableDocumentSource(prose.blocks);
			const value = {
				version: 1 as const,
				key: prose.templateSourceFingerprint,
				savedAt: Date.now(),
				usedAt: Date.now(),
				prose: Object.freeze({
					templateSourceFingerprint: prose.templateSourceFingerprint,
					blocks: source.blocks
				}),
				byteFormat: STORAGE_BYTE_FORMAT,
				bytes: 0
			};
			value.bytes = storageRecordBytes(value, new Map([[source.blocks, source.jsonBytes]]));
			await this.writeImmutable(
				'templateSources',
				value,
				TEMPLATE_SOURCE_BYTES,
				4,
				generation,
				valid
			);
		});
	}
	/** Read multiple item details in one readonly IDB transaction instead of N separate transactions. */
	async readTemplateDetails(
		audience: TemplateAudience,
		structure: StructureSnapshot,
		itemIds: readonly string[],
		signal?: AbortSignal
	): Promise<Map<string, TemplateContentSnapshot>> {
		const targets: { itemId: string; key: string }[] = [];
		const heads = new Map(structure.items.map((item) => [item._id as string, item]));
		for (const itemId of itemIds) {
			const head = heads.get(itemId);
			if (head) targets.push({ itemId, key: templateDetailKey(audience, structure, head) });
		}
		if (!targets.length) return new Map();
		const generation = this.generation;
		const loaded = await this.storageTransaction(
			['templateDetails'],
			'readonly',
			async (tx) => {
				const store = tx.objectStore('templateDetails');
				const raw = await Promise.all(targets.map(({ key }) => idbValue<unknown>(store.get(key))));
				signal?.throwIfAborted();
				if (!this.isCurrent(generation)) return new Map<string, TemplateContentSnapshot>();
				const found = new Map<string, TemplateContentSnapshot>();
				for (let i = 0; i < targets.length; i++) {
					const { itemId, key } = targets[i];
					const value = raw[i];
					if (value === undefined || !validTemplateDetail(value, this.companyId)) {
						this.hints.reject('templateDetails', key);
						this.deferAccess('templateDetails', key, generation);
						continue;
					}
					if (value.audience !== audience || !detailMatches(structure, value.snapshot)) {
						this.hints.reject('templateDetails', key);
						continue;
					}
					this.deferAccess('templateDetails', key, generation, {
						bytes: value.bytes,
						usedAt: value.usedAt
					});
					found.set(itemId, immutable(value.snapshot));
				}
				return found;
			},
			generation,
			() => !signal?.aborted,
			250,
			signal
		);
		return loaded ?? new Map();
	}
	private deferAccess(
		storeName: ContentHintStore,
		key: string,
		generation: number,
		receipt?: { bytes: number; usedAt: number }
	) {
		this.maintenance.defer(JSON.stringify([storeName, key]), () => {
			if (!this.isCurrent(generation)) return;
			return this.enqueue(() =>
				this.storageTransaction(
					[storeName],
					'readwrite',
					async (tx) => {
						const store = tx.objectStore(storeName);
						const value: unknown = await idbValue(store.get(key));
						if (!this.isCurrent(generation)) return;
						if (value === undefined) return;
						if (!receipt) {
							const valid =
								storeName === 'templateSources'
									? validTemplateSource(value, this.companyId)
									: validTemplateDetail(value, this.companyId);
							// An invalid read cannot remove a later valid immutable replacement.
							if (!valid) store.delete(key);
						} else if (
							record(value) &&
							value.byteFormat === STORAGE_BYTE_FORMAT &&
							value.usedAt === receipt.usedAt &&
							value.bytes === receipt.bytes
						) {
							const touched = retimeStorageRecord(
								value as TemplateSourceRecord | TemplateDetailRecord,
								Math.max(Date.now(), receipt.usedAt)
							);
							store.put(touched);
						}
						await trimStorageStore(
							store,
							storeName === 'templateSources' ? TEMPLATE_SOURCE_BYTES : TEMPLATE_DETAIL_BYTES,
							storeName === 'templateSources' ? 4 : TEMPLATE_DETAIL_COUNT,
							{ now: Date.now(), maxAge: TEMPLATE_MAX_AGE }
						);
					},
					generation
				)
			);
		});
	}

	forgetTemplateDetail(audience: TemplateAudience, structure: StructureSnapshot, itemId: string) {
		const head = structure.items.find((item) => item._id === itemId);
		if (!head) return;
		this.hints.reject('templateDetails', templateDetailKey(audience, structure, head));
		this.enqueue((generation) =>
			this.storageTransaction(
				['templateDetails'],
				'readwrite',
				async (tx) => {
					tx.objectStore('templateDetails').delete(templateDetailKey(audience, structure, head));
				},
				generation
			)
		);
	}
	writeTemplateDetail(
		audience: TemplateAudience,
		structure: StructureSnapshot,
		snapshot: TemplateContentSnapshot,
		openedAt: number,
		valid: () => boolean
	) {
		this.enqueue(async (generation) => {
			if (!valid() || snapshot.status !== 'present' || !detailMatches(structure, snapshot)) return;
			const value = {
				version: 1 as const,
				key: templateDetailKey(audience, structure, snapshot.item),
				audience,
				savedAt: Date.now(),
				usedAt: openedAt,
				openedAt,
				snapshot,
				byteFormat: STORAGE_BYTE_FORMAT,
				bytes: 0
			};
			value.bytes = storageRecordBytes(value);
			await this.writeImmutable(
				'templateDetails',
				value,
				TEMPLATE_DETAIL_BYTES,
				TEMPLATE_DETAIL_COUNT,
				generation,
				valid
			);
		});
	}
	private async writeImmutable(
		storeName: ContentHintStore,
		value: { key: string; bytes: number; usedAt: number; savedAt: number },
		byteLimit: number,
		countLimit: number,
		generation: number,
		valid: () => boolean
	) {
		// Reject the candidate before inspecting or charging the eviction budget.
		if (value.bytes > byteLimit) return;
		let hint: ContentHint | undefined;
		await this.storageTransaction(
			[storeName],
			'readwrite',
			async (tx) => {
				const store = tx.objectStore(storeName);
				const existing: unknown = await idbValue(store.get(value.key));
				if (
					record(existing) &&
					existing.byteFormat === STORAGE_BYTE_FORMAT &&
					freshTemplate(existing) &&
					!this.hints.isRejected(storeName, value.key)
				) {
					hint = [storeName, value.key, (existing.savedAt as number) + TEMPLATE_MAX_AGE];
					if (
						!(await trimStorageStore(store, byteLimit, countLimit, {
							now: Date.now(),
							maxAge: TEMPLATE_MAX_AGE,
							preferred: new Set([value.key])
						}))
					)
						tx.abort();
					return;
				}

				if (!this.isCurrent(generation) || !valid()) {
					tx.abort();
					return;
				}
				store.put(value);
				hint = [storeName, value.key, value.savedAt + TEMPLATE_MAX_AGE];
				if (
					!(await trimStorageStore(store, byteLimit, countLimit, {
						now: Date.now(),
						maxAge: TEMPLATE_MAX_AGE,
						preferred: new Set([value.key])
					}))
				)
					tx.abort();
			},
			generation,
			valid,
			250,
			undefined,
			() => (hint ? [hint] : [])
		);
	}
	clearTemplates(audience?: TemplateAudience) {
		this.enqueue((generation) =>
			this.storageTransaction(
				workspaceReadStores,
				'readwrite',
				async (tx) => {
					if (!audience) {
						for (const name of workspaceReadStores) tx.objectStore(name).clear();
						return;
					}
					await visitCursor(tx.objectStore('templateDetails'), (cursor) => {
						if (cursor.value.audience === audience) cursor.delete();
					});
				},
				generation
			)
		);
	}

	private async storageTransaction<T>(
		stores: ContentHintStore[],
		mode: IDBTransactionMode,
		run: (tx: IDBTransaction) => Promise<T>,
		generation = this.generation,
		valid: () => boolean = () => true,
		timeout = 250,
		cancel?: AbortSignal,
		additions: () => readonly ContentHint[] = () => []
	): Promise<T | undefined> {
		const current = () => this.isCurrent(generation) && !cancel?.aborted && valid();
		if (!current()) return;
		await waitForRead(this.resetBarrier, this.lifetime.signal, cancel);
		if (!current() || !this.resetReady) return;
		const db = await waitForRead(this.open(), this.lifetime.signal, cancel);
		if (!db || !current()) return;
		const result = await this.runTransaction(
			db,
			stores,
			mode,
			run,
			current,
			timeout,
			cancel,
			additions
		);
		return current() ? result : undefined;
	}
	private runTransaction<T>(
		db: IDBDatabase,
		stores: ContentHintStore[],
		mode: IDBTransactionMode,
		run: (tx: IDBTransaction) => Promise<T>,
		valid: () => boolean,
		timeout = 250,
		cancel?: AbortSignal,
		additions: () => readonly ContentHint[] = () => []
	): Promise<T | undefined> {
		if (mode === 'readonly')
			return this.nativeRunTransaction(db, stores, mode, run, valid, timeout, cancel);
		return this.hints.mutate(
			(signal) =>
				this.nativeRunTransaction(
					db,
					stores,
					mode,
					async (tx) => {
						const value = await run(tx);
						const inventory = await Promise.all(
							stores.map(
								async (store) =>
									[
										store,
										await idbValue(
											tx
												.objectStore(store)
												.getAllKeys(
													undefined,
													store === 'templateSources' ? 4 : TEMPLATE_DETAIL_COUNT
												)
										)
									] as const
							)
						);
						return { value, inventory, additions: additions() };
					},
					valid,
					timeout,
					signal
				),
			valid,
			cancel
		);
	}
	private nativeRunTransaction<T>(
		db: IDBDatabase,
		stores: string[],
		mode: IDBTransactionMode,
		run: (tx: IDBTransaction) => Promise<T>,
		valid: () => boolean,
		timeout = 250,
		cancel?: AbortSignal
	): Promise<T | undefined> {
		return new Promise((resolve) => {
			if (!valid() || this.lifetime.signal.aborted || cancel?.aborted) {
				resolve(undefined);
				return;
			}
			let tx: IDBTransaction;
			try {
				tx = this.transaction(db, stores, mode);
			} catch {
				resolve(undefined);
				return;
			}
			let result: T | undefined;
			let settled = false;
			const finish = (value?: T) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				this.lifetime.signal.removeEventListener('abort', abort);
				cancel?.removeEventListener('abort', abort);
				resolve(value);
			};
			const abort = () => {
				try {
					tx.abort();
				} catch {}
				finish();
			};
			const timer = setTimeout(abort, timeout);
			tx.oncomplete = () => {
				finish(valid() ? result : undefined);
			};
			tx.onerror = tx.onabort = () => {
				finish();
			};
			this.lifetime.signal.addEventListener('abort', abort, { once: true });
			cancel?.addEventListener('abort', abort, { once: true });
			if (!valid() || this.lifetime.signal.aborted || cancel?.aborted) {
				abort();
				return;
			}
			void run(tx)
				.then((value) => {
					if (!settled && valid()) result = value;
					else if (!settled) abort();
				})
				.catch(abort);
		});
	}

	cancelReads = () => this.abortTransactions();
	clear = () => {
		this.configure(false);
		this.configure(true);
	};
	private abortTransactions() {
		for (const tx of this.transactions) {
			try {
				tx.abort();
			} catch {
				/* Already committed or aborted. */
			}
		}
	}
	close() {
		if (this.closed) return;
		this.closed = true;
		this.registration.release();
		this.maintenance.close();
		this.onClose?.();
		this.generation++;
		this.lifetime.abort();
		this.abortTransactions();
		this.releaseOpening?.();
		this.database?.close();
		this.database = undefined;
		this.opening = undefined;
		try {
			this.openingRequest?.transaction?.abort();
		} catch {
			/* Already settled. */
		}
		if (!this.openingRequest) this.releaseDisk();
	}
	private releaseDisk() {
		if (this.openingRequest || this.transactions.size) return;
		this.lease?.release();
		this.lease = undefined;
	}
	purge() {
		this.close();
		deletePersistentCache(this.registration.cache.databaseName);
	}
}
/** Complete UTF-8 JSON records, including metadata; native IDB overhead is unmeasured. */
export const TEMPLATE_SOURCE_BYTES = 16 * 1024 * 1024;
export const TEMPLATE_DETAIL_BYTES = 4 * 1024 * 1024;
export const TEMPLATE_DETAIL_COUNT = 8;
export const TEMPLATE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
export type TemplateProse = { templateSourceFingerprint: string; blocks: SourceBlock[] };
type TemplateSourceRecord = {
	version: 1;
	byteFormat: typeof STORAGE_BYTE_FORMAT;
	key: string;
	savedAt: number;
	usedAt: number;
	prose: TemplateProse;
	bytes: number;
};
type TemplateDetailRecord = {
	version: 1;
	byteFormat: typeof STORAGE_BYTE_FORMAT;
	key: string;
	audience: TemplateAudience;
	savedAt: number;
	openedAt: number;
	usedAt: number;
	snapshot: TemplateContentSnapshot;
	bytes: number;
};
const freshTemplate = (v: Record<string, unknown>) =>
	v.version === 1 && freshStorageRecord(v.savedAt, TEMPLATE_MAX_AGE, Date.now());
const natural = (v: unknown): v is number => number(v) && Number.isSafeInteger(v);
function validRecordBytes(value: Record<string, unknown>, limit: number) {
	return (
		value.byteFormat === STORAGE_BYTE_FORMAT &&
		natural(value.bytes) &&
		value.bytes <= limit &&
		natural(value.usedAt)
	);
}
const sourceIdentity = (v: Record<string, unknown>) =>
	(v.templateSourceId === null || id(v.templateSourceId)) && text(v.templateSourceFingerprint, 256);
function validTemplateSource(v: unknown, companyId: string): v is TemplateSourceRecord {
	return (
		record(v) &&
		freshTemplate(v) &&
		text(v.key, 256) &&
		record(v.prose) &&
		v.prose.templateSourceFingerprint === v.key &&
		Array.isArray(v.prose.blocks) &&
		validTemplate(
			{ blockCount: v.prose.blocks.length, blocks: v.prose.blocks, items: [], itemCount: 0 },
			companyId
		) &&
		validRecordBytes(v, TEMPLATE_SOURCE_BYTES)
	);
}
export function detailMatches(
	structure: StructureSnapshot,
	body: TemplateContentSnapshot
): boolean {
	if (
		!structure.ready ||
		!body.ready ||
		body.status !== 'present' ||
		structure.templateSourceId !== body.templateSourceId ||
		structure.templateSourceFingerprint !== body.templateSourceFingerprint
	)
		return false;
	const head = structure.items.find((h) => h._id === body.item._id);
	return (
		!!head &&
		head.companyId === body.item.companyId &&
		head._creationTime === body.item._creationTime &&
		head.contentRevision === body.item.contentRevision &&
		head.renderKey === body.item.renderKey
	);
}
export function templateDetailKey(
	audience: TemplateAudience,
	source: Pick<StructureSnapshot, 'templateSourceId' | 'templateSourceFingerprint'>,
	head: Pick<
		StructureSnapshot['items'][number],
		'_id' | 'companyId' | '_creationTime' | 'contentRevision' | 'renderKey'
	>
) {
	return JSON.stringify([
		audience,
		head._id,
		head.contentRevision,
		source.templateSourceFingerprint
	]);
}
function validTemplateDetail(v: unknown, companyId: string): v is TemplateDetailRecord {
	if (
		!record(v) ||
		!freshTemplate(v) ||
		!['rep', 'buyer'].includes(v.audience as string) ||
		!record(v.snapshot)
	)
		return false;
	const s = v.snapshot;
	return (
		sourceIdentity(s) &&
		s.ready === true &&
		s.status === 'present' &&
		record(s.item) &&
		id(s.item.renderKey) &&
		s.item.audience === v.audience &&
		validTemplate({ blocks: [], blockCount: 0, items: [s.item], itemCount: 1 }, companyId) &&
		v.key ===
			templateDetailKey(
				v.audience as TemplateAudience,
				s as unknown as StructureSnapshot,
				s.item as unknown as StructureSnapshot['items'][number]
			) &&
		validRecordBytes(v, TEMPLATE_DETAIL_BYTES)
	);
}
function visitCursor(
	store: IDBObjectStore,
	visit: (cursor: IDBCursorWithValue) => void
): Promise<void> {
	return new Promise((resolve, reject) => {
		const request = store.openCursor();
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const cursor = request.result;
			if (!cursor) {
				resolve();
				return;
			}
			visit(cursor);
			cursor.continue();
		};
	});
}
function idbValue<T = unknown>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}
