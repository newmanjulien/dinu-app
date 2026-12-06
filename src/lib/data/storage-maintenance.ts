import { afterStartupPaint } from './startup/perf';
import { STORAGE_BYTE_FORMAT } from '$lib/utils/json-bytes';

export type StorageRetention = {
	preferred?: ReadonlySet<IDBValidKey>;
	group?: { limit: number; key: (key: IDBValidKey) => string };
	maxAge?: number;
	now: number;
	/** Source-backed definitions have one immutable source dependency. */
	sourceKey?: (snapshot: unknown, key: IDBValidKey) => IDBValidKey | undefined;
	validate?: (snapshot: unknown, key: IDBValidKey) => boolean;
};

export function freshStorageRecord(savedAt: unknown, maxAge: number | undefined, now: number) {
	return (
		maxAge === undefined ||
		(typeof savedAt === 'number' &&
			Number.isSafeInteger(savedAt) &&
			savedAt >= 0 &&
			savedAt <= now &&
			now - savedAt <= maxAge)
	);
}

/** Reclaim invalid/expired rows first, then retain resolvable content within every budget. */
export async function trimStorageStore(
	store: IDBObjectStore,
	byteLimit: number,
	countLimit: number,
	policy: StorageRetention
) {
	const rows = new Map<
		IDBValidKey,
		{ key: IDBValidKey; bytes: number; usedAt: number; source?: IDBValidKey }
	>();
	await new Promise<void>((resolve, reject) => {
		const request = store.openCursor();
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const cursor = request.result;
			if (!cursor) return resolve();
			const row = cursor.value;
			if (
				!row ||
				row.byteFormat !== STORAGE_BYTE_FORMAT ||
				!Number.isSafeInteger(row.bytes) ||
				row.bytes < 0 ||
				row.bytes > byteLimit ||
				!Number.isSafeInteger(row.usedAt) ||
				row.usedAt < 0 ||
				!freshStorageRecord(row.savedAt, policy.maxAge, policy.now) ||
				(policy.validate && !policy.validate(row.snapshot, cursor.primaryKey))
			)
				cursor.delete();
			else
				rows.set(cursor.primaryKey, {
					key: cursor.primaryKey,
					bytes: row.bytes,
					usedAt: row.usedAt,
					source: policy.sourceKey?.(row.snapshot, cursor.primaryKey)
				});
			cursor.continue();
		};
	});
	for (const row of rows.values()) {
		if (row.source !== undefined && !rows.has(row.source)) {
			store.delete(row.key);
			rows.delete(row.key);
		}
	}
	const preferred = new Set(policy.preferred);
	for (const key of preferred) {
		const row = rows.get(key);
		if (!row) return false;
		if (row.source !== undefined) preferred.add(row.source);
	}
	let bytes = 0;
	const retained = new Set<IDBValidKey>();
	const groups = new Map<string, number>();
	const keep = (keys: readonly IDBValidKey[]) => {
		const additions = keys.filter((key) => !retained.has(key));
		const addedGroups = new Map<string, number>();
		let addedBytes = 0;
		for (const key of additions) {
			addedBytes += rows.get(key)!.bytes;
			const group = policy.group?.key(key);
			if (group !== undefined) addedGroups.set(group, (addedGroups.get(group) ?? 0) + 1);
		}
		if (retained.size + additions.length > countLimit || bytes + addedBytes > byteLimit)
			return false;
		for (const [key, count] of addedGroups)
			if ((groups.get(key) ?? 0) + count > policy.group!.limit) return false;
		bytes += addedBytes;
		for (const key of additions) retained.add(key);
		for (const [key, count] of addedGroups) groups.set(key, (groups.get(key) ?? 0) + count);
		return true;
	};
	// Protect the entire admission, including a source whose fresh body was not rewritten.
	if (!keep([...preferred])) return false;
	for (const row of [...rows.values()].sort((a, b) => b.usedAt - a.usedAt)) {
		if (retained.has(row.key)) continue;
		keep(row.source === undefined ? [row.key] : [row.key, row.source]);
	}
	for (const key of rows.keys()) {
		if (!retained.has(key)) store.delete(key);
	}
	return true;
}

/** Disposable per-key maintenance; never part of a foreground storage read. */
export class StorageMaintenance {
	private work = new Map<string, () => Promise<unknown> | void>();
	private cancelPaint?: () => void;
	private timer?: ReturnType<typeof setTimeout>;
	private closed = false;
	private running = false;
	private visibility = () => this.schedule();
	constructor(private readonly limit: number) {
		if (typeof document !== 'undefined')
			document.addEventListener('visibilitychange', this.visibility);
	}
	defer(key: string, run: () => Promise<unknown> | void) {
		if (this.closed) return;
		this.work.delete(key);
		this.work.set(key, run);
		if (this.work.size > this.limit) this.work.delete(this.work.keys().next().value!);
		this.schedule();
	}
	private schedule() {
		if (
			this.closed ||
			this.running ||
			!this.work.size ||
			this.cancelPaint ||
			this.timer ||
			typeof requestAnimationFrame === 'undefined' ||
			(typeof document !== 'undefined' && document.hidden)
		)
			return;
		this.cancelPaint = afterStartupPaint(() => {
			this.cancelPaint = undefined;
			this.timer = setTimeout(() => {
				this.timer = undefined;
				if (this.closed || (typeof document !== 'undefined' && document.hidden)) return;
				void this.flush();
			}, 0);
		});
	}
	private async flush() {
		const work = [...this.work.values()];
		this.work.clear();
		this.running = true;
		try {
			await Promise.allSettled(work.map((run) => Promise.resolve().then(run)));
		} finally {
			this.running = false;
			this.schedule();
		}
	}
	clear() {
		this.cancelPaint?.();
		this.cancelPaint = undefined;
		clearTimeout(this.timer);
		this.timer = undefined;
		this.work.clear();
	}
	close() {
		this.closed = true;
		this.clear();
		if (typeof document !== 'undefined')
			document.removeEventListener('visibilitychange', this.visibility);
	}
}
