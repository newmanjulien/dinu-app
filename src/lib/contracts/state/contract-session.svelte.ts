import { isRepItem, sameSelection, type RepInstructionRecord } from '$lib/playbook/model';
import type { TemplateContent } from '../../templates/model';
import { sameFrozenContentIdentity } from '$lib/document/source/content-wire';
import { ReadAttempt, waitForRead } from '$lib/data/attempt';
import { holdRetryFeedback } from '$lib/data/state/eviction';
import { LiveQuery } from '$lib/data/state/live-query.svelte';
import { releaseStartupRouteReads } from '$lib/data/startup/route-reads';
import {
	sameSavedReadIdentity,
	type SavedStartupAssist,
	type SavedStartupContent,
	type SavedReadIdentity,
	type SavedStartupRead
} from '$lib/data/startup/saved';
import type { ConvexClient } from 'convex/browser';
import { untrack } from 'svelte';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import type { DocumentSourceInput } from '$lib/document/runtime/source.svelte';
import { concessionSelectionMap } from '../changes';
import type { DraftJournal, DraftRecovery, DraftStore } from './draft-store.svelte';
import type { ContractPersistence } from './persistence.svelte';
import { apiErrorMessage } from '$lib/data/convex-error';
import {
	olderContractState,
	persistedContractMetadata,
	type ContractBuyerLink,
	type LiveContractMetadata,
	type LiveContractState,
	type ReadyContract
} from '../saved';
import type { ContractSnapshotCache } from './contract-store.svelte';

export type LiveMetadata = LiveContractMetadata;
export type ContractMetadata = LiveContractState;
export type RequestDelivery = LiveMetadata['requestDelivery'];

const cachedWorkBlock = (value: ReadyContract['contract']): ContractMetadata['workBlock'] =>
	'workBlock' in value &&
	(value.workBlock === 'association-required' || value.workBlock === 'deal-unavailable')
		? value.workBlock
		: null;

export type ContractCacheAccess = Pick<
	ContractSnapshotCache,
	| 'templateHint'
	| 'loadFrozenVersion'
	| 'acceptFrozenContent'
	| 'retainFrozenVersion'
	| 'seedConfirmed'
	| 'updateState'
	| 'confirmMetadata'
	| 'remove'
	| 'peek'
	| 'restore'
	| 'invalidate'
>;

export type SaveStatus = 'Checking' | 'Saving' | 'Paused' | 'Save failed' | 'Conflict' | 'Saved';
export type SaveNotice = {
	id: string;
	name: string;
	status: SaveStatus;
	message?: string;
};

export interface ContractSessionOwner {
	readonly accessAvailable: boolean;
	readonly frozen: boolean;
	readonly drafts: DraftStore;
	readonly options: {
		readonly userId: string;
		readonly membershipId: Id<'memberships'>;
		readonly companyId: Id<'companies'>;
		readonly startupContractId?: string;
		readonly startupContractRead?: (id: string) => SavedStartupRead | undefined;
		readonly client: Pick<ConvexClient, 'onUpdate' | 'mutation' | 'query'>;
		readonly cache: ContractCacheAccess;
	};
	isRemoving(id: string): boolean;
	observeStartupState(id: string, live: LiveMetadata | null): void;
	retireStartup(id: string): void;
	startupContentCurrent(
		identity: SavedReadIdentity,
		state: ContractMetadata | null | undefined
	): boolean;
	retainMetadata(id: string): { read: ContractMetadataRead; release: () => void };
	createPersistence(
		session: ContractSession,
		state: ContractMetadata,
		recovery: DraftRecovery['draft'] | null
	): ContractPersistence;
	deleted(id: string): void;
	releaseClean(session: ContractSession): void;
}

/** One compact live observation shared by Settings and the saved opening. No journal/content. */
export class ContractMetadataRead {
	data = $state.raw<ContractMetadata | null>();
	buyerName = $state<string | null>(null);
	requestDelivery = $state.raw<RequestDelivery>(null);
	buyerLink = $state.raw<ContractBuyerLink | null>();
	hasUnreadComment = $state(false);
	latestQuote = $state.raw<LiveMetadata['latestQuote']>(null);
	current = $state(false);
	error = $state<string | null>(null);
	rejected = $state(false);
	private live?: LiveQuery<typeof api.contracts.contracts.state>;
	private listeners = new Set<() => void>();

	constructor(
		readonly id: string,
		private owner: ContractSessionOwner
	) {
		const cached = owner.options.cache.peek(id)?.contract;
		this.data = cached
			? { ...cached, workBlock: cachedWorkBlock(cached), hubspot: cached.hubspot }
			: undefined;
	}

	listen(listener: () => void) {
		this.listeners.add(listener);
		listener();
		return () => {
			this.listeners.delete(listener);
		};
	}

	private publish() {
		for (const listener of [...this.listeners]) listener();
	}

	seed(live: LiveMetadata | null) {
		// Optimistic deletion hides rows immediately, but cannot discard an unsaved journal.
		if (live === null && this.owner.isRemoving(this.id)) return;
		const data = live ? persistedContractMetadata(live) : null;
		if (data && (data.companyId !== this.owner.options.companyId || data.id !== this.id)) {
			this.reject();
			return;
		}
		if (data && this.current && this.data && olderContractState(data, this.data)) return;
		this.data = data;
		this.buyerName = live?.buyerName ?? null;
		this.requestDelivery = live?.requestDelivery ?? null;
		this.buyerLink = live?.buyerLink ?? null;
		this.hasUnreadComment = live?.hasUnreadComment ?? false;
		this.latestQuote = live?.latestQuote ?? null;
		this.current = true;
		this.error = null;
		if (data) this.owner.options.cache.confirmMetadata(data);
		else this.owner.deleted(this.id);
		this.publish();
	}

	start() {
		if (this.live || !this.owner.accessAvailable) return;
		this.error = null;
		this.rejected = false;
		const query: LiveQuery<typeof api.contracts.contracts.state> = new LiveQuery(
			this.owner.options.client,
			api.contracts.contracts.state,
			{
				evictOnStart: true,
				isCurrent: (): boolean => this.live === query,
				onValue: (live) => {
					this.owner.observeStartupState(this.id, live);
					this.seed(live);
				},
				onFailure: (_cause, rejected) => {
					if (rejected) {
						this.reject();
					} else {
						this.stop();
						this.error = 'We couldn’t check this contract. Try again.';
						this.publish();
					}
				}
			}
		);
		this.live = query;
		query.start({ contractId: this.id as Id<'contracts'> });
	}

	confirmCurrent() {
		if (!this.live) return;
		try {
			const live = this.live.getCurrentValue();
			if (live === undefined) return;
			this.owner.observeStartupState(this.id, live);
			if (live === null && this.current && this.data === null) return;
			if (live && this.current && this.data && live.metadataRevision <= this.data.metadataRevision)
				return;
			this.seed(live);
		} catch {
			// An optional read failure must not turn a committed rename into an error.
		}
	}

	reject() {
		if (this.rejected) return;
		this.stop();
		this.data = undefined;
		this.buyerName = null;
		this.requestDelivery = null;
		this.buyerLink = undefined;
		this.hasUnreadComment = false;
		this.latestQuote = null;
		this.rejected = true;
		this.error = 'We couldn’t check this contract. Try again.';
		this.owner.options.cache.invalidate(this.id);
		this.publish();
	}

	stop() {
		this.owner.retireStartup(this.id);
		const query = this.live;
		this.live = undefined;
		query?.dispose();
		this.current = false;
	}

	retry = () => {
		releaseStartupRouteReads();
		this.stop();
		this.start();
		this.publish();
	};

	destroy() {
		this.stop();
		this.listeners.clear();
	}
}

/** One contract editor session and draft backup surviving route changes within a member session. */
export class ContractSession {
	readonly journal: DraftJournal;
	metadata = $state.raw<ContractMetadata | null>();
	buyerName = $state<string | null>(null);
	requestDelivery = $state.raw<RequestDelivery>(null);
	buyerLink = $state.raw<ContractBuyerLink | null>();
	hasUnreadComment = $state(false);
	latestQuote = $state.raw<LiveMetadata['latestQuote']>(null);
	snapshot = $state.raw<TemplateContent>();
	persistence = $state.raw<ContractPersistence>();
	error = $state<string | null>(null);
	viewError = $state<string | null>(null);
	initializing = $state(false);
	retrying = $state(false);
	deleting = $state(false);
	private cancelRetryHold?: () => void;
	attachments = $state(0);
	private attached = new Set<symbol>();
	private flushing = $state(0);
	private linkReservations = 0;
	private flushLifetime = new AbortController();
	private recovered = $state(false);
	private work: Promise<boolean> | undefined;
	private attempt: ReadAttempt | undefined;
	private viewAttempt: ReadAttempt | undefined;
	private unsubscribe: (() => void) | undefined;
	private releaseEffects: () => void;
	private releaseDraftOwner: () => void;
	private validated = $state(false);
	private version: string | undefined;
	private alive = true;
	private recovery: DraftRecovery['draft'] | null;
	private removed = $state(false);
	private readableContract = $state.raw<ReadyContract['contract']>();
	private releaseImmutable?: () => void;
	private restoration: Promise<ReadyContract | undefined> | undefined;
	private startup?: SavedStartupAssist;
	private settledStartup?: { startup: SavedStartupAssist; result: SavedStartupContent };
	private startupReadable = false;

	private view!: {
		renderChoices: Record<string, string>;
		items: readonly RepInstructionRecord[];
		input: DocumentSourceInput;
		definitionsReady: boolean;
	};
	private retireView!: () => void;

	constructor(
		readonly id: string,
		private owner: ContractSessionOwner,
		recovery?: DraftRecovery
	) {
		this.journal = recovery?.journal ?? owner.drafts.journal(id);
		this.recovery = recovery?.draft ?? this.journal.read();
		this.recovered = Boolean(this.recovery);
		this.releaseEffects = $effect.root(() => {
			const templateItems = $derived(this.snapshot?.items.filter(isRepItem) ?? []);
			const definitionsReady = $derived(Boolean(this.snapshot));
			const input: DocumentSourceInput = $derived({
				kind: 'records',
				contract: true,
				blocks: { data: this.snapshot?.blocks },
				items: { data: this.snapshot ? templateItems : undefined }
			});
			let choicesForDocument: Record<string, string> = {};
			const renderChoices = $derived.by(() => {
				const persistence = this.persistence;
				const readable = this.readableContract;
				const next =
					persistence && !this.isDeleted
						? persistence.choices
						: readable
							? concessionSelectionMap(readable.concessions)
							: {};
				if (!sameSelection(next, choicesForDocument)) choicesForDocument = next;
				return choicesForDocument;
			});
			this.view = {
				get renderChoices() {
					return renderChoices;
				},
				get items() {
					return templateItems;
				},
				get input() {
					return input;
				},
				get definitionsReady() {
					return definitionsReady;
				}
			};
			this.retireView = () => {
				this.startupReadable = false;
				this.startup = undefined;
				this.settledStartup = undefined;
				this.snapshot = undefined;
				this.releaseImmutable?.();
				this.releaseImmutable = undefined;
				this.readableContract = undefined;
				this.restoration = undefined;
				untrack(() => {
					void templateItems;
					void input;
				});
			};
			// Cache writes follow confirmed state alone, never view or save housekeeping.
			$effect(() => {
				const persistence = this.persistence;
				if (!persistence || persistence.deleted || this.removed) return;
				const confirmed = persistence.confirmed;
				untrack(() => this.owner.options.cache.updateState(this.id, confirmed));
			});
			$effect(() => {
				if (this.persistence?.deleted) untrack(() => this.deleted());
			});
			$effect(() => {
				void this.attachments;
				void this.initializing;
				void this.flushing;
				void this.error;
				void this.deleting;
				void this.pending;
				void this.inFlight;
				void this.persistence?.conflict;
				void this.persistence?.error;
				untrack(() => this.retain());
			});
		});
		this.releaseDraftOwner = this.journal.registerOwner({
			flush: () => this.savePending(),
			hasLocalIntent: () =>
				!this.alive ||
				!this.owner.accessAvailable ||
				this.deleting ||
				this.isDeleted ||
				this.pending ||
				this.inFlight ||
				Boolean(this.error || this.persistence?.error || this.persistence?.conflict)
		});
	}

	withdrawStartupContent() {
		this.startup = undefined;
		this.settledStartup = undefined;
		if (!this.startupReadable) return;
		this.owner.options.cache.invalidate(this.id);
		this.retireView();
		this.fail('We couldn’t check this contract’s content. Try again.');
	}

	supplyStartup(startup: SavedStartupAssist) {
		if (
			startup.bootstrap.state.id === this.id &&
			startup.current() &&
			!this.isDeleted &&
			!this.startup
		) {
			this.startup = startup;
			void startup.content.then(
				(result) => {
					if (this.startup === startup && result) this.settledStartup = { startup, result };
				},
				() => {}
			);
		}
	}

	get readable() {
		return this.snapshot && this.readableContract
			? {
					id: this.id,
					status: 'ready' as const,
					snapshot: this.snapshot,
					contract: this.readableContract
				}
			: undefined;
	}
	get currentReady() {
		return this.validated && !this.error && Boolean(this.persistence && this.metadata);
	}
	get items() {
		return this.view.items;
	}
	get renderChoices() {
		return this.view.renderChoices;
	}
	get documentInput() {
		return this.view.input;
	}
	get definitionsReady() {
		return this.view.definitionsReady;
	}

	private acceptReadable(data: ReadyContract) {
		if (data.id !== this.id || data.contract.companyId !== this.owner.options.companyId) return;
		if (this.readableContract && olderContractState(data.contract, this.readableContract)) return;
		const lease = this.owner.options.cache.retainFrozenVersion(
			data.contract.templateVersionId,
			data.contract.companyId,
			data.snapshot
		);
		const previous = this.releaseImmutable;
		this.releaseImmutable = lease.release;
		this.snapshot = lease.definition.content;
		this.readableContract = data.contract;
		previous?.();
	}

	private restoreReadable() {
		const cached = this.owner.options.cache.peek(this.id);
		if (cached) this.acceptReadable(cached);
		if (!this.restoration) {
			const attempt = new ReadAttempt(15_000);
			this.viewAttempt = attempt;
			this.restoration = this.owner.options.cache
				.restore(this.id, attempt.signal)
				.then((data) => {
					if (
						data &&
						this.alive &&
						this.viewAttempt === attempt &&
						!attempt.signal.aborted &&
						!this.removed &&
						this.attachments
					)
						this.acceptReadable(data);
					return data;
				})
				.catch(() => undefined)
				.finally(() => {
					attempt.complete();
				});
		}
		return this.restoration;
	}

	attach() {
		const token = Symbol('contract-view');
		this.attached.add(token);
		this.attachments = this.attached.size;
		const cached = this.owner.options.cache.peek(this.id);
		if (cached) this.acceptReadable(cached);
		return () => {
			if (this.attached.delete(token)) this.attachments = this.attached.size;
		};
	}

	get pending() {
		return !this.isDeleted && (this.recovered || Boolean(this.persistence?.pending));
	}
	get isDeleted() {
		return this.removed || Boolean(this.persistence?.deleted);
	}
	get heldForFlush() {
		return this.flushing > 0;
	}
	get heldForLink() {
		return this.linkReservations > 0;
	}
	holdForLink() {
		this.linkReservations++;
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.linkReservations--;
			this.retain();
		};
	}
	get inFlight() {
		return Boolean(this.persistence?.inFlight);
	}
	get name() {
		return (
			this.metadata?.title ??
			this.persistence?.confirmed.title ??
			this.readableContract?.title ??
			'Contract'
		);
	}
	get notice(): SaveNotice | undefined {
		if (this.isDeleted || (!this.pending && !this.inFlight)) return;
		const status: SaveStatus = this.persistence?.conflict
			? 'Conflict'
			: this.error || this.persistence?.error
				? 'Save failed'
				: this.persistence?.blockedReason || !this.owner.accessAvailable || this.deleting
					? 'Paused'
					: this.initializing || !this.persistence || this.persistence.recoveryPending
						? 'Checking'
						: 'Saving';
		return {
			id: this.id,
			name: this.name,
			status,
			message: this.error ?? this.persistence?.error ?? this.persistence?.blockedReason ?? undefined
		};
	}

	private current(attempt: ReadAttempt) {
		return this.alive && this.attempt === attempt && !attempt.signal.aborted;
	}

	private stopReads() {
		const attempt = this.attempt;
		this.attempt = undefined;
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		attempt?.abort();
		this.viewAttempt?.abort();
		this.viewAttempt = undefined;
		this.validated = false;
	}

	interrupt() {
		this.startup = undefined;
		this.settledStartup = undefined;
		this.cancelFlush();
		this.persistence?.pause();
		this.persistence?.restartTransport();
		this.stopReads();
		this.restoration = undefined;
		this.work = undefined;
		this.initializing = false;
		this.metadata = undefined;
	}

	initialize(): Promise<boolean> {
		if (!this.alive || !this.owner.accessAvailable || this.deleting) return Promise.resolve(false);
		if (this.isDeleted) return Promise.resolve(true);
		if (this.work) return this.work;
		if (this.validated && !this.error) {
			this.resume();
			if (!this.attachments || this.snapshot) return Promise.resolve(true);
			return this.loadView();
		}
		this.stopReads();
		this.restoration = undefined;
		this.persistence?.pause();
		this.initializing = true;
		this.error = null;
		this.viewError = null;
		const attempt = new ReadAttempt(15_000);
		this.attempt = attempt;
		const work = Promise.resolve()
			.then(() => this.load(attempt))
			.finally(() => {
				if (this.work !== work) return;
				this.work = undefined;
				this.initializing = false;
			});
		this.work = work;
		return work;
	}

	private loadView(): Promise<boolean> {
		const metadata = this.metadata!;
		this.viewError = null;
		const attempt = new ReadAttempt(15_000);
		this.viewAttempt = attempt;
		this.initializing = true;
		const work = waitForRead(
			this.owner.options.cache.loadFrozenVersion(
				metadata.templateVersionId,
				metadata.companyId,
				attempt.signal
			),
			attempt.signal
		)
			.then((snapshot) => {
				if (!this.alive || this.viewAttempt !== attempt || attempt.signal.aborted || !this.metadata)
					return false;
				const canonical = this.owner.options.cache.seedConfirmed({
					id: this.id,
					status: 'ready',
					snapshot,
					contract: this.metadata
				});
				if (canonical) this.acceptReadable(canonical);
				return true;
			})
			.catch((error) => {
				if (this.alive && this.viewAttempt === attempt)
					this.viewError = apiErrorMessage(
						error,
						'We couldn’t load this contract. Your changes are still available.'
					);
				return false;
			})
			.finally(() => {
				attempt.complete();
				if (this.viewAttempt === attempt) this.viewAttempt = undefined;
				if (this.work !== work) return;
				this.work = undefined;
				this.initializing = false;
			});
		this.work = work;
		return work;
	}

	private async load(attempt: ReadAttempt): Promise<boolean> {
		try {
			let first!: (state: ContractMetadata | null) => void;
			let failed!: (error: unknown) => void;
			const firstState = new Promise<ContractMetadata | null>((resolve, reject) => {
				first = resolve;
				failed = reject;
			});
			const hint = this.owner.options.cache.templateHint(this.id);
			const hinted = hint
				? this.owner.options.cache
						.loadFrozenVersion(hint.versionId, hint.companyId, attempt.signal)
						.then(
							(snapshot) => ({ snapshot }),
							() => undefined
						)
				: undefined;
			const lease = this.owner.retainMetadata(this.id);
			const read = lease.read;
			const unsubscribe = read.listen(() => {
				if (!this.current(attempt)) return;
				if (read.error) {
					if (read.rejected) this.retireView();
					failed(new Error(read.error));
					this.fail(read.error);
					return;
				}
				if (!read.current) return;
				this.buyerName = read.buyerName;
				this.requestDelivery = read.requestDelivery;
				this.buyerLink = read.buyerLink;
				this.hasUnreadComment = read.hasUnreadComment;
				this.latestQuote = read.latestQuote;
				const state = read.data ?? null;
				this.metadata = state;
				first(state);
				if (!state) {
					this.deleted();
					return;
				}
				if (this.validated) {
					if (!this.validMetadata(state)) {
						this.fail('This contract’s template changed. Open it again to reload.');
						return;
					}
					try {
						this.adoptState(state);
						this.resume();
					} catch (error) {
						this.fail(
							apiErrorMessage(
								error,
								'We couldn’t recover this contract. Your changes are still stored in this browser.'
							)
						);
					}
				}
			});
			const release = () => {
				unsubscribe();
				lease.release();
			};
			if (this.current(attempt)) this.unsubscribe = release;
			else release();
			if (this.attachments) this.restoreReadable();
			const initial = await waitForRead(firstState, attempt.signal);
			if (!this.current(attempt)) return false;
			if (!initial) {
				this.deleted();
				return true;
			}
			if (!this.validMetadata(initial))
				throw new Error('This contract is unavailable in your company.');
			const startup = this.startup;
			let assistedAccepted = false;
			// Settled SSR content is admitted into memory first so loadFrozenVersion verifies it via
			// compact `frozenObservation` instead of transferring prose a second time over WS.
			// Pending SSR still races live WS in parallel (never serializing behind a 5s SSR read).
			const settled =
				startup && this.settledStartup?.startup === startup ? this.settledStartup.result : null;
			if (
				startup &&
				settled &&
				startup.current() &&
				settled.identity.userId === startup.bootstrap.userId &&
				settled.identity.sessionId === startup.bootstrap.sessionId &&
				sameSavedReadIdentity(startup.bootstrap.identity, settled.identity) &&
				this.owner.startupContentCurrent(settled.identity, this.metadata) &&
				sameFrozenContentIdentity(settled.identity, settled.content.identity)
			) {
				await this.owner.options.cache.acceptFrozenContent(
					settled.content,
					settled.identity.companyId,
					attempt.signal
				);
				if (!this.current(attempt)) return false;
			}
			// Live recovery starts immediately; optional SSR never serializes the fallback read.
			const liveSnapshot = Promise.resolve(
				hint?.versionId === initial.templateVersionId ? hinted : undefined
			)
				.then(
					(hinted) =>
						hinted?.snapshot ??
						waitForRead(
							this.owner.options.cache.loadFrozenVersion(
								initial.templateVersionId,
								initial.companyId,
								attempt.signal
							),
							attempt.signal
						)
				)
				.catch((error) => {
					if (startup && this.current(attempt)) {
						this.owner.retireStartup(this.id);
						if (assistedAccepted) this.withdrawStartupContent();
					}
					throw error;
				});
			const assisted = startup?.content.then(async (result) => {
				if (
					!result ||
					!this.current(attempt) ||
					this.startup !== startup ||
					!startup.current() ||
					result.identity.userId !== startup.bootstrap.userId ||
					result.identity.sessionId !== startup.bootstrap.sessionId ||
					!sameSavedReadIdentity(startup.bootstrap.identity, result.identity) ||
					!this.owner.startupContentCurrent(result.identity, this.metadata) ||
					!sameFrozenContentIdentity(result.identity, result.content.identity)
				)
					throw new Error('The saved startup content is unavailable.');
				const snapshot = await this.owner.options.cache.acceptFrozenContent(
					result.content,
					result.identity.companyId,
					attempt.signal
				);
				if (
					!snapshot ||
					!this.current(attempt) ||
					!startup.current() ||
					!this.owner.startupContentCurrent(result.identity, this.metadata)
				)
					throw new Error('The saved startup content is unavailable.');
				return { snapshot, startup };
			});
			const acquired = await waitForRead(
				assisted
					? Promise.any([
							liveSnapshot.then((snapshot) => ({ snapshot, startup: undefined })),
							assisted
						])
					: liveSnapshot.then((snapshot) => ({ snapshot, startup: undefined })),
				attempt.signal
			);
			const snapshot =
				acquired.startup &&
				(!acquired.startup.current() ||
					this.startup !== acquired.startup ||
					!this.owner.startupContentCurrent(acquired.startup.bootstrap.identity, this.metadata))
					? await waitForRead(liveSnapshot, attempt.signal)
					: acquired.snapshot;
			if (!this.current(attempt)) return false;
			const latest = this.metadata;
			if (!latest) {
				this.deleted();
				return true;
			}
			if (!this.validMetadata(latest) || latest.templateVersionId !== initial.templateVersionId)
				throw new Error('This contract’s template changed. Try again.');
			this.version = latest.templateVersionId;
			if (!this.current(attempt)) return false;
			const canonical = this.owner.options.cache.seedConfirmed({
				id: this.id,
				status: 'ready',
				snapshot,
				contract: this.metadata ?? latest
			});
			if (!canonical) throw new Error('Invalid saved contract content.');
			assistedAccepted = Boolean(acquired.startup && snapshot === acquired.snapshot);
			this.startupReadable = assistedAccepted;
			this.acceptReadable(canonical);
			this.adoptState(this.metadata ?? latest);
			this.persistence!.freeze(this.owner.frozen);
			this.recovered = false;
			this.validated = true;
			this.startup = undefined;
			this.settledStartup = undefined;
			attempt.complete();
			this.resume();
			this.persistence!.retry();
			return true;
		} catch (error) {
			if (this.attempt === attempt && this.alive)
				this.fail(
					apiErrorMessage(
						error,
						'We couldn’t load this contract. Your changes are still available.'
					)
				);
			return false;
		} finally {
			attempt.complete();
		}
	}

	private adoptState(state: ContractMetadata) {
		if (!this.persistence) {
			this.persistence = this.owner.createPersistence(this, state, this.recovery);
			this.recovery = null;
		}
		this.persistence.freeze(this.owner.frozen);
		this.persistence.acceptLive(state);
	}

	private validMetadata(state: ContractMetadata) {
		return (
			state.companyId === this.owner.options.companyId &&
			state.id === this.id &&
			(!this.version || state.templateVersionId === this.version)
		);
	}

	private fail(message: string) {
		this.cancelFlush();
		this.error = message;
		this.persistence?.pause();
		this.stopReads();
		this.work = undefined;
		this.initializing = false;
	}

	resume() {
		if (
			this.owner.accessAvailable &&
			!this.deleting &&
			this.validated &&
			!this.error &&
			this.metadata
		)
			this.persistence?.resume();
	}

	retry() {
		if (this.retrying) return;
		this.startup = undefined;
		this.settledStartup = undefined;
		this.owner.retireStartup(this.id);
		releaseStartupRouteReads();
		this.cancelRetryHold?.();
		this.cancelRetryHold = undefined;
		const startedAt = Date.now();
		this.retrying = true;
		this.error = null;
		void this.initialize().then((ready) => {
			if (!this.alive) return;
			if (ready) {
				this.retrying = false;
				this.persistence?.retry();
				return;
			}
			this.cancelRetryHold = holdRetryFeedback(startedAt, () => {
				if (this.alive) this.retrying = false;
			});
		});
	}

	async savePending() {
		this.flushing++;
		const signal = this.flushLifetime.signal;
		try {
			if (this.isDeleted) return true;
			if (!this.owner.accessAvailable || this.deleting || this.error) return false;
			if (!this.validated && !(await waitForRead(this.initialize(), signal))) return this.isDeleted;
			if (this.isDeleted) return true;
			if (!this.persistence || !this.validated) return !this.pending;
			this.resume();
			const saved = await waitForRead(this.persistence.savePending(), signal);
			return this.isDeleted || saved;
		} catch {
			return this.isDeleted;
		} finally {
			this.flushing--;
		}
	}

	private cancelFlush() {
		this.flushLifetime.abort();
		this.flushLifetime = new AbortController();
	}

	discard() {
		this.cancelFlush();
		this.recovered = false;
		this.journal.discard();
		this.recovery = null;
		this.persistence?.discard();
		if (this.metadata) this.adoptState(this.metadata);
		this.error = null;
	}

	deleted() {
		if (this.removed) return;
		this.removed = true;
		this.cancelFlush();
		this.recovered = false;
		this.journal.discard();
		this.recovery = null;
		this.metadata = null;
		this.requestDelivery = null;
		this.buyerLink = null;
		this.hasUnreadComment = false;
		this.retireView();
		this.viewError = null;
		this.persistence?.accept(null);
		this.owner.deleted(this.id);
		this.error = null;
		this.stopReads();
	}

	private retain() {
		if (!this.alive) return;
		if (this.attached.size) return;
		this.retireView();
		if (this.viewAttempt) {
			const attempt = this.viewAttempt;
			this.viewAttempt = undefined;
			this.work = undefined;
			this.initializing = false;
			attempt.abort();
		}
		if (this.inFlight || this.deleting || this.flushing || this.heldForLink) return;
		if (!this.pending) {
			this.owner.releaseClean(this);
			return;
		}
		if (this.initializing) return;
		if (this.error || this.persistence?.conflict || this.persistence?.error) {
			this.persistence?.pause();
			this.stopReads();
			return;
		}
	}

	destroy() {
		this.alive = false;
		this.cancelRetryHold?.();
		this.cancelRetryHold = undefined;
		this.retrying = false;
		this.releaseDraftOwner();
		this.flushLifetime.abort();
		this.stopReads();
		this.retireView();
		this.releaseEffects();
		this.persistence?.destroy();
	}
}
