import { getContext, setContext } from 'svelte';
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
	sameBuyerReadIdentity,
	type BuyerReadIdentity,
	type BuyerStartup,
	type BuyerStartupContent,
	type BuyerStartupStreams
} from '../startup';
import {
	hasCachedQueryError,
	holdRetryFeedback,
	logReadError,
	waitForQueryEviction
} from '$lib/data/convex-read-retry';
import { releaseStartupRouteReads } from '$lib/data/startup/route-reads';
import { afterPaint, DocumentScheduler, type Priority } from '$lib/document/runtime/scheduler';
import type { PresentationOutcome } from '$lib/workspace/state/presentation.svelte';
import { recordColdStart } from '$lib/document/runtime/render-perf';
import { BuyerDownload } from './download.svelte';
import type { DocumentToolControls } from '$lib/document/components/tools/document-tools';

export type BuyerLinkState = FunctionReturnType<typeof api.buyer.links.currentState>;
export type BuyerDocumentState = Extract<BuyerLinkState, { kind: 'current' }>;
export type BuyerTemplateContent = Infer<typeof buyerTemplateContent>;
export type BuyerDocumentContent = BuyerDocumentState & {
	blocks: BuyerTemplateContent['blocks'];
	rawExplanations: BuyerTemplateContent['explanations'];
};

type Content = BuyerDocumentContent;
type Host = typeof import('../components/BuyerDocument.svelte').default;
type FailureStage =
	'content' | 'code' | 'construction' | 'source' | 'preparation' | 'page-mount' | 'opening';
const key = Symbol('buyer-contract');

/** One buyer-link shell; each document opening owns its preparation and capabilities. */
export class BuyerContract {
	readonly help = new HelpSession();
	buyerName = $state<string | null>(null);
	content = $state.raw<Content>();
	displayed = $state.raw<Content>();
	private displayOwner?: symbol;
	bindDisplay(generation: number, content: Content) {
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
	Host = $state.raw<Host>();
	target = $state.raw<HTMLElement>();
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
	private stopLink?: () => void;
	private linkGeneration = 0;
	private linkTimer?: ReturnType<typeof setTimeout>;
	private cancelLinkHold?: () => void;
	private linkEvictionAbort?: AbortController;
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
	private readonly initialGeneration: number;
	private readonly startupBootstrap: Promise<BuyerStartup | null>;
	private readonly startupContent: Promise<BuyerStartupContent | null>;
	private settledStartupContent: BuyerStartupContent | null | undefined;
	private startupMetadata?: Promise<BuyerReadIdentity | null>;
	private startupIdentity?: BuyerReadIdentity;
	private latestStateSeq = 0;
	tools = $state.raw<DocumentToolControls>();
	private toolsOwner?: symbol;
	private lifetime?: AbortController;
	private opening?: ReadAttempt;
	private presentation: PresentationOutcome = 'pending';
	private presentationRevision = 0;
	private openedAt = 0;
	private failureStage?: FailureStage;
	private code?: Promise<Host>;
	private destroyed = false;

	constructor(
		readonly token: string,
		private client: SnapshotClient,
		startup: BuyerStartupStreams = {}
	) {
		this.initialGeneration = this.generation;
		// Observe both original handles immediately, including a content rejection before metadata.
		this.startupBootstrap = startup.bootstrap?.catch(() => null) ?? Promise.resolve(null);
		this.startupContent = startup.content?.catch(() => null) ?? Promise.resolve(null);
		void this.startupContent.then((value) => {
			this.settledStartupContent = value;
		});
		this.download = new BuyerDownload(token, this);
	}
	get initialPresentationEligible() {
		return !this.liveLinkObserved && !this.startupRetired && !this.destroyed;
	}
	get viewState() {
		return this.liveLinkObserved || this.linkState?.kind === 'unavailable' || !this.startupRetired
			? this.linkState
			: undefined;
	}
	private markStartupRetired() {
		this.startupRetired = true;
		this.liveTemplateVersions.clear();
		this.startupIdentity = undefined;
		this.settledStartupContent = undefined;
		this.startupAbort.abort();
	}
	/** A replaced/retried opening can retain live state, but cannot reattach its initial streams. */
	retireStartup() {
		this.markStartupRetired();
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
		this.startupMetadata = this.readStartup();
		if (this.allowed) this.prefetchInitialTemplate();
		if (this.allowed && this.foreground) this.start();
	}
	private async readStartup(): Promise<BuyerReadIdentity | null> {
		if (!this.startupCurrent()) return null;
		const attempt = new ReadAttempt(15_000, this.startupAbort.signal);
		try {
			const bootstrap = await waitForRead(this.startupBootstrap, attempt.signal);
			if (!bootstrap || !this.startupCurrent()) return null;
			if (bootstrap.kind === 'unavailable') {
				this.linkState = bootstrap;
				this.markStartupRetired();
				this.setAccess(false);
				return null;
			}
			const identity = bootstrap.identity;
			if (
				identity.token !== this.token ||
				identity.templateVersionId !== identity.displayState.templateVersionId
			)
				return null;
			this.startupIdentity = identity;
			this.linkState = identity.displayState;
			this.setAccess(true);
			for (const listener of [...this.stateListeners]) listener.accept(identity.displayState);
			return identity;
		} catch {
			// Optional missing/timed-out assistance is not proof of revoked token access.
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
			!this.startupMetadata ||
			!this.startupCurrent() ||
			this.liveTemplateVersions.has(templateVersionId)
		)
			return null;
		try {
			const identity = await waitForRead(this.startupMetadata, signal, this.startupAbort.signal);
			if (!identity || identity.templateVersionId !== templateVersionId) return null;
			const result = await waitForRead(this.startupContent, signal, this.startupAbort.signal);
			const state = this.viewState;
			if (
				!result ||
				!this.startupCurrent() ||
				this.liveTemplateVersions.has(templateVersionId) ||
				this.startupIdentity !== identity ||
				identity.token !== this.token ||
				!sameBuyerReadIdentity(identity, result.identity) ||
				state?.kind !== 'current' ||
				state.templateVersionId !== templateVersionId ||
				!sameFrozenContentIdentity(identity, result.content.identity)
			)
				return null;
			const value = await this.acceptTemplateWire(result.content, signal, undefined, true);
			if (
				!value ||
				!this.startupCurrent() ||
				this.liveTemplateVersions.has(templateVersionId) ||
				this.startupIdentity !== identity ||
				this.viewState?.kind !== 'current' ||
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
		if (
			!this.allowed ||
			this.destroyed ||
			this.linkRejected ||
			this.viewState?.kind !== 'current' ||
			this.viewState.templateVersionId !== wire.identity.templateVersionId ||
			value.templateVersionId !== wire.identity.templateVersionId
		)
			return;
		// Canonical version admission belongs to the settling live/stream branch. A slow
		// stream digest must not seed memory after the live branch has already rejected.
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
		if (this.stopLink || this.destroyed) return;
		const generation = ++this.linkGeneration;
		const startedAt = isRetry ? Date.now() : undefined;
		const current = () => !this.destroyed && generation === this.linkGeneration;
		this.retryingLink = isRetry;
		if (isRetry) {
			this.linkError = undefined;
			this.linkSettled = false;
		}
		let settledFailure = false;
		const accept = (state: BuyerLinkState) => {
			if (!current()) return;
			this.liveLinkObserved = true;
			this.markStartupRetired();
			settledFailure = false;
			clearTimeout(this.linkTimer);
			this.linkTimer = undefined;
			this.cancelLinkHold?.();
			this.cancelLinkHold = undefined;
			this.linkState = state;
			this.linkSettled = true;
			this.linkError = undefined;
			this.linkRejected = false;
			this.retryingLink = false;
			this.setAccess(state.kind === 'current');
			if (state.kind === 'current')
				for (const listener of [...this.stateListeners]) listener.accept(state);
		};
		const fail = (error: Error, markRejected = true) => {
			if (!current()) return;
			if (markRejected) {
				this.liveLinkObserved = true;
				this.markStartupRetired();
				this.linkState = undefined;
				this.linkRejected = true;
				this.setAccess(false);
			}
			settledFailure = true;
			clearTimeout(this.linkTimer);
			this.linkTimer = undefined;
			this.cancelLinkHold?.();
			logReadError('Buyer link query failed.', error);
			this.cancelLinkHold = holdRetryFeedback(startedAt, () => {
				if (!current()) return;
				clearTimeout(this.linkTimer);
				this.linkTimer = undefined;
				this.linkSettled = true;
				this.linkError = error;
				this.retryingLink = false;
			});
		};
		const startTimeout = () => {
			if (!this.linkSettled && !settledFailure && this.linkTimer === undefined)
				this.linkTimer = setTimeout(() => {
					if (!current()) return;
					fail(new Error('We couldn’t check link access. Please try again.'), false);
				}, 15_000);
		};
		// Install the ownership sentinel before SDK callbacks can synchronously deliver data.
		this.stopLink = () => {};
		const subscribe = () => {
			if (!current()) return;
			try {
				const subscription = this.client.onUpdate(
					api.buyer.links.currentState,
					{ token: this.token },
					accept,
					(cause) => fail(cause, true)
				);
				if (!current()) {
					subscription();
					return;
				}
				this.stopLink = subscription;
				const cached = subscription.getCurrentValue?.();
				if (cached !== undefined) accept(cached);
				startTimeout();
			} catch (cause) {
				fail(cause instanceof Error ? cause : new Error('Link unavailable.'), true);
			}
		};
		if (isRetry) releaseStartupRouteReads();
		if (
			isRetry &&
			hasCachedQueryError(this.client, api.buyer.links.currentState, { token: this.token })
		) {
			startTimeout();
			const abort = (this.linkEvictionAbort = new AbortController());
			void waitForQueryEviction(
				this.client,
				api.buyer.links.currentState,
				{ token: this.token },
				abort.signal
			).then(subscribe);
		} else {
			subscribe();
		}
	}
	retryLink() {
		if (this.retryingLink) return;
		this.retireStartup();
		this.linkGeneration++;
		clearTimeout(this.linkTimer);
		this.linkTimer = undefined;
		this.cancelLinkHold?.();
		this.cancelLinkHold = undefined;
		this.linkEvictionAbort?.abort();
		this.linkEvictionAbort = undefined;
		this.stopLink?.();
		this.stopLink = undefined;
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
		return Boolean(this.target);
	}
	private createScheduler() {
		return new DocumentScheduler();
	}
	/** Shell speculation shares code only; access still owns every content/render lifetime. */
	warmCode() {
		if (this.destroyed) return;
		void this.loadCode().catch(() => {});
	}
	private loadCode(): Promise<Host> {
		if (!this.code) {
			const startedAt = performance.now();
			recordColdStart('buyer-viewer-code-start');
			const code = import('../components/BuyerDocument.svelte')
				.then((module) => {
					if (!this.destroyed) recordColdStart('buyer-viewer-code-ready', startedAt);
					return module.default;
				})
				.catch((error) => {
					if (this.code === code) this.code = undefined;
					throw error;
				});
			this.code = code;
		}
		return this.code;
	}
	private loadTemplate(
		templateVersionId: Id<'templateVersions'>,
		signal: AbortSignal
	): Promise<BuyerTemplateContent> {
		signal.throwIfAborted();
		const state = this.viewState;
		if (
			!this.allowed ||
			this.destroyed ||
			this.linkRejected ||
			state?.kind !== 'current' ||
			state.templateVersionId !== templateVersionId
		)
			return Promise.reject(new Error('Buyer access is required.'));
		const storage = (this.disk ??= new BuyerContentStorage());
		storage.demand();
		const cached = this.templates.version(templateVersionId)?.content;
		if (cached) return Promise.resolve(cached);
		const existing = this.templateReads.get(templateVersionId);
		if (existing) return existing;
		const generation = this.generation;
		const attempt = new ReadAttempt(15_000, signal);
		this.templateAttempts.add(attempt);
		const current = () =>
			this.allowed &&
			!this.destroyed &&
			!this.linkRejected &&
			generation === this.generation &&
			!attempt.signal.aborted &&
			this.viewState?.kind === 'current' &&
			this.viewState.templateVersionId === templateVersionId;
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
		const settledStartup = this.settledStartupContent;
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
					this.settledStartupContent = undefined;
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
							// Canonical intake is optional too: a malformed disk receipt must recover.
							return acceptTemplate(value);
						}
					: undefined,
				attempt.signal
			);
			attempt.signal.throwIfAborted();
			if (!current()) throw new Error('The buyer document read was retired.');
			// A streamed winner keeps the original losing authorized read and rejection precedence.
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
				// Verify the complete immutable definition, retaining matching streamed prose in place.
				const accepted = acceptTemplate(value);
				if (!fromDisk && (!usedSettledStartup || this.liveLinkObserved)) {
					if (this.rejectedDiskVersion === templateVersionId) this.rejectedDiskVersion = undefined;
					const wire = this.templateWires.get(accepted);
					if (wire) storage.put(templateVersionId, accepted, wire, current);
				}
				return accepted;
			})
			.catch((error) => {
				liveSettled = true;
				if (current()) {
					this.rejectedDiskVersion = templateVersionId;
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
			// The owned disk/recovery result settles this branch; a late stream cannot overrule it.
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
		// A streamed success must not remove the losing live read's deadline or cancellation owner.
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
			this.disk?.retire();
			this.disk = undefined;
			this.release();
			this.clearDocumentContent();
			this.templates.clear();
			this.sourceReceipts.clear();
			this.templateReads.clear();
			this.Host = undefined;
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
		if (!this.allowed || this.linkRejected || state?.kind !== 'current') return;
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
	attach(target: HTMLElement) {
		if (this.target && this.target !== target) this.release();
		this.target = target;
		this.scheduler.wake();
		if (this.allowed && !this.error) {
			this.beginOpening();
			this.start();
			this.present(this.generation, this.presentation);
		}
		return () => {
			if (this.target !== target) return;
			this.target = undefined;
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
			? Promise.resolve(this.content)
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
		const code = this.Host
			? Promise.resolve(this.Host)
			: this.loadCode()
					.then((Host) => {
						if (this.isCurrent(generation, lifetime)) {
							this.Host = Host;
						}
					})
					.catch(() => {
						if (this.isCurrent(generation, lifetime)) this.fail(generation, 'code');
					});
		void Promise.all([content, code])
			.then(() => {
				if (!this.isCurrent(generation, lifetime) || this.error || !this.content || !this.Host)
					return;
				// Header/Help gate the host; profiling and renderer slices retain their own scheduler.
				this.mountReady = true;
				recordColdStart('buyer-workspace-admitted', startedAt);
			})
			.catch(() => {
				if (this.isCurrent(generation, lifetime)) this.fail(generation, 'construction');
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
					// Eviction is optional; delivered live rejection still retires an assisted receipt.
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
		if (this.viewState?.kind === 'current' && !this.linkRejected) applyState(this.viewState);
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
		// A completed attempt has no timer. Layout invalidation needs a new bounded attempt,
		// even if another success notification is still waiting for its paint opportunity.
		if (outcome === 'pending' && !this.opening && this.foreground) this.beginOpening();
		if (outcome === 'error') return this.fail(generation, 'preparation');
		if (outcome !== 'success') return;
		const attempt = this.opening;
		const target = this.target;
		if (!attempt || !target) return;
		void afterPaint(attempt.signal)
			.then(() => {
				if (
					this.opening !== attempt ||
					this.presentationRevision !== revision ||
					this.target !== target ||
					!target.isConnected ||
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
			.catch(() => {}); // Only this attempt's owned paint cancellation rejects.
	}
	fail(generation: number, stage: FailureStage) {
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
		const compatible =
			this.mountReady && this.content && this.Host && this.failureStage === 'opening';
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
			this.Host = undefined;
		}
		this.scheduler.destroy();
		this.scheduler = this.createScheduler();
	}
	destroy() {
		this.help.destroy();
		this.destroyed = true;
		this.linkGeneration++;
		clearTimeout(this.linkTimer);
		this.linkTimer = undefined;
		this.cancelLinkHold?.();
		this.cancelLinkHold = undefined;
		this.linkEvictionAbort?.abort();
		this.linkEvictionAbort = undefined;
		this.retryingLink = false;
		this.stopLink?.();
		this.stopLink = undefined;
		this.stateListeners.clear();
		this.code = undefined;
		this.allowed = false;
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
		this.Host = undefined;
		this.target = undefined;
	}
}

export const setBuyerContract = (contract: BuyerContract) => setContext(key, contract);
export const getBuyerContract = () => getContext<BuyerContract>(key);
