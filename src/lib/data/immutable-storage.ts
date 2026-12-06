import { ReadAttempt, waitForRead } from '$lib/data/attempt';
import {
	StorageMaintenance,
	trimStorageStore,
	freshStorageRecord
} from '$lib/data/storage-maintenance';
import { ContentManifest } from './content-manifest';
import { clearContentHints } from './content-hint-browser';
import {
	CONTENT_HINT_MAX_AGE,
	type ContentHint,
	type ContentHintStore
} from './content-hint-codec';
import {
	retimeStorageRecord,
	storageRecordBytes,
	STORAGE_BYTE_FORMAT
} from '$lib/utils/json-bytes';
import {
	acquirePersistentCache,
	registerPersistentCacheOwner,
	type PersistentCacheLease,
	type PersistentCacheRegistration,
	type PersistentCache
} from '$lib/data/persistent-cache-registry';

export type StorageOptions = Readonly<{
	cache: PersistentCache;
	store: ContentHintStore;
	schema: number;
	countLimit: number;
	byteLimit: number;
	maxAge?: number;
	group?: { limit: number; key: (key: IDBValidKey) => string };
	sourceKey?: (snapshot: unknown, key: IDBValidKey) => IDBValidKey | undefined;
	validate?: (snapshot: unknown, key: IDBValidKey) => boolean;
}>;
type StoredVersion<Content> = {
	id: string;
	snapshot: Content;
	byteFormat: typeof STORAGE_BYTE_FORMAT;
	bytes: number;
	usedAt: number;
	savedAt?: number;
};
function result<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}
function completed(tx: IDBTransaction) {
	return new Promise<void>((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onabort = tx.onerror = () => reject(tx.error);
	});
}

/** Native lifecycle shared by separate authorized immutable-content adapters. */
export class ImmutableStorage<Content extends object> {
	private closed = false;
	private connection?: IDBDatabase;
	private opening?: Promise<IDBDatabase | undefined>;
	private releaseOpening?: () => void;
	private openingRequest?: IDBOpenDBRequest;
	private transactions = new Set<IDBTransaction>();
	private lease?: PersistentCacheLease;
	private registration: PersistentCacheRegistration;
	private retryAt = 0;
	private failures = 0;
	private lifetime = new AbortController();
	private queue = Promise.resolve();
	private maintenance: StorageMaintenance;
	private hints: ContentManifest;
	constructor(private readonly options: StorageOptions) {
		this.maintenance = new StorageMaintenance(options.countLimit);
		this.registration = registerPersistentCacheOwner(options.cache, () => this.close());
		this.hints = new ContentManifest(
			this.registration,
			options.schema,
			Math.min(24, options.countLimit)
		);
	}
	private fresh(entry: StoredVersion<Content>) {
		return freshStorageRecord(entry.savedAt, this.options.maxAge, Date.now());
	}
	private trim(store: IDBObjectStore, now: number, preferred?: ReadonlySet<IDBValidKey>) {
		return trimStorageStore(store, this.options.byteLimit, this.options.countLimit, {
			now,
			preferred,
			maxAge: this.options.maxAge,
			group: this.options.group,
			sourceKey: this.options.sourceKey,
			validate: this.options.validate
		});
	}
	private validRecord(
		value: unknown,
		id: string,
		validate: (value: unknown) => value is Content
	): value is StoredVersion<Content> {
		if (!value || typeof value !== 'object') return false;
		const entry = value as StoredVersion<Content>;
		const fields = ['id', 'snapshot', 'byteFormat', 'bytes', 'usedAt'];
		if (this.options.maxAge !== undefined) fields.push('savedAt');
		if (
			Object.keys(entry).length !== fields.length ||
			!fields.every((field) => Object.hasOwn(entry, field))
		)
			return false;
		return (
			entry.id === id &&
			entry.byteFormat === STORAGE_BYTE_FORMAT &&
			Number.isSafeInteger(entry.bytes) &&
			entry.bytes >= 0 &&
			entry.bytes <= this.options.byteLimit &&
			Number.isSafeInteger(entry.usedAt) &&
			entry.usedAt >= 0 &&
			this.fresh(entry) &&
			validate(entry.snapshot)
		);
	}

	/** Start optional opening at admitted route/preparation demand, without awaiting it. */
	demand() {
		if (this.hints.any()) void this.open();
	}
	/** Only a positive unexpired manifest admits optional cold IO. */
	current() {
		return !this.closed && !this.registration.signal.aborted;
	}
	hasVersion(id: string) {
		return !this.closed && this.hints.has(this.options.store, id);
	}
	requestHints() {
		return this.hints.requestHints();
	}
	reject(id: string) {
		this.hints.reject(this.options.store, id);
	}
	private failed() {
		this.retryAt = Date.now() + Math.min(5000, 250 * 2 ** Math.min(this.failures++, 5));
	}
	private open(): Promise<IDBDatabase | undefined> {
		if (this.closed || this.registration.signal.aborted || typeof indexedDB === 'undefined')
			return Promise.resolve(undefined);
		this.lease?.touch();
		if (this.connection) return Promise.resolve(this.connection);
		if (this.opening) return this.opening;
		if (Date.now() < this.retryAt) return Promise.resolve(undefined);
		let resolve!: (db?: IDBDatabase) => void;
		const pending = new Promise<IDBDatabase | undefined>((done) => {
			resolve = done;
		});
		this.opening = pending;
		let settled = false;
		const finish = (db?: IDBDatabase) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (this.releaseOpening === unavailable) this.releaseOpening = undefined;
			resolve(db);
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
				this.opening = undefined;
				this.failed();
				finish();
				return;
			}
			this.lease = lease;
			const request = indexedDB.open(this.registration.cache.databaseName, this.options.schema);
			this.openingRequest = request;
			request.onupgradeneeded = () => {
				if (this.closed || !lease.valid()) {
					request.transaction?.abort();
					return;
				}
				const db = request.result;
				clearContentHints(this.registration.cache.databaseName);
				for (const name of [...db.objectStoreNames]) db.deleteObjectStore(name);
				db.createObjectStore(this.options.store, { keyPath: 'id' }).createIndex('lru', 'usedAt');
			};
			// A blocked native request stays alive; callers can use the network immediately.
			request.onblocked = () => finish();
			request.onerror = () => {
				this.openingRequest = undefined;
				this.opening = undefined;
				this.releaseDisk();
				this.failed();
				finish();
			};
			request.onsuccess = () => {
				this.openingRequest = undefined;
				this.opening = undefined;
				const db = request.result;
				if (this.closed || !lease.valid()) {
					db.close();
					this.releaseDisk();
					finish();
					return;
				}
				this.connection = db;
				this.failures = 0;
				this.retryAt = 0;
				db.onversionchange = () => this.close();
				// Adopt late success even after the optional caller's deadline.
				finish(db);
			};
		})().catch(() => {
			this.opening = undefined;
			this.releaseDisk();
			this.failed();
			finish();
		});
		return pending;
	}
	private async transaction<T>(
		db: IDBDatabase,
		mode: IDBTransactionMode,
		work: (tx: IDBTransaction) => Promise<T>,
		cancel?: AbortSignal,
		additions: () => readonly ContentHint[] = () => [],
		valid: () => boolean = () => true
	): Promise<T | undefined> {
		if (mode === 'readonly') return this.nativeTransaction(db, mode, work, cancel);
		return this.hints.mutate(
			async (signal) => {
				const receipt = await this.nativeTransaction(
					db,
					mode,
					async (tx) => {
						const value = await work(tx);
						const keys = await result(
							tx.objectStore(this.options.store).getAllKeys(undefined, this.options.countLimit)
						);
						return {
							value,
							inventory: [[this.options.store, keys]] as const,
							additions: additions()
						};
					},
					signal
				);
				return receipt;
			},
			() => !this.closed && !cancel?.aborted && valid(),
			cancel
		);
	}
	private async nativeTransaction<T>(
		db: IDBDatabase,
		mode: IDBTransactionMode,
		work: (tx: IDBTransaction) => Promise<T>,
		cancel?: AbortSignal
	): Promise<T> {
		const attempt = new ReadAttempt(1000, this.lifetime.signal, cancel);
		let tx: IDBTransaction | undefined;
		const abort = () => {
			try {
				tx?.abort();
			} catch {
				/* Already settled. */
			}
		};
		try {
			attempt.signal.throwIfAborted();
			tx = db.transaction(this.options.store, mode);
			this.transactions.add(tx);
			const release = () => {
				this.transactions.delete(tx!);
				if (this.closed) this.releaseDisk();
			};
			tx.addEventListener('complete', release, { once: true });
			tx.addEventListener('abort', release, { once: true });
			attempt.signal.addEventListener('abort', abort, { once: true });
			const done = completed(tx);
			done.catch(() => {});
			const value = await waitForRead(work(tx), attempt.signal);
			await waitForRead(done, attempt.signal);
			attempt.signal.throwIfAborted();
			return value;
		} catch (error) {
			abort();
			throw error;
		} finally {
			attempt.complete();
			attempt.signal.removeEventListener('abort', abort);
		}
	}
	async get(
		id: string,
		validate: (value: unknown) => value is Content,
		signal?: AbortSignal
	): Promise<Content | undefined> {
		try {
			const db = await this.open();
			if (!db || signal?.aborted) return;
			return await this.transaction(
				db,
				'readonly',
				async (tx) => {
					const store = tx.objectStore(this.options.store);
					const entry: unknown = await result(store.get(id));
					signal?.throwIfAborted();
					this.lifetime.signal.throwIfAborted();
					if (entry === undefined) {
						this.hints.reject(this.options.store, id);
						this.deferAccess(id, validate);
						return;
					}
					if (!this.validRecord(entry, id, validate)) {
						this.hints.reject(this.options.store, id);
						this.deferAccess(id, validate);
						return;
					}
					this.deferAccess(id, validate, { bytes: entry.bytes, usedAt: entry.usedAt });
					return entry.snapshot;
				},
				signal
			);
		} catch {
			/* Optional storage never prevents the authorized recovery read. */
		}
	}
	private deferAccess(
		id: string,
		validate: (value: unknown) => value is Content,
		receipt?: { bytes: number; usedAt: number }
	) {
		this.maintenance.defer(id, () => {
			this.queue = this.queue
				.then(async () => {
					if (this.closed) return;
					const db = await this.open();
					if (!db || this.closed) return;
					await this.transaction(db, 'readwrite', async (tx) => {
						const store = tx.objectStore(this.options.store);
						const entry: unknown = await result(store.get(id));
						this.lifetime.signal.throwIfAborted();
						if (entry === undefined) {
							await this.trim(store, Date.now());
							return;
						}
						if (!receipt) {
							// Recheck invalid rows: a write may have replaced the failed read.
							if (!this.validRecord(entry, id, validate)) store.delete(id);
						} else if (
							entry &&
							typeof entry === 'object' &&
							(entry as StoredVersion<Content>).byteFormat === STORAGE_BYTE_FORMAT &&
							(entry as StoredVersion<Content>).usedAt === receipt.usedAt &&
							(entry as StoredVersion<Content>).bytes === receipt.bytes
						) {
							const touched = retimeStorageRecord(
								entry as StoredVersion<Content>,
								Math.max(Date.now(), receipt.usedAt)
							);
							store.put(touched);
						}
						await this.trim(store, Date.now());
					});
				})
				.catch(() => {});
			return this.queue;
		});
	}
	/** All dependency members are prepared before one native transaction admits them together. */
	put(
		values: readonly { id: string; snapshot: Content; payloadBytes: number }[],
		valid: () => boolean
	) {
		if (
			this.closed ||
			!valid() ||
			!values.length ||
			values.some(({ payloadBytes }) => !Number.isSafeInteger(payloadBytes) || payloadBytes < 0)
		)
			return;
		this.queue = this.queue
			.then(async () => {
				if (this.closed || !valid()) return;
				const now = Date.now();
				const entries = values.map(({ id, snapshot, payloadBytes }) => {
					const entry: StoredVersion<Content> = {
						id,
						snapshot,
						byteFormat: STORAGE_BYTE_FORMAT,
						bytes: 0,
						usedAt: now,
						...(this.options.maxAge === undefined ? {} : { savedAt: now })
					};
					entry.bytes = storageRecordBytes(
						entry,
						new Map<object, number>([[snapshot, payloadBytes]])
					);
					return entry;
				});
				if (entries.reduce((bytes, entry) => bytes + entry.bytes, 0) > this.options.byteLimit)
					return;
				const db = await this.open();
				if (!db || !valid()) return;
				const hints: ContentHint[] = [];
				await this.transaction(
					db,
					'readwrite',
					async (tx) => {
						const store = tx.objectStore(this.options.store);
						const existing = await Promise.all(
							entries.map((entry) =>
								result<StoredVersion<Content> | undefined>(store.get(entry.id))
							)
						);
						if (this.closed || this.registration.signal.aborted || !valid()) {
							tx.abort();
							return;
						}
						for (const [index, entry] of entries.entries()) {
							const previous = existing[index];
							const duplicate =
								previous?.byteFormat === STORAGE_BYTE_FORMAT &&
								freshStorageRecord(previous.savedAt, this.options.maxAge, now) &&
								Number.isSafeInteger(previous.bytes) &&
								previous.bytes >= 0 &&
								previous.bytes <= this.options.byteLimit &&
								Number.isSafeInteger(previous.usedAt) &&
								previous.usedAt >= 0 &&
								(this.options.validate?.(previous.snapshot, entry.id) ?? true) &&
								!this.hints.isRejected(this.options.store, entry.id);
							if (!duplicate) store.put(entry);
							hints.push([
								this.options.store,
								entry.id,
								((duplicate ? previous.savedAt : entry.savedAt) ?? now) +
									(this.options.maxAge ?? CONTENT_HINT_MAX_AGE)
							]);
						}
						if (
							!(await this.trim(store, Date.now(), new Set(entries.map((entry) => entry.id)))) ||
							!valid()
						)
							tx.abort();
					},
					undefined,
					() => hints,
					valid
				);
			})
			.catch(() => {});
	}
	remove(id: string, valid: () => boolean) {
		if (this.closed || !valid()) return;
		this.hints.reject(this.options.store, id);
		this.queue = this.queue
			.then(async () => {
				if (this.closed || !valid()) return;
				const db = await this.open();
				if (!db || this.closed || !valid()) return;
				await this.transaction(
					db,
					'readwrite',
					async (tx) => {
						if (this.closed || !valid()) return;
						const store = tx.objectStore(this.options.store);
						store.delete(id);
						await this.trim(store, Date.now());
					},
					undefined,
					undefined,
					valid
				);
			})
			.catch(() => {});
	}

	/** Withdraw this private handle and its hints without deleting reusable buyer bytes. */
	retire() {
		this.registration.retire();
		this.close();
	}
	close() {
		if (this.closed) return;
		this.closed = true;
		this.registration.release();
		this.maintenance.close();
		this.lifetime.abort();
		this.releaseOpening?.();
		this.connection?.close();
		this.connection = undefined;
		try {
			this.openingRequest?.transaction?.abort();
		} catch {
			/* Already settled. */
		}
		// Keep the deletion lock until an uncancelable native open reaches a terminal event.
		if (!this.openingRequest) this.releaseDisk();
	}
	private releaseDisk() {
		if (this.openingRequest || this.transactions.size) return;
		this.lease?.release();
		this.lease = undefined;
	}
}
