import { ImmutableContentStore } from '$lib/document/source/immutable-content';
import { HelpSession } from '$lib/help/session.svelte';
import type { SnapshotClient } from '$lib/data/query-once';
import type { FunctionReturnType } from 'convex/server';
import type { Infer } from 'convex/values';
import type { buyerTemplateContent } from '../../../convex/buyer/lib/validators';
import {
	materializeContent,
	sameFrozenContentIdentity,
	type ImmutableContentWire
} from '$lib/document/source/content-wire';
import type { SourceBlock } from '$lib/document/source/source-model';
import { immutable } from '$lib/utils/immutable';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { queryOnce } from '$lib/data/query-once';
import { ReadAttempt, waitForRead } from '$lib/data/attempt';
import { lookupStorage } from '$lib/data/storage-lookup';
import { BuyerContentStorage } from '../content-storage';
import { validTemplate } from '$lib/templates/content-validation';
import {
	sameBuyerDisplayState,
	type BuyerCurrentOpening,
	type BuyerOpening,
	type BuyerStartupStreams
} from '../startup';
import type { DiscussionList } from '$lib/discussions/validators';
import { LiveQuery } from '$lib/data/state/live-query.svelte';
import { afterPaint, DocumentScheduler, type Priority } from '$lib/document/runtime/scheduler';
import type { PresentationOutcome } from '$lib/workspace/state/presentation.svelte';
import { recordColdStart } from '$lib/document/runtime/render-perf';
import { BuyerDownload } from './download.svelte';
import type { DocumentToolControls } from '$lib/document/components/tools/document-tools';

export type BuyerLinkState = FunctionReturnType<typeof api.buyer.links.currentState>;
export type BuyerDocumentState = Extract<BuyerLinkState, { status: 'current' }>;
export type BuyerTemplateContent = Infer<typeof buyerTemplateContent>;
export type BuyerDocumentContent = BuyerDocumentState & {
	blocks: BuyerTemplateContent['blocks'];
	rawExplanations: BuyerTemplateContent['explanations'];
};

export type BuyerFailureStage =
	'content' | 'code' | 'construction' | 'source' | 'preparation' | 'page-mount' | 'opening';

/**
 * Pure buyer document data, cache, LiveQuery access, and scheduler store.
 * DOM host module loading and paint/Help presentation belong to BuyerContractPage.svelte.
 */
export class BuyerDocumentStore {
	readonly help = new HelpSession();
	buyerName = $state<string | null>(null);
	content = $state.raw<BuyerDocumentContent>();
	displayed = $state.raw<BuyerDocumentContent>();
	private displayOwner?: symbol;
	bindDisplay(generation: number, content: BuyerDocumentContent) {
		if (
			generation !== this.generation ||
			!this.allowed ||
			!this.foreground ||
			content !== this.content
		)
			return () => {};
		const owner = (this.displayOwner = Symbol('displayed-document'));
		this.displayed = content;
		return () => {
			if (this.displayOwner === owner) {
				this.displayed = undefined;
				this.displayOwner = undefined;
			}
		};
	}
	allowed = $state(false);
	headerPresented = $state(false);
	connected = $state(false);
	mountReady = $state(false);
	error = $state<string | null>(null);
	refreshError = $state<string | null>(null);
	generation = $state(0);
	scheduler = $state.raw(this.createScheduler());
	readonly priority: Priority = () => 'foreground';
	readonly download: BuyerDownload;
	linkState = $state.raw<BuyerLinkState>();
	linkError = $state.raw<Error>();
	linkRejected = $state(false);
	linkSettled = $state(false);
	retryingLink = $state(false);
	private linkQuery?: LiveQuery<typeof api.buyer.links.currentState>;
	private linkGeneration = 0;
	private stateListeners = new Set<{
		accept: (state: BuyerDocumentState) => void;
		fail: (error: Error) => void;
	}>();
	private stopDocument?: () => void;
	// This shell's token-authorized content never consults a workspace owner.
	private templates = new ImmutableContentStore<BuyerTemplateContent>();
	private readonly templateWires = new WeakMap<
		BuyerTemplateContent,
		ImmutableContentWire<BuyerTemplateContent>
	>();
	private readonly sourceReceipts = new Map<string, WeakRef<SourceBlock[]>>();
	private disk?: BuyerContentStorage;
	private pendingDiskPersist?: {
		templateVersionId: Id<'templateVersions'>;
		content: BuyerTemplateContent;
		wire: ImmutableContentWire<BuyerTemplateContent>;
		generation: number;
	};
	private rejectedDiskVersion?: Id<'templateVersions'>;
	private releaseContent?: () => void;
	private rejectedTemplates = new WeakSet<BuyerTemplateContent>();
	private templateReads = new Map<Id<'templateVersions'>, Promise<BuyerTemplateContent>>();
	private templateAttempts = new Set<ReadAttempt>();
	// Startup can request the layout version and one captured bootstrap version.
	private liveTemplateVersions = new Set<Id<'templateVersions'>>();
	private initialTemplateAttempt?: ReadAttempt;
	private mounted = false;
	private liveLinkObserved = $state(false);
	private startupRetired = $state(false);
	private readonly startupAbort = new AbortController();
	discussionsSeed = $state.raw<DiscussionList>();
	private readonly initialGeneration: number;
	private readonly startupOpening: Promise<BuyerOpening | null>;
	private readonly startupDiscussions: Promise<DiscussionList | null>;
	private startupRead?: Promise<BuyerCurrentOpening | null>;
	private settledStartupOpening?: BuyerCurrentOpening;
	private latestStateSeq = 0;
	private foregroundTarget?: () => boolean;
	private lifetime?: AbortController;
	private opening?: ReadAttempt;
	private openedAt = 0;
	private presentation: PresentationOutcome = 'pending';
	private presentationRevision = 0;
	private failureStage?: BuyerFailureStage;
	private destroyed = false;
	tools = $state.raw<DocumentToolControls>();
	private toolsOwner?: symbol;

	constructor(
		readonly token: string,
		private readonly client: SnapshotClient,
		startup?: BuyerStartupStreams
	) {
		this.initialGeneration = this.generation;
		this.startupOpening = Promise.resolve(startup?.opening ?? null);
		this.startupDiscussions = Promise.resolve(startup?.discussions ?? null);
		void this.startupOpening.then(
			(result) => {
				if (result?.status === 'current' && !this.startupRetired && !this.destroyed)
					this.settledStartupOpening = result;
			},
			() => {}
		);
		void this.startupDiscussions.then(
			(result) => {
				if (result && !this.destroyed && !this.linkRejected) this.discussionsSeed = result;
			},
			() => {}
		);
		this.download = new BuyerDownload(this);
	}

	get initialPresentationEligible() {
		return !this.liveLinkObserved && !this.startupRetired && !this.destroyed;
	}
	get viewState() {
		return this.liveLinkObserved || this.linkState?.status === 'unavailable' || !this.startupRetired
			? this.linkState
			: undefined;
	}
	private markStartupRetired() {
		this.startupRetired = true;
		this.liveTemplateVersions.clear();
		this.settledStartupOpening = undefined;
		this.startupAbort.abort();
	}
	/** A replaced/retried opening can retain live state, but cannot reattach its initial streams. */
	retireStartup() {
		this.markStartupRetired();
		this.discussionsSeed = undefined;
		this.pendingDiskPersist = undefined;
		if (!this.liveLinkObserved) {
			this.linkState = undefined;
			this.setAccess(false);
		}
	}
	private startupCurrent() {
		return (
			this.initialPresentationEligible &&
			!this.error &&
			this.generation === this.initialGeneration &&
			!this.startupAbort.signal.aborted
		);
	}
	mount() {
		if (this.mounted || this.destroyed) return;
		this.mounted = true;
		this.observeLink();
		this.startupRead = this.readStartup();
		if (this.allowed) this.prefetchInitialTemplate();
		if (this.allowed && this.foreground) this.start();
	}
	private async readStartup(): Promise<BuyerCurrentOpening | null> {
		if (!this.startupCurrent()) return null;
		const attempt = new ReadAttempt(15_000, this.startupAbort.signal);
		try {
			const opening = await waitForRead(this.startupOpening, attempt.signal);
			if (!opening || !this.startupCurrent()) return null;
			if (opening.status === 'unavailable') {
				this.linkState = opening;
				this.markStartupRetired();
				this.discussionsSeed = undefined;
				this.setAccess(false);
				return null;
			}
			const identity = opening.identity;
			if (
				identity.token !== this.token ||
				identity.templateVersionId !== identity.displayState.templateVersionId ||
				!sameFrozenContentIdentity(identity, opening.content.identity)
			)
				return null;
			this.settledStartupOpening = opening;
			this.linkState = identity.displayState;
			this.setAccess(true);
			for (const listener of [...this.stateListeners]) listener.accept(identity.displayState);
			return opening;
		} catch {
			return null;
		} finally {
			attempt.complete();
		}
	}
	private async readStartupTemplate(
		templateVersionId: Id<'templateVersions'>,
		signal: AbortSignal
	) {
		if (
			!this.startupRead ||
			!this.startupCurrent() ||
			this.liveTemplateVersions.has(templateVersionId)
		)
			return null;
		try {
			const opening = await waitForRead(this.startupRead, signal, this.startupAbort.signal);
			const state = this.viewState;
			if (
				!opening ||
				!this.startupCurrent() ||
				this.liveTemplateVersions.has(templateVersionId) ||
				opening.identity.token !== this.token ||
				opening.identity.templateVersionId !== templateVersionId ||
				state?.status !== 'current' ||
				state.templateVersionId !== templateVersionId ||
				!sameFrozenContentIdentity(opening.identity, opening.content.identity)
			)
				return null;
			const value = await this.acceptTemplateWire(opening.content, signal, undefined, true);
			if (
				!value ||
				!this.startupCurrent() ||
				this.liveTemplateVersions.has(templateVersionId) ||
				this.viewState?.status !== 'current' ||
				this.viewState.templateVersionId !== templateVersionId
			)
				return null;
			return value;
		} catch {
			return null;
		}
	}
	private async acceptTemplateWire(
		wire: ImmutableContentWire<BuyerTemplateContent>,
		signal: AbortSignal,
		blocks?: SourceBlock[],
		certified = false
	) {
		const fingerprint = wire.identity.templateSourceFingerprint;
		let resolvedBlocks = blocks ?? wire.blocks ?? this.sourceReceipts.get(fingerprint)?.deref();
		// P38 reload omission fix: look up cached `source:<fp>` from local disk before falling back to WS.
		if (!resolvedBlocks && wire.blocks === null) {
			const storage = (this.disk ??= new BuyerContentStorage());
			storage.demand();
			if (storage.hasSource(fingerprint)) {
				resolvedBlocks = await lookupStorage(
					(lookupSignal) => storage.readSource(fingerprint, lookupSignal),
					signal
				);
				signal.throwIfAborted();
			}
		}
		const value = await materializeContent<BuyerTemplateContent>(wire, resolvedBlocks, {
			certified
		});
		signal.throwIfAborted();
		if (
			!value ||
			!validTemplate(
				{ blocks: value.blocks, blockCount: wire.identity.blockCount, items: [], itemCount: 0 },
				''
			)
		)
			return;
		return this.admitTemplateContent(value, wire, signal);
	}
	/** Retain owner/access checks for storage-certified content without repeating its digest. */
	private admitTemplateContent(
		value: BuyerTemplateContent,
		wire: ImmutableContentWire<BuyerTemplateContent>,
		signal: AbortSignal
	) {
		signal.throwIfAborted();
		const { blocks: ownedBlocks, ...metadata } = value;
		this.templateWires.set(
			value,
			Object.freeze({
				identity: immutable(wire.identity),
				definitionFingerprint: wire.definitionFingerprint,
				metadata: Object.freeze(metadata),
				blocks: null
			})
		);
		const fingerprint = wire.identity.templateSourceFingerprint;
		this.sourceReceipts.delete(fingerprint);
		this.sourceReceipts.set(fingerprint, new WeakRef(ownedBlocks));
		if (this.sourceReceipts.size > 24)
			this.sourceReceipts.delete(this.sourceReceipts.keys().next().value!);
		return value;
	}
	private observeLink(isRetry = false) {
		if (this.linkQuery || this.destroyed) return;
		const generation = ++this.linkGeneration;
		const current = () => !this.destroyed && generation === this.linkGeneration;
		this.retryingLink = isRetry;
		if (isRetry) {
			this.linkError = undefined;
			this.linkSettled = false;
		}
		const query = (this.linkQuery = new LiveQuery(this.client, api.buyer.links.currentState, {
			isCurrent: current,
			onValue: (state) => {
				this.liveLinkObserved = true;
				this.markStartupRetired();
				this.linkState = state;
				this.linkSettled = true;
				this.linkError = undefined;
				this.linkRejected = false;
				this.retryingLink = false;
				this.setAccess(state.status === 'current');
				if (state.status === 'current') {
					const pending = this.pendingDiskPersist;
					this.pendingDiskPersist = undefined;
					if (
						pending &&
						pending.generation === this.generation &&
						pending.templateVersionId === state.templateVersionId &&
						this.rejectedDiskVersion !== pending.templateVersionId
					) {
						const storage = (this.disk ??= new BuyerContentStorage());
						storage.demand();
						const persistGeneration = pending.generation;
						storage.put(pending.templateVersionId, pending.content, pending.wire, () =>
							!this.destroyed && this.allowed && this.generation === persistGeneration
						);
					}
					for (const listener of [...this.stateListeners]) listener.accept(state);
				} else {
					this.pendingDiskPersist = undefined;
				}
			},
			onFailure: (_error, rejected) => {
				if (rejected) {
					this.liveLinkObserved = true;
					this.markStartupRetired();
					this.discussionsSeed = undefined;
					this.pendingDiskPersist = undefined;
					this.linkState = undefined;
					this.linkRejected = true;
					this.setAccess(false);
				}
			},
			onErrorCommitted: (error, rejected) => {
				this.linkSettled = true;
				this.linkError = rejected
					? error
					: new Error('We couldn’t check link access. Please try again.');
				this.retryingLink = false;
			}
		}));
		query.start({ token: this.token }, isRetry);
	}
	retryLink() {
		if (this.retryingLink) return;
		this.retireStartup();
		this.linkGeneration++;
		this.linkQuery?.dispose();
		this.linkQuery = undefined;
		this.linkError = undefined;
		this.observeLink(true);
	}
	bindTools(generation: number, tools: DocumentToolControls) {
		if (generation !== this.generation || !this.allowed || !this.foreground || this.error)
			return () => {};
		const owner = (this.toolsOwner = Symbol('buyer-tools'));
		this.tools = tools;
		return () => {
			if (this.toolsOwner === owner) this.tools = undefined;
		};
	}
	get foreground() {
		return Boolean(this.foregroundTarget);
	}
	private createScheduler() {
		return new DocumentScheduler();
	}
	private loadTemplate(
		templateVersionId: Id<'templateVersions'>,
		signal?: AbortSignal
	): Promise<BuyerTemplateContent> {
		const cached = this.templates.version(templateVersionId);
		if (cached) return Promise.resolve(cached.content);
		const existing = this.templateReads.get(templateVersionId);
		if (existing) return existing;
		const storage = (this.disk ??= new BuyerContentStorage());
		storage.demand();
		const generation = this.generation;
		const attempt = new ReadAttempt(15_000, signal);
		this.templateAttempts.add(attempt);
		const current = () =>
			!this.destroyed && this.allowed && generation === this.generation && !attempt.signal.aborted;
		let liveSettled = false;
		let assisted = false;
		let readContent: BuyerTemplateContent | undefined;
		const readLeases = new Set<() => void>();
		const acceptTemplate = (value: BuyerTemplateContent) => {
			if (value.templateVersionId !== templateVersionId)
				throw new Error('The buyer template version changed.');
			const wire = this.templateWires.get(value);
			const certified = wire
				? {
						fingerprint: wire.identity.templateSourceFingerprint,
						jsonBytes: wire.identity.blocksJsonBytes
					}
				: undefined;
			const lease = this.templates.retainVersion(templateVersionId, value, certified);
			readLeases.add(lease.release);
			readContent = lease.definition.content;
			if (wire) {
				const { blocks: _blocks, ...metadata } = readContent;
				this.templateWires.set(
					readContent,
					Object.freeze({ ...wire, metadata: Object.freeze(metadata), blocks: null })
				);
			}
			return readContent;
		};
		let fromDisk = false;
		const triedDisk =
			this.rejectedDiskVersion !== templateVersionId && storage.hasVersion(templateVersionId);
		const fetchTemplate = async () => {
			const fetchContent = (hinted: boolean) =>
				queryOnce(
					this.client,
					api.buyer.links.templateContent,
					{
						token: this.token,
						templateVersionId,
						...(hinted ? { hints: storage.requestHints() } : {})
					},
					attempt.signal
				);
			let wire = await fetchContent(
				!triedDisk && this.rejectedDiskVersion !== templateVersionId && !assisted
			);
			if (wire.identity.templateVersionId !== templateVersionId)
				throw new Error('The buyer version changed.');
			let blocks: SourceBlock[] | undefined;
			if (wire.blocks === null) {
				const fingerprint = wire.identity.templateSourceFingerprint;
				blocks =
					this.sourceReceipts.get(fingerprint)?.deref() ??
					(await lookupStorage(
						storage.hasSource(fingerprint)
							? (signal) => storage.readSource(fingerprint, signal)
							: undefined,
						attempt.signal
					));
				if (!blocks) wire = await fetchContent(false);
			}
			if (!current()) throw new Error('The buyer document read was retired.');
			const value = await this.acceptTemplateWire(wire, attempt.signal, blocks, true);
			if (!value) throw new Error('Invalid immutable buyer content');
			return value;
		};
		// Settled SSR buyer content avoids a duplicate WS `templateContent` prose transfer; live
		// `currentState` subscription remains the continuous revocation gate. Pending SSR still races WS.
		const settledStartup = this.settledStartupOpening;
		const canAcceptSettledStartup = Boolean(
			settledStartup &&
			settledStartup.identity.token === this.token &&
			settledStartup.identity.templateVersionId === templateVersionId &&
			sameFrozenContentIdentity(settledStartup.identity, settledStartup.content.identity) &&
			!this.liveTemplateVersions.has(templateVersionId) &&
			!this.startupRetired &&
			!this.error &&
			this.generation === this.initialGeneration
		);
		let usedSettledStartup = false;
		const live = (async () => {
			if (canAcceptSettledStartup && settledStartup) {
				const settledValue = await this.acceptTemplateWire(
					settledStartup.content,
					attempt.signal,
					undefined,
					true
				);
				if (settledValue && current()) {
					usedSettledStartup = true;
					this.settledStartupOpening = undefined;
					return settledValue;
				}
			}
			const persisted = await lookupStorage(
				triedDisk
					? async (signal) => {
							const receipt = await storage.getVersion(templateVersionId, signal);
							signal.throwIfAborted();
							if (!receipt || !current()) return;
							const accepted = storage.acceptedVersion(receipt, templateVersionId, 'buyer');
							if (!accepted) return;
							const value = this.admitTemplateContent(accepted.content, accepted.wire, signal);
							if (!value || !current()) return;
							return acceptTemplate(value);
						}
					: undefined,
				attempt.signal
			);
			attempt.signal.throwIfAborted();
			if (!current()) throw new Error('The buyer document read was retired.');
			if (persisted && !assisted) {
				fromDisk = true;
				return persisted;
			}
			return fetchTemplate();
		})()
			.then(async (value) => {
				if (fromDisk && assisted) {
					if (!current()) throw new Error('The buyer document read was retired.');
					fromDisk = false;
					value = await fetchTemplate();
				}
				liveSettled = true;
				if (!current()) return value;
				if (!fromDisk && this.initialPresentationEligible)
					this.liveTemplateVersions.add(templateVersionId);
				const accepted = acceptTemplate(value);
				if (!fromDisk) {
					const wire = this.templateWires.get(accepted);
					if (wire) {
						if (!usedSettledStartup || this.liveLinkObserved) {
							if (this.rejectedDiskVersion === templateVersionId)
								this.rejectedDiskVersion = undefined;
							storage.put(templateVersionId, accepted, wire, current);
						} else {
							// Defer disk write until live currentState confirms the link is not revoked.
							this.pendingDiskPersist = {
								templateVersionId,
								content: accepted,
								wire,
								generation
							};
						}
					}
				}
				return accepted;
			})
			.catch((error) => {
				liveSettled = true;
				if (current()) {
					this.rejectedDiskVersion = templateVersionId;
					if (this.pendingDiskPersist?.templateVersionId === templateVersionId)
						this.pendingDiskPersist = undefined;
					if (this.initialPresentationEligible) this.liveTemplateVersions.add(templateVersionId);
					if (readContent) this.rejectedTemplates.add(readContent);
					this.templates.forgetVersion(templateVersionId);
					storage.remove(templateVersionId, current);
					if (assisted && this.content?.templateVersionId === templateVersionId) {
						this.fail(generation, 'content');
						this.clearDocumentContent();
						this.displayed = undefined;
						this.download.reset();
					}
				}
				throw error;
			});
		const streamed = this.readStartupTemplate(templateVersionId, attempt.signal);
		const read = new Promise<BuyerTemplateContent>((resolve, reject) => {
			void live.then(resolve, reject);
			void streamed.then((value) => {
				if (!value || liveSettled || !current() || !this.startupCurrent()) return;
				try {
					const accepted = acceptTemplate(value);
					assisted = true;
					resolve(accepted);
				} catch (error) {
					reject(error);
				}
			});
		});
		this.templateReads.set(templateVersionId, read);
		void Promise.allSettled([live, streamed]).then(() => {
			for (const release of readLeases) release();
			attempt.complete();
			this.templateAttempts.delete(attempt);
			if (this.templateReads.get(templateVersionId) === read)
				this.templateReads.delete(templateVersionId);
		});
		return read;
	}
	private acceptDocumentContent(state: BuyerDocumentState, template: BuyerTemplateContent) {
		const lease = this.templates.retainVersion(state.templateVersionId, template);
		const canonical = lease.definition.content;
		const previous = this.releaseContent;
		this.releaseContent = lease.release;
		this.content = {
			...state,
			blocks: canonical.blocks,
			rawExplanations: canonical.explanations
		};
		previous?.();
	}
	private clearDocumentContent() {
		this.content = undefined;
		this.releaseContent?.();
		this.releaseContent = undefined;
	}
	private cancelTemplateReads() {
		for (const attempt of this.templateAttempts) attempt.abort();
		this.templateAttempts.clear();
		this.templateReads.clear();
	}
	setAccess(allowed: boolean) {
		if (this.allowed === allowed) return;
		this.allowed = allowed;
		if (!allowed) {
			this.discussionsSeed = undefined;
			this.pendingDiskPersist = undefined;
			this.disk?.retire();
			this.disk = undefined;
			this.release();
			this.clearDocumentContent();
			this.templates.clear();
			this.sourceReceipts.clear();
			this.templateReads.clear();
			this.error = null;
		} else {
			this.observeLink();
			this.prefetchInitialTemplate();
			if (this.foreground) this.start();
		}
	}
	private prefetchInitialTemplate() {
		if (!this.mounted) return;
		const state = this.viewState;
		if (!this.allowed || this.linkRejected || state?.status !== 'current') return;
		const templateVersionId = state.templateVersionId;
		if (this.templates.version(templateVersionId) || this.templateReads.has(templateVersionId))
			return;
		const attempt = (this.initialTemplateAttempt = new ReadAttempt(15_000));
		void this.loadTemplate(templateVersionId, attempt.signal)
			.catch(() => {})
			.finally(() => {
				if (this.initialTemplateAttempt === attempt) this.initialTemplateAttempt = undefined;
				attempt.complete();
			});
	}
	/** Foreground page attachment (tracks connected host target without importing DOM host modules). */
	attachForeground(isConnected: () => boolean) {
		if (this.foregroundTarget && this.foregroundTarget !== isConnected) this.release();
		this.foregroundTarget = isConnected;
		this.scheduler.wake();
		if (this.allowed && !this.error) {
			this.beginOpening();
			this.start();
			this.present(this.generation, this.presentation);
		}
		return () => {
			if (this.foregroundTarget !== isConnected) return;
			this.foregroundTarget = undefined;
			this.release();
		};
	}
	private beginOpening() {
		const previous = this.opening;
		this.opening = undefined;
		previous?.abort();
		this.openedAt = performance.now();
		recordColdStart('buyer-contract-open');
		const attempt = (this.opening = new ReadAttempt(15_000));
		attempt.signal.addEventListener(
			'abort',
			() => {
				if (this.opening === attempt && this.foreground) this.fail(this.generation, 'opening');
			},
			{ once: true }
		);
	}
	private start() {
		if (!this.mounted) return;
		if (this.content && this.foreground) this.subscribeState(this.generation);
		if (!this.allowed || this.error || this.lifetime) return;
		const lifetime = (this.lifetime = new AbortController());
		const generation = this.generation;
		const startedAt = performance.now();
		if (this.foreground && !this.opening) this.beginOpening();
		if (!this.content) recordColdStart('buyer-content-start');
		const content = this.content
			? Promise.resolve()
			: new Promise<void>((resolve, reject) => {
					const onAbort = () => reject(lifetime.signal.reason ?? new Error('Aborted'));
					lifetime.signal.addEventListener('abort', onAbort, { once: true });
					this.subscribeState(generation, {
						onFirstReady: () => {
							lifetime.signal.removeEventListener('abort', onAbort);
							recordColdStart('buyer-content-ready', startedAt);
							resolve();
						},
						onFirstError: (error) => {
							lifetime.signal.removeEventListener('abort', onAbort);
							reject(error);
						}
					});
				}).catch(() => {
					if (this.isCurrent(generation, lifetime)) this.fail(generation, 'content');
				});
		void content.then(() => {
			if (!this.isCurrent(generation, lifetime) || this.error || !this.content) return;
			this.mountReady = true;
			recordColdStart('buyer-workspace-admitted', startedAt);
		});
	}
	private subscribeState(
		generation: number,
		initial?: { onFirstReady: () => void; onFirstError: (error: unknown) => void }
	) {
		if (this.stopDocument || !this.allowed || !this.foreground) return;
		let active = true;
		let settledInitial = !initial;
		let listener:
			{ accept: (state: BuyerDocumentState) => void; fail: (error: Error) => void } | undefined;
		const subscriptionAbort = new AbortController();
		this.stopDocument = () => {
			active = false;
			subscriptionAbort.abort();
			if (listener) this.stateListeners.delete(listener);
		};
		const applyState = (state: BuyerDocumentState) => {
			if (!active || generation !== this.generation || !this.allowed || !this.foreground) return;
			const seq = ++this.latestStateSeq;
			this.refreshError = null;
			if (this.content && sameBuyerDisplayState(state, this.content)) {
				if (!settledInitial) {
					settledInitial = true;
					initial?.onFirstReady();
				}
				return;
			}
			const cachedTemplate = this.templates.version(state.templateVersionId)?.content;
			if (cachedTemplate) {
				this.acceptDocumentContent(state, cachedTemplate);
				if (!settledInitial) {
					settledInitial = true;
					initial?.onFirstReady();
				}
				return;
			}
			const readAttempt = new ReadAttempt(15_000, subscriptionAbort.signal);
			void this.loadTemplate(state.templateVersionId, readAttempt.signal)
				.then((template) => {
					if (
						!active ||
						seq !== this.latestStateSeq ||
						generation !== this.generation ||
						!this.allowed ||
						!this.foreground
					)
						return;
					if (this.rejectedTemplates.has(template))
						throw new Error('The buyer document read was retired.');
					this.acceptDocumentContent(state, template);
					if (!settledInitial) {
						settledInitial = true;
						initial?.onFirstReady();
					}
				})
				.catch((error) => {
					if (
						!active ||
						seq !== this.latestStateSeq ||
						generation !== this.generation ||
						!this.allowed ||
						!this.foreground
					)
						return;
					if (!settledInitial) {
						settledInitial = true;
						initial?.onFirstError(error);
					} else {
						this.refreshError = 'We couldn’t refresh this contract. Try again.';
					}
				})
				.finally(() => readAttempt.complete());
		};
		const fail = (error: unknown) => {
			if (!active || generation !== this.generation || !this.allowed || !this.foreground) return;
			if (!settledInitial) {
				settledInitial = true;
				initial?.onFirstError(error);
			} else {
				this.refreshError = 'We couldn’t refresh this contract. Try again.';
			}
		};
		listener = { accept: applyState, fail };
		this.stateListeners.add(listener);
		this.observeLink();
		if (this.viewState?.status === 'current' && !this.linkRejected) applyState(this.viewState);
		else if (this.linkError) fail(this.linkError);
	}

	retryDocument() {
		this.retireStartup();
		this.stopDocument?.();
		this.stopDocument = undefined;
		this.cancelTemplateReads();
		this.refreshError = null;
		this.subscribeState(this.generation);
		this.retryLink();
	}
	private isCurrent(generation: number, lifetime: AbortController) {
		return (
			this.allowed &&
			generation === this.generation &&
			this.lifetime === lifetime &&
			!lifetime.signal.aborted
		);
	}
	present(generation: number, outcome: PresentationOutcome) {
		if (generation !== this.generation || !this.allowed || this.error) return;
		const revision = ++this.presentationRevision;
		this.presentation = outcome;
		if (outcome === 'pending' && !this.opening && this.foreground) this.beginOpening();
		if (outcome === 'error') return this.fail(generation, 'preparation');
		if (outcome !== 'success') return;
		const attempt = this.opening;
		const target = this.foregroundTarget;
		if (!attempt || !target) return;
		void afterPaint(attempt.signal)
			.then(() => {
				if (
					this.opening !== attempt ||
					this.presentationRevision !== revision ||
					this.foregroundTarget !== target ||
					!target() ||
					this.presentation !== 'success' ||
					this.error ||
					!this.allowed ||
					this.generation !== generation
				)
					return;
				this.opening = undefined;
				recordColdStart('buyer-contract-visible', this.openedAt);
				attempt.complete();
			})
			.catch(() => {});
	}
	fail(generation: number, stage: BuyerFailureStage) {
		if (!this.allowed || generation !== this.generation || this.error) return;
		this.tools = undefined;
		this.failureStage = stage;
		// Never log the bearer token, document, or raw backend/render exception.
		console.error('Buyer contract failed', { stage });
		this.error =
			stage === 'opening'
				? 'This contract is taking longer than expected to display. Try again.'
				: 'We couldn’t display this contract. Try again.';
		const opening = this.opening;
		this.opening = undefined;
		opening?.abort();
		this.lifetime?.abort();
	}
	retry() {
		this.retireStartup();
		if (!this.allowed) return;
		const compatible = this.mountReady && this.content && this.failureStage === 'opening';
		if (compatible) {
			this.lifetime?.abort();
			this.lifetime = undefined;
		} else this.release();
		this.error = null;
		this.failureStage = undefined;
		this.start();
		if (compatible) this.present(this.generation, this.presentation);
	}
	private release() {
		this.markStartupRetired();
		this.tools = undefined;
		this.toolsOwner = undefined;
		this.stopDocument?.();
		this.stopDocument = undefined;
		this.download.reset();
		this.displayed = undefined;
		// Clear identity before aborting, so obsolete callbacks cannot fail the next generation.
		this.generation++;
		const opening = this.opening;
		this.opening = undefined;
		opening?.abort();
		this.initialTemplateAttempt?.abort();
		this.initialTemplateAttempt = undefined;
		this.cancelTemplateReads();
		this.lifetime?.abort();
		this.lifetime = undefined;
		this.mountReady = false;
		this.presentation = 'pending';
		if (!this.liveLinkObserved) {
			this.allowed = false;
			this.disk?.retire();
			this.disk = undefined;
			this.clearDocumentContent();
			this.templates.clear();
			this.sourceReceipts.clear();
		}
		this.scheduler.destroy();
		this.scheduler = this.createScheduler();
	}
	destroy() {
		this.help.destroy();
		this.destroyed = true;
		this.linkGeneration++;
		this.retryingLink = false;
		this.linkQuery?.dispose();
		this.linkQuery = undefined;
		this.stateListeners.clear();
		this.allowed = false;
		this.pendingDiskPersist = undefined;
		this.disk?.close();
		this.disk = undefined;
		this.release();
		this.download.destroy();
		this.toolsOwner = undefined;
		this.scheduler.destroy();
		this.clearDocumentContent();
		this.templates.close();
		this.sourceReceipts.clear();
		this.templateReads.clear();
		this.foregroundTarget = undefined;
	}
}
