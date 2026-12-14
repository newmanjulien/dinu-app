import { browser } from '$app/environment';
import { env } from '$env/dynamic/public';
import { readDraft, type ContractDraft } from '../draft-values';

export type { ContractDraft } from '../draft-values';

export type DraftOwner = {
	flush: () => Promise<boolean>;
	hasLocalIntent: () => boolean;
};

export type DraftRecovery = {
	id: string;
	journal: DraftJournal;
	draft: ContractDraft | null;
};

const prefix = (userId: string) =>
	`dinu:drafts:v7:${encodeURIComponent(env.PUBLIC_CONVEX_URL ?? '')}:${encodeURIComponent(userId)}:`;

function discardNamespace(namespace: string): boolean {
	if (!browser) return true;
	const keys: string[] = [];
	try {
		for (let i = 0; i < sessionStorage.length; i++) {
			const key = sessionStorage.key(i);
			if (key?.startsWith(namespace)) keys.push(key);
		}
	} catch {
		return false;
	}
	let removed = true;
	for (const key of keys) {
		try {
			sessionStorage.removeItem(key);
		} catch {
			removed = false;
		}
	}
	return removed;
}

/**
 * Instance-owned sessionStorage draft backup scoped to one `(userId, membershipId)` workspace.
 * Replaces the module-level `users` retention map; `DraftStore.clearUserDrafts(userId)` retires
 * active stores for that user and clears browser storage.
 */
export class DraftStore {
	private static activeStores = new Set<DraftStore>();
	private static unreadableUsers = new Set<string>();
	private static userEpochs = new Map<string, number>();

	private active = true;
	private storageReadable: boolean;
	private readonly memory = new Map<string, ContractDraft | null>();
	private readonly owners = new Map<string, DraftOwner>();
	readonly namespace: string;

	constructor(
		readonly userId: string,
		readonly membershipId: string
	) {
		this.namespace = prefix(userId) + encodeURIComponent(membershipId) + ':';
		this.storageReadable = !DraftStore.unreadableUsers.has(userId);
		DraftStore.activeStores.add(this);
	}

	get isActive() {
		return this.active;
	}

	keyFor(contractId: string) {
		return this.namespace + encodeURIComponent(contractId);
	}

	journal(contractId: string): DraftJournal {
		return new DraftJournal(this, contractId);
	}

	registerOwner(key: string, owner: DraftOwner) {
		if (this.active) this.owners.set(key, owner);
		return () => {
			if (this.owners.get(key) === owner) this.owners.delete(key);
		};
	}

	ownerFor(key: string): DraftOwner | undefined {
		return this.active ? this.owners.get(key) : undefined;
	}

	read(key: string, contractId: string): ContractDraft | null {
		if (!browser || !this.active) return null;
		if (this.memory.has(key)) return structuredClone(this.memory.get(key)!);
		if (!this.storageReadable) return null;
		try {
			const stored = sessionStorage.getItem(key);
			const value = readDraft(JSON.parse(stored ?? 'null'), contractId);
			if (value) {
				this.memory.set(key, value);
				return structuredClone(value);
			}
			if (stored) sessionStorage.removeItem(key);
		} catch {
			/* Storage unavailable or unreadable. */
		}
		return null;
	}

	write(key: string, draft: ContractDraft | null) {
		if (!browser || !this.active) return;
		this.memory.set(key, draft ? structuredClone(draft) : null);
		try {
			if (draft) sessionStorage.setItem(key, JSON.stringify(draft));
			else sessionStorage.removeItem(key);
		} catch {
			/* Storage unavailable; memory map retains current draft. */
		}
	}

	discover(): DraftRecovery[] {
		if (!browser || !this.active) return [];
		const ids = new Set<string>();
		const collect = (key: string | null) => {
			if (!key?.startsWith(this.namespace)) return;
			const encoded = key.slice(this.namespace.length);
			if (!encoded || encoded.includes(':')) return;
			try {
				ids.add(decodeURIComponent(encoded));
			} catch {
				/* Invalid key cannot be replayed. */
			}
		};
		for (const key of this.memory.keys()) collect(key);
		try {
			if (this.storageReadable)
				for (let i = 0; i < sessionStorage.length; i++) collect(sessionStorage.key(i));
		} catch {
			/* Memory remains usable. */
		}
		const records: DraftRecovery[] = [];
		for (const id of ids) {
			const journal = this.journal(id);
			const draft = journal.read();
			if (draft) records.push({ id, journal, draft });
		}
		return records;
	}

	destroy() {
		this.active = false;
		this.memory.clear();
		this.owners.clear();
		DraftStore.activeStores.delete(this);
	}

	/** Discard all browser drafts for `userId` and retire any live DraftStore instances for that user. */
	static clearUserDrafts(userId: string) {
		DraftStore.userEpochs.set(userId, (DraftStore.userEpochs.get(userId) ?? 0) + 1);
		for (const store of [...DraftStore.activeStores]) {
			if (store.userId === userId) store.destroy();
		}
		if (!discardNamespace(prefix(userId))) {
			// A returning user may create new intent, but cannot recover the failed purge's records.
			DraftStore.unreadableUsers.add(userId);
		} else {
			DraftStore.unreadableUsers.delete(userId);
		}
	}

	/** Capture before an async exit; a retired owner cannot clear a replacement's drafts. */
	static captureUserCleanup(userId: string): () => void {
		const epoch = DraftStore.userEpochs.get(userId) ?? 0;
		let ran = false;
		return () => {
			if (ran || (DraftStore.userEpochs.get(userId) ?? 0) !== epoch) return;
			ran = true;
			DraftStore.clearUserDrafts(userId);
		};
	}

	static isStorageReadable(userId: string): boolean {
		return !DraftStore.unreadableUsers.has(userId);
	}

	/** Find an active store matching `(userId, membershipId)` when an external caller creates a standalone journal. */
	static activeFor(userId: string, membershipId: string): DraftStore | undefined {
		for (const store of DraftStore.activeStores) {
			if (store.active && store.userId === userId && store.membershipId === membershipId)
				return store;
		}
		return undefined;
	}
}

/** Lightweight sessionStorage draft backup handle for one contract. */
export class DraftJournal {
	private readonly store: DraftStore | undefined;
	private readonly key: string;
	private readonly userId: string;
	private readonly membershipId: string;
	private readonly contractId: string;

	constructor(storeOrUserId: DraftStore | string, contractId: string, membershipId?: string) {
		this.contractId = contractId;
		if (storeOrUserId instanceof DraftStore) {
			this.store = storeOrUserId;
			this.userId = storeOrUserId.userId;
			this.membershipId = storeOrUserId.membershipId;
			this.key = storeOrUserId.keyFor(contractId);
		} else {
			this.userId = storeOrUserId;
			this.membershipId = membershipId ?? '';
			this.key =
				prefix(this.userId) +
				encodeURIComponent(this.membershipId) +
				':' +
				encodeURIComponent(contractId);
		}
	}

	private currentStore(): DraftStore | undefined {
		return this.store ?? DraftStore.activeFor(this.userId, this.membershipId);
	}

	registerOwner(owner: DraftOwner) {
		const store = this.currentStore();
		return store ? store.registerOwner(this.key, owner) : () => {};
	}

	get owner() {
		return this.currentStore()?.ownerFor(this.key);
	}

	get hasStoredIntent() {
		return Boolean(this.read());
	}

	read(): ContractDraft | null {
		const store = this.currentStore();
		if (store) return store.read(this.key, this.contractId);
		if (!browser || !DraftStore.isStorageReadable(this.userId)) return null;
		try {
			const stored = sessionStorage.getItem(this.key);
			const value = readDraft(JSON.parse(stored ?? 'null'), this.contractId);
			if (value) return structuredClone(value);
			if (stored) sessionStorage.removeItem(this.key);
		} catch {
			/* Storage unavailable or unreadable. */
		}
		return null;
	}

	discard() {
		this.write(null);
	}

	write(draft: ContractDraft | null) {
		const store = this.currentStore();
		if (store) {
			store.write(this.key, draft);
			return;
		}
		if (!browser) return;
		try {
			if (draft) sessionStorage.setItem(this.key, JSON.stringify(draft));
			else sessionStorage.removeItem(this.key);
		} catch {
			/* Storage unavailable. */
		}
	}
}
