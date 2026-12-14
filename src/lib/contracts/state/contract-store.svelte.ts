import { browser } from '$app/environment';
import { preloadCode } from '$app/navigation';
import type { ConvexClient } from 'convex/browser';
import type { FunctionReturnType } from 'convex/server';
import { getContext, setContext, untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { ReadAttempt, waitForRead } from '$lib/data/attempt';
import { retirePersistentCaches } from '$lib/data/persistent-cache-registry';
import { queryOnce, type SnapshotClient } from '$lib/data/query-once';
import {
	registerSavedContentOpportunity,
	savedStartupAcquisition
} from '$lib/data/startup/acquisition';
import type { SavedReadIdentity, SavedStartupRead } from '$lib/data/startup/saved';
import { lookupStorage } from '$lib/data/storage-lookup';
import {
	materializeContent,
	sameFrozenContentIdentity,
	type ImmutableContentWire
} from '$lib/document/source/content-wire';
import { ImmutableContentStore } from '$lib/document/source/immutable-content';
import type { SourceBlock } from '$lib/document/source/source-model';
import { recordColdStart } from '$lib/document/runtime/render-perf';
import { validTemplate } from '$lib/templates/content-validation';
import type { TemplateContent } from '$lib/templates/model';
import { immutable } from '$lib/utils/immutable';
import type { SessionEditor } from '$lib/workspace/state/viewer-session.svelte';
import { clearConfirmedCache, createCacheScope, type CacheScope } from '../browser-storage';
import { optimisticRemove, optimisticRename } from '../optimistic';
import { validSnapshot } from '../persisted-values';
import {
	olderContractState,
	persistedContractMetadata,
	type ContractSnapshotResult,
	type ContractState,
	type ReadyContract
} from '../saved';
import {
	SNAPSHOT_BYTES,
	SNAPSHOT_ENTRIES,
	SnapshotStorage,
	type SnapshotEntry
} from '../snapshot-storage';
import {
	ContractMetadataRead,
	ContractSession,
	type ContractCacheAccess,
	type ContractMetadata,
	type ContractSessionOwner,
	type LiveMetadata,
	type RequestDelivery,
	type SaveNotice,
	type SaveStatus
} from './contract-session.svelte';
import { DraftStore, type DraftRecovery } from './draft-store.svelte';
import { ContractPersistence } from './persistence.svelte';

export { ContractSession, ContractMetadataRead };
export type { RequestDelivery, SaveNotice, SaveStatus };

type VersionFlight = { result: Promise<TemplateContent>; attempt: ReadAttempt; consumers: number };
type LiveState = FunctionReturnType<typeof api.contracts.contracts.state>;
type TemplateHint = { versionId: Id<'templateVersions'>; companyId: Id<'companies'> };
type Entry = SnapshotEntry & { contractJson: string; releaseImmutable: () => void };
type Flight = {
	result: Promise<ContractSnapshotResult>;
	attempt: ReadAttempt;
	background: boolean;
	demand: number;
};

const MAX_ENTRIES = SNAPSHOT_ENTRIES;
const MAX_BYTES = SNAPSHOT_BYTES;
const BACKGROUND_CONCURRENCY = 2;
const CANDIDATE_GRACE_MS = 500;

/** Browser-only, membership-scoped snapshots. Mutable state is refreshed on every open. */
export class ContractSnapshotCache {
	private disk: SnapshotStorage;
	private get membershipId() {
		return this.scope.membershipId;
	}
	private client: SnapshotClient | undefined;
	private releaseStartupOpportunity?: () => void;
	private versionFlights = new Map<string, VersionFlight>();
	private hints = new Map<string, TemplateHint>();
	private backoff = new Map<string, { until: number; failures: number }>();
	private epochs = new Map<string, number>();
	private deleted = new Set<string>();
	private entries = new Map<string, Entry>();
	private readonly contentOwner = new ImmutableContentStore<TemplateContent>();
	private readonly wireReceipts = new WeakMap<
		TemplateContent,
		ImmutableContentWire<TemplateContent>
	>();
	private readonly sourceReceipts = new Map<string, WeakRef<SourceBlock[]>>();
	private readonly streamedContents = new WeakSet<TemplateContent>();
	private readonly authorizedContents = new WeakSet<TemplateContent>();
	private companyId?: Id<'companies'>;
	private versionUses = new Map<string, { bytes: number; references: number }>();
	private flights = new Map<string, Flight>();
	private reservation?: {
		id: string;
		flight: Flight;
		phase: 'intent' | 'navigation';
		timer?: ReturnType<typeof setTimeout>;
	};
	private queued = new Set<string>();
	private backgroundIds = new Set<string>();
	private urgentIds = new Set<string>();
	private displaced = new Map<string, { flight: Flight; timer: ReturnType<typeof setTimeout> }>();
	private bytes = 0;
	private backgroundAllowed = false;
	private backgroundAdmission?: () => boolean;
	private lifetime = new AbortController();
	private code: Promise<void> | undefined;
	private listeners = new Set<(data: ReadyContract) => void>();
	private evictions = new Set<(id: string) => void>();
	private failures = new Set<(id: string) => void>();
	private visibility = () => {
		if (document.hidden) this.releaseReservation();
		this.pump();
	};

	constructor(private readonly scope: CacheScope) {
		this.disk = new SnapshotStorage(scope);
		document.addEventListener('visibilitychange', this.visibility);
	}

	subscribe(
		listener: (data: ReadyContract) => void,
		evict: (id: string) => void,
		failed: (id: string) => void
	) {
		this.listeners.add(listener);
		this.evictions.add(evict);
		this.failures.add(failed);
		return () => {
			this.listeners.delete(listener);
			this.evictions.delete(evict);
			this.failures.delete(failed);
		};
	}

	hint(id: string, versionId: Id<'templateVersions'>, companyId: Id<'companies'>) {
		if (this.lifetime.signal.aborted || this.deleted.has(id)) return;
		this.hints.delete(id);
		this.hints.set(id, { versionId, companyId });
		if (this.hints.size > 256) this.hints.delete(this.hints.keys().next().value!);
	}

	templateHint(id: string) {
		return this.hints.get(id);
	}

	private canWarm(id: string) {
		return (this.backoff.get(id)?.until ?? 0) <= Date.now();
	}

	peek(id: string) {
		return this.entries.get(id)?.data;
	}

	/** Mutable state is retained only in this workspace's memory. */
	async restore(id: string, signal?: AbortSignal): Promise<ReadyContract | undefined> {
		if (!signal?.aborted && !this.lifetime.signal.aborted) {
			this.disk.demand();
			return this.peek(id);
		}
	}

	/** Delivered access rejection purges previews without treating a retry as a deletion. */
	invalidate(id: string) {
		this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1);
		this.evict(id);
		for (const listener of this.evictions) listener(id);
	}

	/** Callers supply frozen-loader content; metadata confirmation alone cannot certify a preview. */
	seedConfirmed(data: ReadyContract): ReadyContract | undefined {
		const id = data.id;
		if (this.deleted.has(id) || this.lifetime.signal.aborted || !validSnapshot(data, id)) return;
		try {
			const snapshot = this.immutableContent(data.contract.companyId).rememberVersion(
				data.contract.templateVersionId,
				data.snapshot
			).content;
			if (data.snapshot !== snapshot) data = { ...data, snapshot };
		} catch {
			return;
		}
		const existing = this.peek(id);
		if (existing) {
			if (existing.contract.templateVersionId !== data.contract.templateVersionId) return;
			return this.updateState(id, data.contract) ?? existing;
		}
		this.cancelFlight(id, false);
		this.queued.delete(id);
		const entry = this.remember(id, data);
		if (entry) this.persistVersion(entry.data);
		const confirmed = entry?.data ?? data;
		for (const listener of this.listeners) listener(confirmed);
		return confirmed;
	}

	allowBackground() {
		this.backgroundAllowed = true;
		this.pump();
	}

	/** One captured workspace policy also applies when a settling flight pumps the queue. */
	admitBackground(admitted: () => boolean) {
		this.backgroundAdmission = admitted;
		return () => {
			if (this.backgroundAdmission === admitted) this.backgroundAdmission = undefined;
		};
	}

	/** Transient interaction stops new work without discarding downloads already in progress. */
	suspendBackground() {
		this.backgroundAllowed = false;
	}

	pauseBackground() {
		this.suspendBackground();
		for (const [id, flight] of this.flights)
			if (this.abandoned(id, flight)) this.cancelFlight(id, false);
	}

	private abandoned(id: string, flight: Flight) {
		return (
			!flight.demand &&
			this.reservation?.flight !== flight &&
			(!flight.background || !this.backgroundAllowed || !this.backgroundIds.has(id))
		);
	}

	/** Capture protects only an existing download; it never starts speculative data. */
	reserveIntent(id: string) {
		const flight = this.flights.get(id);
		if (this.reservation?.id !== id || this.reservation.flight !== flight)
			this.releaseReservation();
		if (!flight || this.reservation?.phase === 'navigation') return;
		clearTimeout(this.reservation?.timer);
		const reservation = { id, flight, phase: 'intent' as const };
		this.reservation = reservation;
		this.reservation.timer = setTimeout(() => this.releaseReservation(reservation), 1500);
	}

	/** Kit calls beforeNavigate before publishing navigating (and Home's pause). */
	reserveNavigation(id?: string) {
		if (this.reservation?.id !== id) this.releaseReservation();
		const flight = id ? this.flights.get(id) : undefined;
		clearTimeout(this.reservation?.timer);
		this.reservation = id && flight ? { id, flight, phase: 'navigation' } : undefined;
		const reservation = this.reservation;
		return () => {
			if (reservation) this.releaseReservation(reservation);
		};
	}

	private releaseReservation(expected = this.reservation) {
		if (!expected || this.reservation !== expected) return;
		clearTimeout(expected.timer);
		this.reservation = undefined;
		if (
			this.flights.get(expected.id) === expected.flight &&
			this.abandoned(expected.id, expected.flight)
		)
			this.cancelFlight(expected.id, false);
	}

	private clearDisplacement(id: string) {
		const displaced = this.displaced.get(id);
		if (!displaced) return;
		clearTimeout(displaced.timer);
		this.displaced.delete(id);
	}

	/** Keep displaced downloads briefly; a promoted card may claim their slot immediately. */
	backgroundCandidates(ids: readonly string[], urgentIds: readonly string[] = []) {
		if (this.lifetime.signal.aborted) return;
		const selected = new Set(ids);
		this.backgroundIds = selected;
		this.urgentIds = new Set(urgentIds);
		for (const [id, flight] of this.flights) {
			if (
				selected.has(id) ||
				!flight.background ||
				flight.demand ||
				this.reservation?.flight === flight
			) {
				this.clearDisplacement(id);
				continue;
			}
			if (this.displaced.has(id)) continue;
			const timer = setTimeout(() => {
				this.displaced.delete(id);
				if (
					this.flights.get(id) === flight &&
					!this.backgroundIds.has(id) &&
					!flight.demand &&
					this.reservation?.flight !== flight
				)
					this.cancelFlight(id, false);
				this.pump();
			}, CANDIDATE_GRACE_MS);
			this.displaced.set(id, { flight, timer });
		}
		const missing = ids.filter(
			(id) => !this.deleted.has(id) && this.canWarm(id) && !this.touch(id) && !this.flights.has(id)
		);
		this.queued = new Set([
			...missing.filter((id) => this.urgentIds.has(id)),
			...missing.filter((id) => !this.urgentIds.has(id))
		]);
		this.pump();
	}

	/** Confirmed deletion, distinct from memory eviction. */
	remove(id: string) {
		if (this.deleted.has(id) || this.lifetime.signal.aborted) return;
		this.deleted.add(id);
		this.hints.delete(id);
		this.backoff.delete(id);
		this.evict(id);
		for (const listener of this.evictions) listener(id);
	}

	isDeleted(id: string) {
		return this.deleted.has(id);
	}

	private forgetEntry(id: string) {
		const entry = this.entries.get(id);
		if (!entry) return;
		this.bytes -= entry.bytes - entry.immutableBytes;
		const versionId = entry.data.contract.templateVersionId;
		const version = this.versionUses.get(versionId)!;
		if (--version.references === 0) {
			this.versionUses.delete(versionId);
			this.bytes -= version.bytes;
		}
		this.entries.delete(id);
		entry.releaseImmutable();
	}

	private evict(id: string) {
		if (this.reservation?.id === id) this.releaseReservation();
		this.forgetEntry(id);
		this.queued.delete(id);
		this.cancelFlight(id);
	}

	private touch(id: string) {
		const entry = this.entries.get(id);
		if (!entry) return;
		this.entries.delete(id);
		this.entries.set(id, entry);
		return entry.data;
	}

	private enforceLimits() {
		while (this.entries.size > MAX_ENTRIES || this.bytes > MAX_BYTES) {
			const oldest = this.entries.keys().next().value;
			if (oldest === undefined) break;
			this.evict(oldest);
		}
	}

	/** Membership owns one company; callers still supply current authorized read identity. */
	immutableContent(companyId: Id<'companies'>) {
		this.lifetime.signal.throwIfAborted();
		if (
			!this.scope.userId ||
			!this.membershipId ||
			(this.companyId && this.companyId !== companyId)
		)
			throw new Error('Company access is required.');
		this.companyId = companyId;
		return this.contentOwner;
	}

	retainFrozenVersion(
		versionId: Id<'templateVersions'>,
		companyId: Id<'companies'>,
		content: TemplateContent
	) {
		return this.immutableContent(companyId).retainVersion(versionId, content);
	}

	connect(client: SnapshotClient) {
		this.releaseStartupOpportunity?.();
		this.client = client;
		this.releaseStartupOpportunity = registerSavedContentOpportunity(client, (versionId, scope) => {
			if (
				this.lifetime.signal.aborted ||
				this.scope.namespace !== scope.namespace ||
				this.scope.userId !== scope.userId ||
				this.companyId !== scope.companyId
			)
				return false;
			const content = this.contentOwner.version(versionId)?.content;
			return Boolean(content && this.wireReceipts.has(content));
		});
	}

	private persistVersion(data: ReadyContract) {
		const definition = this.immutableContent(data.contract.companyId).rememberVersion(
			data.contract.templateVersionId,
			data.snapshot
		);
		const wire = this.wireReceipts.get(definition.content);
		if (!wire) return;
		this.disk.put(
			data.contract.templateVersionId,
			definition.content,
			wire,
			() => !this.lifetime.signal.aborted
		);
	}

	/** A stream can reuse already-owned or disk-persisted prose without starting a second query owner. */
	async acceptFrozenContent(
		wire: ImmutableContentWire<TemplateContent>,
		companyId: Id<'companies'>,
		signal?: AbortSignal,
		blocks?: SourceBlock[],
		provenance: 'stream' | 'disk' | 'query' = 'stream'
	): Promise<TemplateContent | undefined> {
		const fingerprint = wire.identity.templateSourceFingerprint;
		let resolvedBlocks = blocks ?? wire.blocks ?? this.sourceReceipts.get(fingerprint)?.deref();
		// P38 reload omission fix: look up cached `source:<fp>` from local disk before falling back to WS.
		if (!resolvedBlocks && wire.blocks === null && this.disk.hasSource(fingerprint)) {
			this.disk.demand();
			resolvedBlocks = await lookupStorage(
				(lookupSignal) => this.disk.readSource(fingerprint, lookupSignal),
				signal ?? this.lifetime.signal
			);
			signal?.throwIfAborted();
			this.lifetime.signal.throwIfAborted();
		}
		const certified = provenance === 'query' || provenance === 'stream';
		const content = await materializeContent<TemplateContent>(wire, resolvedBlocks, {
			certified
		});
		signal?.throwIfAborted();
		this.lifetime.signal.throwIfAborted();
		if (
			!content ||
			content.blockCount !== wire.identity.blockCount ||
			content.itemCount !== wire.identity.itemCount ||
			!validTemplate(content, companyId)
		)
			return;
		return this.admitFrozenContent(content, wire, companyId, provenance);
	}

	/** Immutable verification is separate from current company ownership and provenance. */
	private admitFrozenContent(
		content: TemplateContent,
		wire: ImmutableContentWire<TemplateContent>,
		companyId: Id<'companies'>,
		provenance: 'stream' | 'disk' | 'query'
	) {
		const certified = {
			fingerprint: wire.identity.templateSourceFingerprint,
			jsonBytes: wire.identity.blocksJsonBytes
		};
		const accepted = this.immutableContent(companyId).rememberVersion(
			wire.identity.templateVersionId,
			content,
			certified
		).content;
		const { blocks: ownedBlocks, ...metadata } = accepted;
		this.wireReceipts.set(
			accepted,
			Object.freeze({
				identity: immutable(wire.identity),
				definitionFingerprint: wire.definitionFingerprint,
				metadata: Object.freeze(metadata),
				blocks: null
			})
		);
		const fingerprint = wire.identity.templateSourceFingerprint;
		if (provenance === 'query') {
			this.authorizedContents.add(accepted);
			this.streamedContents.delete(accepted);
		} else if (provenance === 'stream' && !this.authorizedContents.has(accepted)) {
			this.streamedContents.add(accepted);
		}
		this.sourceReceipts.delete(fingerprint);
		this.sourceReceipts.set(fingerprint, new WeakRef(ownedBlocks));
		if (this.sourceReceipts.size > 24)
			this.sourceReceipts.delete(this.sourceReceipts.keys().next().value!);
		return accepted;
	}

	async loadFrozenVersion(
		versionId: Id<'templateVersions'>,
		companyId: Id<'companies'>,
		signal?: AbortSignal
	): Promise<TemplateContent> {
		signal?.throwIfAborted();
		this.lifetime.signal.throwIfAborted();
		const owner = this.immutableContent(companyId);
		const startupRead = () =>
			this.client
				? savedStartupAcquisition(this.client, versionId, {
						namespace: this.scope.namespace,
						userId: this.scope.userId,
						companyId
					})
				: undefined;
		this.disk.demand();
		const cached = owner.version(versionId);
		if (cached && !this.streamedContents.has(cached.content)) return cached.content;
		let flight = this.versionFlights.get(versionId);
		if (!flight) {
			const attempt = new ReadAttempt(15_000, this.lifetime.signal);
			const readSignal = attempt.signal;
			const work = Promise.resolve().then(async () => {
				const early = startupRead();
				let handed = early?.hasBody ? early.body(readSignal) : undefined;
				const memory = owner.version(versionId)?.content;
				const observeMemory = Boolean(
					memory && this.streamedContents.has(memory) && !early?.hasBody
				);
				const triedDisk =
					!handed &&
					!observeMemory &&
					(early ? early.possibleDisk : this.disk.hasVersion(versionId));
				const persisted = await lookupStorage(
					triedDisk
						? async (signal) => {
								const receipt = await this.disk.getVersion(versionId, companyId, signal);
								signal.throwIfAborted();
								readSignal.throwIfAborted();
								this.lifetime.signal.throwIfAborted();
								if (this.versionFlights.get(versionId) !== created) return;
								const accepted =
									receipt && this.disk.acceptedVersion(receipt, versionId, companyId);
								return accepted
									? this.admitFrozenContent(accepted.content, accepted.wire, companyId, 'disk')
									: undefined;
							}
						: undefined,
					readSignal
				);
				readSignal.throwIfAborted();
				if (!this.membershipId || !this.client) throw new Error('Company access is required.');
				let storedSnapshot = handed ? undefined : (owner.version(versionId)?.content ?? persisted);
				if (storedSnapshot && this.streamedContents.has(storedSnapshot)) {
					const witness = startupRead();
					const wire = this.wireReceipts.get(storedSnapshot);
					if (wire) {
						if (witness && !witness.hasBody) {
							await witness.observe(wire.identity, readSignal);
						} else {
							const actual = await queryOnce(
								this.client,
								api.templates.templates.frozenObservation,
								{ templateVersionId: versionId },
								readSignal
							);
							readSignal.throwIfAborted();
							if (!sameFrozenContentIdentity(wire.identity, actual))
								throw new Error('The startup template version changed.');
						}
						readSignal.throwIfAborted();
						this.authorizedContents.add(storedSnapshot);
						this.streamedContents.delete(storedSnapshot);
					} else storedSnapshot = undefined;
				}
				if (!storedSnapshot) {
					let first = true;
					const fetchContent = (hinted: boolean) => {
						if (first) {
							first = false;
							const producer = startupRead();
							if (!handed && producer) handed = producer.body(readSignal);
							if (handed) return handed;
						}
						return queryOnce(
							this.client!,
							api.templates.templates.frozenContent,
							{
								templateVersionId: versionId,
								...(hinted ? { hints: this.disk.requestHints() } : {})
							},
							readSignal
						);
					};
					let wire = await fetchContent(!triedDisk);
					if (wire.identity.templateVersionId !== versionId)
						throw new Error('The template version changed.');
					let blocks: SourceBlock[] | undefined;
					if (wire.blocks === null) {
						const fingerprint = wire.identity.templateSourceFingerprint;
						blocks =
							this.sourceReceipts.get(fingerprint)?.deref() ??
							(await lookupStorage(
								this.disk.hasSource(fingerprint)
									? (signal) => this.disk.readSource(fingerprint, signal)
									: undefined,
								readSignal
							));
						if (!blocks) wire = await fetchContent(false);
					}
					if (wire.identity.templateVersionId !== versionId)
						throw new Error('The template version changed.');
					storedSnapshot = await this.acceptFrozenContent(
						wire,
						companyId,
						readSignal,
						blocks,
						'query'
					);
					if (!storedSnapshot) throw new Error('Invalid immutable template content');
				}
				readSignal.throwIfAborted();
				if (!persisted && !validTemplate(storedSnapshot, companyId))
					throw new Error('Invalid template');
				const definition = owner.rememberVersion(versionId, storedSnapshot);
				const snapshot = definition.content;
				if (this.versionFlights.get(versionId) !== created)
					throw new Error('The request was replaced.');
				const wire = this.wireReceipts.get(snapshot);
				if (!persisted && wire)
					this.disk.put(versionId, snapshot, wire, () => !this.lifetime.signal.aborted);
				this.authorizedContents.add(snapshot);
				return snapshot;
			});
			const created: VersionFlight = {
				attempt,
				consumers: 0,
				result: waitForRead(work, readSignal).finally(() => {
					attempt.complete();
					if (this.versionFlights.get(versionId) === created) this.versionFlights.delete(versionId);
				})
			};
			this.versionFlights.set(versionId, created);
			flight = created;
		}
		flight.consumers++;
		try {
			return await waitForRead(flight.result, signal, this.lifetime.signal);
		} finally {
			if (--flight.consumers === 0 && this.versionFlights.get(versionId) === flight) {
				this.versionFlights.delete(versionId);
				flight.attempt.abort();
			}
		}
	}

	private remember(id: string, data: ReadyContract) {
		const versionId = data.contract.templateVersionId;
		const lease = this.retainFrozenVersion(versionId, data.contract.companyId, data.snapshot);
		const snapshot = lease.definition.content;
		if (data.snapshot !== snapshot) data = { ...data, snapshot };
		const contractJson = JSON.stringify(data.contract);
		const immutableBytes = this.versionUses.get(versionId)?.bytes ?? lease.definition.payloadBytes;
		const bytes = immutableBytes + contractJson.length * 2;
		this.forgetEntry(id);
		if (bytes > MAX_BYTES) {
			lease.release();
			return;
		}
		let version = this.versionUses.get(versionId);
		if (!version) {
			version = { bytes: immutableBytes, references: 0 };
			this.versionUses.set(versionId, version);
			this.bytes += immutableBytes;
		}
		version.references++;
		const entry = { data, bytes, immutableBytes, contractJson, releaseImmutable: lease.release };
		this.entries.set(id, entry);
		this.bytes += contractJson.length * 2;
		this.enforceLimits();
		return this.entries.get(id);
	}

	confirmMetadata(contract: ReadyContract['contract']) {
		return this.updateState(contract.id, contract);
	}

	updateState(id: string, state: ContractState) {
		const entry = this.entries.get(id);
		if (!entry || this.deleted.has(id) || this.lifetime.signal.aborted) return;
		const previous = entry.data.contract;
		if (olderContractState(state, previous)) return entry.data;
		const contract = { ...previous, ...state };
		const contractJson = JSON.stringify(contract);
		if (contractJson === entry.contractJson) return entry.data;
		const contractBytes = contractJson.length * 2;
		const bytes = entry.immutableBytes + contractBytes;
		this.bytes += bytes - entry.bytes;
		entry.bytes = bytes;
		entry.contractJson = contractJson;
		entry.data = { ...entry.data, contract };
		this.enforceLimits();
		if (this.entries.get(id) === entry) for (const listener of this.listeners) listener(entry.data);
		return entry.data;
	}

	private cancelFlight(id: string, failed = true) {
		this.clearDisplacement(id);
		const flight = this.flights.get(id);
		if (!flight) return;
		this.flights.delete(id);
		flight.attempt.abort();
		if (failed) for (const listener of this.failures) listener(id);
	}

	cancelPending() {
		this.releaseReservation();
		this.pauseBackground();
		this.queued.clear();
		this.backgroundIds.clear();
		this.urgentIds.clear();
		for (const id of this.flights.keys()) this.cancelFlight(id);
		for (const flight of this.versionFlights.values()) flight.attempt.abort();
		this.versionFlights.clear();
	}

	private fetchFull(id: string, background = false, state?: Promise<LiveState>) {
		if (this.deleted.has(id)) return Promise.resolve({ id, status: 'missing' } as const);
		if (this.lifetime.signal.aborted) return Promise.resolve({ id, status: 'error' } as const);
		this.disk.demand();
		const existing = this.flights.get(id);
		if (existing) return existing.result;
		this.queued.delete(id);
		const attempt = new ReadAttempt(15_000, this.lifetime.signal);
		const signal = attempt.signal;
		const work = Promise.resolve().then(async () => {
			signal.throwIfAborted();
			if (this.deleted.has(id)) return { id, status: 'missing' } as const;
			recordColdStart('contract-snapshot-fetch-start');
			if (!this.membershipId) throw new Error('Company access is required.');
			const hint = this.templateHint(id);
			const hinted = hint
				? this.loadFrozenVersion(hint.versionId, hint.companyId, signal).then(
						(snapshot) => ({ snapshot }),
						() => undefined
					)
				: undefined;
			const live = state
				? await waitForRead(state, signal)
				: this.client
					? await queryOnce(this.client, api.contracts.contracts.state, { contractId: id }, signal)
					: undefined;
			if (live === undefined) throw new Error('Contract client is unavailable.');
			const contract = live
				? persistedContractMetadata(live as Parameters<typeof persistedContractMetadata>[0])
				: null;
			const result = contract
				? {
						id,
						status: 'ready' as const,
						contract,
						snapshot:
							(hint?.versionId === contract.templateVersionId
								? (await hinted)?.snapshot
								: undefined) ??
							(await this.loadFrozenVersion(contract.templateVersionId, contract.companyId, signal))
					}
				: { id, status: 'missing' as const };
			signal.throwIfAborted();
			if (this.flights.get(id) !== flight) throw new Error('The request was replaced.');
			if (result.status === 'missing') {
				this.flights.delete(id);
				this.remove(id);
			}
			if (result.status === 'ready') {
				this.backoff.delete(id);
				if (this.deleted.has(id)) return { id, status: 'missing' } as const;
				const entry = this.remember(id, result);
				if (entry) this.persistVersion(entry.data);
				recordColdStart('contract-snapshot-cached');
				for (const listener of this.listeners) listener(this.entries.get(id)?.data ?? result);
			}
			return result.status === 'ready' ? (this.peek(id) ?? result) : result;
		});
		const flight: Flight = {
			attempt,
			background,
			demand: 0,
			result: waitForRead(work, signal)
				.catch(() => {
					if (background && (!attempt.abortOutcome || attempt.abortOutcome.kind === 'timeout')) {
						const failures = (this.backoff.get(id)?.failures ?? 0) + 1;
						this.backoff.set(id, {
							failures,
							until: Date.now() + Math.min(60_000, 2000 * 2 ** Math.min(failures - 1, 5))
						});
					}
					if (this.flights.get(id) === flight) for (const listener of this.failures) listener(id);
					return { id, status: 'error' } as const;
				})
				.finally(() => {
					attempt.abort();
					if (this.flights.get(id) === flight) {
						this.clearDisplacement(id);
						this.flights.delete(id);
					}
					this.pump();
				})
		};
		this.flights.set(id, flight);
		return flight.result;
	}

	private pump() {
		if (
			this.lifetime.signal.aborted ||
			!this.backgroundAllowed ||
			(this.backgroundAdmission && !this.backgroundAdmission()) ||
			document.hidden ||
			!this.client ||
			!this.membershipId
		)
			return;
		let active = [...this.flights.values()].filter(
			(flight) => flight.background && !flight.demand
		).length;
		if (active >= BACKGROUND_CONCURRENCY && [...this.queued].some((id) => this.urgentIds.has(id))) {
			const stale = [...this.displaced].find(
				([id, { flight }]) =>
					this.flights.get(id) === flight && !flight.demand && this.reservation?.flight !== flight
			);
			if (stale) {
				this.cancelFlight(stale[0], false);
				active--;
			}
		}
		const selected: string[] = [];
		for (const id of this.queued) {
			if (selected.length >= BACKGROUND_CONCURRENCY - active) break;
			this.queued.delete(id);
			if (this.deleted.has(id) || !this.canWarm(id) || this.entries.has(id) || this.flights.has(id))
				continue;
			selected.push(id);
		}
		if (!selected.length) return;
		this.code ??= preloadCode(`/contracts/${selected[0]}`).catch(() => {
			this.code = undefined;
		});
		const batch = new ReadAttempt(15_000, this.lifetime.signal);
		const states = queryOnce(
			this.client,
			api.contracts.contracts.batchState,
			{ contractIds: selected },
			batch.signal
		).finally(() => batch.complete());
		for (const id of selected)
			void this.fetchFull(
				id,
				true,
				states.then((rows) => rows.find((row) => row.contractId === id)?.contract ?? null)
			);
		const signals = selected.map((id) => this.flights.get(id)!.attempt.signal);
		const canceled = () => {
			if (signals.every((signal) => signal.aborted)) batch.abort();
		};
		for (const signal of signals) signal.addEventListener('abort', canceled, { once: true });
		void states
			.then(
				() => {},
				() => {}
			)
			.finally(() => {
				for (const signal of signals) signal.removeEventListener('abort', canceled);
			});
	}

	load(
		id: string,
		client?: SnapshotClient,
		options: { restart?: boolean; signal?: AbortSignal } = {}
	): Promise<ContractSnapshotResult> {
		if (options.signal?.aborted) return Promise.resolve({ id, status: 'error' });
		if (client) this.connect(client);
		if (options.restart) this.cancelFlight(id, false);
		this.queued.delete(id);
		if (this.deleted.has(id)) {
			this.releaseReservation();
			this.pauseBackground();
			return Promise.resolve({ id, status: 'missing' });
		}
		if (this.lifetime.signal.aborted) return Promise.resolve({ id, status: 'error' });
		this.disk.demand();
		const cached = this.touch(id);
		if (cached) {
			if (this.reservation?.id === id) this.releaseReservation();
			this.pauseBackground();
			recordColdStart('contract-cache-hit');
			return Promise.resolve(cached);
		}
		recordColdStart('contract-cache-miss');
		const result = this.fetchFull(id);
		const flight = this.flights.get(id);
		if (flight) {
			flight.demand++;
			this.clearDisplacement(id);
		}
		if (this.reservation?.id === id) this.releaseReservation();
		this.pauseBackground();
		return waitForRead(result, options.signal)
			.catch(() => ({ id, status: 'error' as const }))
			.finally(() => {
				if (!flight) return;
				flight.demand--;
				if (this.flights.get(id) === flight && this.abandoned(id, flight))
					this.cancelFlight(id, false);
			});
	}

	destroy() {
		this.releaseStartupOpportunity?.();
		this.releaseStartupOpportunity = undefined;
		this.releaseReservation();
		document.removeEventListener('visibilitychange', this.visibility);
		this.listeners.clear();
		this.evictions.clear();
		this.failures.clear();
		this.lifetime.abort();
		this.disk.close();
		this.flights.clear();
		this.versionFlights.clear();
		for (const entry of this.entries.values()) entry.releaseImmutable();
		this.entries.clear();
		this.versionUses.clear();
		this.contentOwner.close();
		this.sourceReceipts.clear();
		this.hints.clear();
		this.backoff.clear();
		this.queued.clear();
		this.backgroundIds.clear();
		this.urgentIds.clear();
		for (const id of this.displaced.keys()) this.clearDisplacement(id);
		this.bytes = 0;
	}
}

export type ContractStoreOptions = {
	userId: string;
	membershipId: Id<'memberships'>;
	companyId: Id<'companies'>;
	startupContractId?: string;
	startupContractRead?: (id: string) => SavedStartupRead | undefined;
	client: Pick<ConvexClient, 'onUpdate' | 'mutation' | 'query'>;
	cache: ContractCacheAccess;
	registerEditor: (editor: SessionEditor) => () => void;
};

/** Membership-owned contract store managing sessions, metadata reads, and instance-owned drafts. */
export class ContractStore implements ContractSessionOwner {
	readonly drafts: DraftStore;
	private metadataReads = new Map<string, { read: ContractMetadataRead; refs: number }>();
	private startupObserved = false;
	private startupRetired = false;
	private byId = new SvelteMap<string, ContractSession>();
	entries = $derived([...this.byId.values()]);
	accessAvailable = $state(false);
	frozen = $state(false);
	private queue = new Set<ContractSession>();
	private recovering = new Set<ContractSession>();
	private unregister: (() => void) | undefined;
	private alive = true;
	private generation: number | undefined;
	private started = false;
	private available = false;
	private accountReady = false;

	constructor(readonly options: ContractStoreOptions) {
		this.drafts = new DraftStore(options.userId, options.membershipId);
	}

	observeStartupState(id: string, live: LiveMetadata | null) {
		if (id !== this.options.startupContractId) return;
		this.startupObserved = true;
		if (live === null) this.retireStartup(id);
	}

	retireStartup(id: string) {
		if (id === this.options.startupContractId) this.startupRetired = true;
	}

	withdrawStartupContent(id: string) {
		untrack(() => {
			this.retireStartup(id);
			this.byId.get(id)?.withdrawStartupContent();
		});
	}

	startupContentCurrent(identity: SavedReadIdentity, state: ContractMetadata | null | undefined) {
		const read = this.metadataReads.get(identity.contractId)?.read;
		const registered = this.options.startupContractRead?.(identity.contractId);
		return Boolean(
			!this.startupRetired &&
			!registered?.withdrawn &&
			(!registered || registered.state?.templateVersionId === identity.templateVersionId) &&
			this.accessAvailable &&
			identity.contractId === this.options.startupContractId &&
			identity.membershipId === this.options.membershipId &&
			identity.companyId === this.options.companyId &&
			read?.current &&
			!read.error &&
			!read.rejected &&
			state &&
			state.id === identity.contractId &&
			state.companyId === identity.companyId &&
			state.templateVersionId === identity.templateVersionId
		);
	}

	seedAuthoritative(live: LiveMetadata) {
		untrack(() => {
			if (
				!this.accessAvailable ||
				live.companyId !== this.options.companyId ||
				live.id !== this.options.startupContractId ||
				this.startupObserved ||
				this.options.startupContractRead?.(live.id) ||
				this.startupRetired ||
				this.byId.get(live.id)?.isDeleted
			)
				return;
			let entry = this.metadataReads.get(live.id);
			if (!entry) {
				entry = { read: new ContractMetadataRead(live.id, this), refs: 0 };
				this.metadataReads.set(live.id, entry);
			}
			if (
				entry.read.error ||
				entry.read.rejected ||
				(entry.read.data && olderContractState(live, entry.read.data))
			)
				return;
			entry.read.seed(live);
		});
	}

	retainMetadata(id: string) {
		return untrack(() => {
			let entry = this.metadataReads.get(id);
			if (!entry) {
				entry = { read: new ContractMetadataRead(id, this), refs: 0 };
				this.metadataReads.set(id, entry);
			}
			this.metadataReads.delete(id);
			this.metadataReads.set(id, entry);
			entry.refs++;
			entry.read.start();
			let released = false;
			return {
				read: entry.read,
				release: () => {
					untrack(() => {
						if (released) return;
						released = true;
						entry.refs--;
						this.trimMetadata();
					});
				}
			};
		});
	}

	private trimMetadata() {
		const unpinned = [...this.metadataReads].filter(([, entry]) => entry.refs === 0);
		for (const [id, entry] of unpinned.slice(0, Math.max(0, unpinned.length - 4))) {
			entry.read.destroy();
			this.metadataReads.delete(id);
		}
	}

	rejectMetadata(id: string) {
		untrack(() => {
			this.retireStartup(id);
			const entry = this.metadataReads.get(id);
			if (entry) entry.read.reject();
			else this.options.cache.invalidate(id);
		});
	}

	start() {
		if (this.started || !this.alive) return;
		this.started = true;
		for (const recovery of this.drafts.discover())
			this.queue.add(this.reserve(recovery.id, recovery));
		const owner = this;
		this.unregister = this.options.registerEditor({
			get pending() {
				return owner.pending;
			},
			prepareToLeave: () => this.savePending(),
			retry: () => this.retry(),
			suspend: () => {
				this.accountReady = false;
				this.updateReadiness();
			},
			resume: () => {
				this.accountReady = true;
				this.updateReadiness();
			},
			freeze: (frozen) => {
				this.frozen = frozen;
				for (const entry of this.entries) entry.persistence?.freeze(frozen);
			},
			discard: () => {
				for (const entry of [...this.entries]) entry.discard();
			},
			restartTransport: () => {
				this.interrupt();
				this.resume();
			}
		});
		this.pump();
	}

	configure(available: boolean, frozen: boolean, generation: number) {
		untrack(() => {
			const replaced = this.generation !== undefined && this.generation !== generation;
			this.generation = generation;
			this.frozen = frozen;
			this.available = available;
			if (replaced) this.interrupt();
			this.updateReadiness();
			if (replaced && this.accessAvailable) this.resume();
			for (const entry of this.entries) entry.persistence?.freeze(frozen);
		});
	}

	private reserve(id: string, recovery?: DraftRecovery) {
		let entry = this.byId.get(id);
		if (!entry) {
			entry = new ContractSession(id, this, recovery);
			this.byId.set(id, entry);
		}
		return entry;
	}

	createPersistence(
		session: ContractSession,
		state: ContractMetadata,
		recovery: DraftRecovery['draft'] | null
	): ContractPersistence {
		const journal = session.journal;
		const retained = recovery ?? journal.read();
		return new ContractPersistence(
			session.id as Id<'contracts'>,
			state,
			(request) =>
				this.options.client.mutation(api.contracts.contracts.save, {
					membershipId: this.options.membershipId,
					contractId: request.id as Id<'contracts'>,
					operationId: request.operationId,
					expectedStateRevision: request.expectedStateRevision,
					selections: request.selections as Record<Id<'playbookItems'>, string>
				}),
			(draft) => journal.write(draft),
			retained
		);
	}

	acquire(id: string) {
		return untrack(() => {
			const editor = this.reserve(id);
			const handoff = editor.attachments > 0;
			const release = editor.attach();
			this.queue.delete(editor);
			if (this.accessAvailable && !(handoff && (editor.error || editor.viewError)))
				void editor.initialize();
			return { editor, release };
		});
	}

	/** Inspect local intent without starting template or viewer acquisition. */
	reserveForLink(id: string) {
		const { editor, release } = untrack(() => {
			const editor = this.reserve(id);
			return { editor, release: editor.holdForLink() };
		});
		const owner = this;
		return {
			editor,
			release,
			get needsSave() {
				return Boolean(
					!owner.alive ||
					!owner.accessAvailable ||
					editor.isDeleted ||
					editor.deleting ||
					editor.pending ||
					editor.inFlight ||
					editor.heldForFlush ||
					editor.error ||
					editor.persistence?.error
				);
			},
			get currentState() {
				if (this.needsSave || !editor.currentReady || !editor.persistence) return;
				const { concessions, stateRevision } = editor.persistence.confirmed;
				return {
					concessions,
					stateRevision,
					workBlock: editor.persistence.workBlock,
					buyerLink: editor.buyerLink ?? null
				};
			}
		};
	}

	get pending() {
		return this.entries.some((entry) => !entry.isDeleted && (entry.pending || entry.inFlight));
	}

	notices = $derived.by((): readonly SaveNotice[] => {
		return this.entries.flatMap((entry) => {
			const notice = entry.notice;
			return notice ? [notice] : [];
		});
	});

	releaseClean(editor: ContractSession) {
		if (
			this.byId.get(editor.id) !== editor ||
			editor.attachments ||
			editor.pending ||
			editor.inFlight ||
			editor.heldForFlush ||
			editor.heldForLink ||
			editor.deleting
		)
			return;
		this.byId.delete(editor.id);
		this.queue.delete(editor);
		editor.destroy();
	}

	private pump() {
		if (!this.started || !this.accessAvailable || !this.alive) return;
		for (const entry of this.queue) {
			if (this.recovering.size >= 2) break;
			this.queue.delete(entry);
			this.recovering.add(entry);
			void entry.initialize().finally(() => {
				this.recovering.delete(entry);
				this.pump();
			});
		}
	}

	private resume() {
		if (!this.accessAvailable || !this.alive) return;
		for (const { read } of this.metadataReads.values()) read.start();
		for (const entry of this.entries) {
			if (entry.attachments) void entry.initialize();
			else if (
				entry.pending &&
				!entry.error &&
				!entry.persistence?.error &&
				!entry.persistence?.conflict
			)
				this.queue.add(entry);
			entry.resume();
		}
		this.pump();
	}

	private updateReadiness() {
		if (!this.alive || !this.available || !this.accountReady) {
			if (!this.accessAvailable) return;
			this.accessAvailable = false;
			this.interrupt();
		} else {
			if (this.accessAvailable) return;
			this.accessAvailable = true;
			this.resume();
		}
	}

	private interrupt() {
		for (const { read } of this.metadataReads.values()) read.stop();
		for (const entry of this.entries) entry.interrupt();
	}

	retry(id?: string) {
		untrack(() => {
			for (const entry of this.entries) {
				if (id && entry.id !== id) continue;
				if (entry.attachments) entry.retry();
				else if (entry.pending || entry.error) {
					entry.error = null;
					this.queue.add(entry);
				}
			}
			this.pump();
		});
	}

	async savePending() {
		if (!this.accessAvailable || !this.alive) return !this.pending;
		this.pump();
		while (this.pending) {
			if (!this.accessAvailable || !this.alive) return false;
			const saving = this.entries.filter(
				(entry) => !entry.isDeleted && (entry.pending || entry.inFlight)
			);
			const active = saving.filter((entry) => !this.queue.has(entry));
			if (!active.length) return false;
			const results = await Promise.all(active.map((entry) => entry.savePending()));
			if (!this.alive || results.some((saved, index) => !saved && !active[index].isDeleted))
				return false;
			this.pump();
		}
		return this.alive;
	}

	deleted(id: string) {
		this.retireStartup(id);
		this.options.cache.remove(id);
		const observed = this.metadataReads.get(id);
		queueMicrotask(() => {
			if (observed && this.metadataReads.get(id) === observed) {
				observed.read.destroy();
				this.metadataReads.delete(id);
			}
		});
	}

	isRemoving(id: string) {
		return this.byId.get(id)?.deleting === true;
	}

	async remove(id: Id<'contracts'>) {
		const entry = this.reserve(id);
		entry.deleting = true;
		entry.interrupt();
		const generation = this.generation;
		try {
			await this.options.client.mutation(
				api.contracts.contracts.remove,
				{
					membershipId: this.options.membershipId,
					contractId: id
				},
				{ optimisticUpdate: optimisticRemove }
			);
			if (!this.alive || generation !== this.generation)
				throw new Error('Your connection changed. Check the contract before trying again.');
			entry.deleted();
		} catch (error) {
			if (this.alive && this.byId.get(id) === entry) {
				entry.deleting = false;
				entry.retry();
			}
			throw error;
		} finally {
			if (this.alive) {
				entry.deleting = false;
				this.releaseClean(entry);
			}
		}
	}

	async rename(id: Id<'contracts'>, name: string) {
		const generation = this.generation;
		if (!this.alive || !this.accessAvailable)
			throw new Error('Your connection changed. Try again.');
		const observed = this.metadataReads.get(id)?.read;
		const current = observed?.current ? observed.data : null;
		if (!observed || !current) throw new Error('This contract is unavailable for editing.');
		const { release } = this.retainMetadata(id);
		try {
			if (current.title === name.trim()) return;
			await this.options.client.mutation(
				api.contracts.contracts.rename,
				{
					membershipId: this.options.membershipId,
					contractId: id,
					title: name
				},
				{ optimisticUpdate: optimisticRename }
			);
			if (!this.alive || !this.accessAvailable || generation !== this.generation)
				throw new Error('Your connection changed. Check the name before trying again.');
			observed.confirmCurrent();
		} finally {
			release();
		}
	}

	destroy() {
		untrack(() => {
			this.alive = false;
			this.accessAvailable = false;
			this.unregister?.();
			for (const entry of this.entries) entry.destroy();
			for (const { read } of this.metadataReads.values()) read.destroy();
			this.metadataReads.clear();
			this.byId.clear();
			this.queue.clear();
			this.recovering.clear();
			this.drafts.destroy();
		});
	}
}

const key = Symbol('contract-store');
export const setContractStore = (store: ContractStore) => setContext(key, store);
export const getContractStore = () => getContext<ContractStore>(key);

/** Account-owned snapshot cache resources (moved onto TenantWorkspace in I31). */
function scopedResources(scope: CacheScope) {
	return {
		scope,
		cache: undefined as ContractSnapshotCache | undefined
	};
}
let resources = scopedResources(createCacheScope(null));

export function replaceContractCacheScope(scope: CacheScope) {
	if (resources.scope.namespace === scope.namespace && resources.scope.userId === scope.userId)
		return;
	releaseContractSnapshotCache();
	clearConfirmedCache(resources.scope);
	retirePersistentCaches(
		scope.userId && scope.membershipId
			? { userId: scope.userId, membershipId: scope.membershipId }
			: undefined
	);
	resources = scopedResources(scope);
}

export function getContractSnapshotCache(client?: SnapshotClient) {
	if (!browser) throw new Error('Contract snapshot cache is browser-only.');
	const cache = (resources.cache ??= new ContractSnapshotCache(resources.scope));
	if (client) cache.connect(client);
	return cache;
}

export function cancelPendingContractSnapshots() {
	resources.cache?.cancelPending();
}

export function releaseContractSnapshotCache() {
	resources.cache?.destroy();
	resources.cache = undefined;
}

export const contractCacheResources = {
	cancelReads: cancelPendingContractSnapshots,
	clear: () => {
		releaseContractSnapshotCache();
		resources = scopedResources(createCacheScope(null));
	},
	captureMembershipRetirement: ({
		userId,
		membershipId
	}: {
		userId: string;
		membershipId: string;
	}) => {
		const retiring = resources;
		const cache = retiring.cache;
		return () => {
			if (
				resources !== retiring ||
				resources.cache !== cache ||
				retiring.scope.userId !== userId ||
				retiring.scope.membershipId !== membershipId
			)
				return;
			releaseContractSnapshotCache();
			resources = scopedResources(createCacheScope(null));
		};
	},
	forgetAccount: (userId: string) => {
		if (resources.scope.userId === userId) {
			releaseContractSnapshotCache();
			resources = scopedResources(createCacheScope(null));
		}
	}
};
