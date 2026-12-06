import {
	contentManifestKey,
	contentHintScope,
	readContentManifest,
	contentRequestHints,
	type ContentHint,
	type ContentHintStore
} from './content-hint-codec';
import { clearContentHints, publishContentHints } from './content-hint-browser';
import { ReadAttempt, waitForRead } from './attempt';
import {
	coordinatePersistentCache,
	type PersistentCacheRegistration
} from './persistent-cache-registry';

export type ContentHintInventory = readonly (readonly [ContentHintStore, readonly IDBValidKey[]])[];
export type ContentHintMutation<T> = {
	value: T;
	inventory: ContentHintInventory;
	additions?: readonly ContentHint[];
};

/** A bounded record manifest admits optional IO; it is never a content or access receipt. */
export class ContentManifest {
	private negatives = new Set<string>();
	private withdrawn = false;
	private failed = false;
	private eventNegatives = new Set<string>();
	private scope?: Promise<string>;
	constructor(
		private readonly registration: PersistentCacheRegistration,
		private readonly schema: number,
		private readonly limit: number
	) {
		const storageEvent = (event: StorageEvent) => {
			if (event.key !== null && event.key !== contentManifestKey(registration.cache.databaseName))
				return;
			// Use delivered values: a later write must not hide an earlier eviction/clear.
			const before = readContentManifest(event.oldValue, schema);
			const after = readContentManifest(event.newValue, schema);
			this.failed = !after;
			const retained = new Set(
				after?.records.map(([store, key]) => this.address(store, key)) ?? []
			);
			for (const [store, key] of before?.records ?? []) {
				const address = this.address(store, key);
				if (!retained.has(address)) this.eventNegatives.add(address);
			}
			for (const address of retained) this.eventNegatives.delete(address);
			while (this.eventNegatives.size > this.limit)
				this.eventNegatives.delete(this.eventNegatives.values().next().value!);
		};
		// This deterministic address is captured before any write can publish it.
		const withdraw = () => {
			this.withdrawn = true;
			this.negatives.clear();
			this.eventNegatives.clear();
			if (typeof window !== 'undefined') window.removeEventListener('storage', storageEvent);
			// Ordinary navigation releases a handle; actual retirement invalidates disk hints.
			if (registration.retirement.aborted) clearContentHints(registration.cache.databaseName);
		};
		registration.signal.addEventListener('abort', withdraw, { once: true });
		if (registration.signal.aborted) withdraw();
		else if (typeof window !== 'undefined') window.addEventListener('storage', storageEvent);
	}
	private address(store: ContentHintStore, key: string) {
		return JSON.stringify([store, key]);
	}
	private read() {
		return readContentManifest(
			localStorage.getItem(contentManifestKey(this.registration.cache.databaseName)),
			this.schema
		);
	}
	any() {
		if (this.withdrawn || this.failed || this.registration.signal.aborted) return false;
		try {
			return !!this.read()?.records.some(
				([store, key]) =>
					!this.negatives.has(this.address(store, key)) &&
					!this.eventNegatives.has(this.address(store, key))
			);
		} catch {
			return false;
		}
	}
	requestHints() {
		try {
			if (this.withdrawn || this.failed || this.registration.signal.aborted)
				return contentRequestHints([]);
			const row = this.read();
			const records = row?.records.filter(([store, key]) => {
				const address = this.address(store, key);
				return !this.negatives.has(address) && !this.eventNegatives.has(address);
			});
			return contentRequestHints(row && records?.length ? [{ ...row, records }] : []);
		} catch {
			return contentRequestHints([]);
		}
	}
	has(store: ContentHintStore, key: string) {
		if (
			this.withdrawn ||
			this.failed ||
			this.registration.signal.aborted ||
			this.negatives.has(this.address(store, key)) ||
			this.eventNegatives.has(this.address(store, key))
		)
			return false;
		try {
			return !!this.read()?.records.some(([name, id]) => name === store && id === key);
		} catch {
			return false;
		}
	}
	reject(store: ContentHintStore, key: string) {
		this.negatives.delete(this.address(store, key));
		this.negatives.add(this.address(store, key));
		if (this.negatives.size > this.limit)
			this.negatives.delete(this.negatives.values().next().value!);
	}
	isRejected(store: ContentHintStore, key: string) {
		return this.negatives.has(this.address(store, key));
	}
	async mutate<T>(
		run: (signal: AbortSignal) => Promise<ContentHintMutation<T> | undefined>,
		valid: () => boolean = () => true,
		cancel?: AbortSignal
	): Promise<T | undefined> {
		const attempt = new ReadAttempt(1000, this.registration.signal, cancel);
		let committed = false;
		try {
			return await waitForRead(
				coordinatePersistentCache(
					this.registration,
					async (registered) => {
						const current = () => registered() && valid() && !this.withdrawn;
						if (!current()) return;
						const result = await run(attempt.signal);
						if (!result || !current()) return;
						try {
							const id = await waitForRead(
								(this.scope ??= contentHintScope(this.registration.cache.databaseName)),
								attempt.signal
							);
							if (!current()) return;
							const inventory = new Map(
								result.inventory.map(([store, keys]) => [store, new Set(keys)])
							);
							const previous = this.read();
							const known = previous?.records ?? [];
							const merged = new Map<string, ContentHint>();
							for (const hint of [...(result.additions ?? []), ...known]) {
								const [store, key, expires] = hint;
								const address = this.address(store, key);
								if (
									expires <= Date.now() ||
									(inventory.has(store) && !inventory.get(store)!.has(key))
								)
									continue;
								if (!merged.has(address)) merged.set(address, hint);
							}
							const records = [...merged.values()].slice(0, this.limit);
							// Ordinary LRU touches do not change availability or original-write age.
							if (
								!result.additions?.length &&
								previous?.id === id &&
								JSON.stringify(records) === JSON.stringify(known)
							) {
								committed = true;
								return current() ? result.value : undefined;
							}
							await publishContentHints(
								this.registration.cache.databaseName,
								{ id, revision: crypto.randomUUID(), schema: this.schema, records },
								current,
								attempt.signal
							);
							if (current()) {
								committed = true;
								this.failed = false;
								for (const [store, key] of result.additions ?? []) {
									this.negatives.delete(this.address(store, key));
									this.eventNegatives.delete(this.address(store, key));
								}
							}
						} catch {
							// A failed manifest disables admission even when native storage remains open.
							if (current()) {
								this.failed = true;
								clearContentHints(this.registration.cache.databaseName);
							}
						}
						return current() ? result.value : undefined;
					},
					attempt.signal
				),
				attempt.signal
			);
		} catch {
			return;
		} finally {
			attempt.complete();
			if (!committed && !this.registration.signal.aborted && valid()) {
				this.failed = true;
				clearContentHints(this.registration.cache.databaseName);
			}
		}
	}
}
