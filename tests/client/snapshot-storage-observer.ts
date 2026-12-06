import { IDBDatabase, IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { vi } from 'vitest';
import * as storageBytes from '../../src/lib/utils/json-bytes';
import { contentManifestKey } from '../../src/lib/data/content-hint-codec';

// Observe real storage work in an isolated IndexedDB factory. Call close before
// restoring mocks/globals so asynchronous writes finish under the same observer.
export function observeSnapshotStorage() {
	let immutableWrites = 0;
	const transactions = new Set<Promise<void>>();
	const connections = new Set<IDBDatabase>();
	let onImmutableWrite: ((value: { id: string }, tx: IDBTransaction) => void) | undefined;
	let onPublication: (() => void) | undefined;
	const touches = new WeakSet<object>();
	const retime = storageBytes.retimeStorageRecord;
	vi.spyOn(storageBytes, 'retimeStorageRecord').mockImplementation((...args) => {
		const row = retime(...args);
		touches.add(row);
		return row;
	});
	vi.stubGlobal('indexedDB', new IDBFactory());
	// Native Node 24 Web Locks coordinate disk access; no live cross-test channel is needed.
	vi.stubGlobal('BroadcastChannel', undefined);
	const registry = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		get length() {
			return registry.size;
		},
		key: (index: number) => [...registry.keys()][index] ?? null,
		getItem: (key: string) => registry.get(key) ?? null,
		setItem: (key: string, value: string) => {
			registry.set(key, value);
			onPublication?.();
		},
		removeItem: (key: string) => registry.delete(key),
		clear: () => registry.clear()
	});

	const transaction = IDBDatabase.prototype.transaction;
	vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
		this: IDBDatabase,
		...args
	) {
		connections.add(this);
		const tx = transaction.apply(this, args);
		const done = new Promise<void>((resolve) => {
			tx.addEventListener('complete', () => resolve(), { once: true });
			tx.addEventListener('abort', () => resolve(), { once: true });
		});
		transactions.add(done);
		void done.then(() => transactions.delete(done));
		return tx;
	});

	const put = IDBObjectStore.prototype.put;
	vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
		this: IDBObjectStore,
		...args
	) {
		const request = put.apply(this, args);
		if (this.name === 'snapshots') {
			// Count every prose insertion/rewrite, including accidental duplicates.
			// Only the actual retiming helper's result is maintenance.
			if (args[0].snapshot?.kind === 'source' && !touches.has(args[0])) immutableWrites++;
			onImmutableWrite?.(args[0], this.transaction);
		}
		return request;
	});

	return {
		get immutableWrites() {
			return immutableWrites;
		},
		// Cold reopen requires the native definition commit and its later published hint.
		committedVersion(versionId: string) {
			return new Promise<void>((resolve, reject) => {
				onImmutableWrite = (value, tx) => {
					if (value.id !== versionId) return;
					onImmutableWrite = undefined;
					let committed = false;
					onPublication = () => {
						const raw = registry.get(contentManifestKey(tx.db.name));
						const manifest = raw ? JSON.parse(raw) : undefined;
						if (
							committed &&
							manifest?.records.some(
								([store, key]: [string, string]) => store === 'snapshots' && key === versionId
							)
						) {
							onPublication = undefined;
							resolve();
						}
					};
					tx.addEventListener(
						'complete',
						() => {
							committed = true;
							onPublication?.();
						},
						{ once: true }
					);
					tx.addEventListener('abort', () => reject(tx.error), { once: true });
				};
			});
		},
		async close() {
			try {
				// Include work queued between transactions before closing connections.
				do {
					await Promise.all(transactions);
					await new Promise<void>((resolve) => setImmediate(resolve));
				} while (transactions.size);
			} finally {
				for (const connection of connections) connection.close();
				onImmutableWrite = undefined;
				onPublication = undefined;
			}
		}
	};
}
