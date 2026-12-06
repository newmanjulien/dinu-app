import { detailMatches } from '$lib/data/template-storage';
import type { TemplateAudience } from '../model';
import { queryOnce, type SnapshotClient } from '../../data/query-once';
import { ReadAttempt } from '$lib/data/attempt';
import { lookupStorage } from '$lib/data/storage-lookup';
import {
	hasCachedQueryError,
	holdRetryFeedback,
	logReadError,
	waitForQueryEviction
} from '$lib/data/convex-read-retry';
import { releaseStartupRouteReads } from '$lib/data/startup/route-reads';
import { getContext, setContext, untrack } from 'svelte';
import type { ConvexClient } from 'convex/browser';
import type { FunctionReturnType } from 'convex/server';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import type { SessionEditor } from '../../workspace/state/viewer-session.svelte';
import { immutable, type DeepReadonly } from '../../utils/immutable';
import type {
	AuthoringController,
	AuthoringRecovery,
	AuthoringSource
} from './authoring-controller.svelte';
import {
	convexSaveTransport,
	type Operation,
	type SaveResult,
	type SaveTransport
} from '../save-transport';
import {
	itemStructure,
	type AuthoringWatermark,
	type TemplateContentSnapshot,
	type AuthoringSourceIdentity,
	type StructureSnapshot
} from '../structure';
import type { SourceTarget } from '../model';
import type { TemplateItemRecord } from '../structure';
import { templateCopy } from '../template-copy';
import { equalItemStructure } from '../structure-codec';
import type { TemplateSource, TemplateSourceReadStatus } from './template-source.svelte';
import type { AnnotationAdmission, AuthoringSelectionRequest } from '../authoring-selection';
import type { TemplateStructureReceipt } from '$lib/data/startup/template';

type Confirmation = Extract<SaveResult, { status: 'saved' | 'deleted' }>;
type Submission = {
	operation: DeepReadonly<Operation>;
	recovery: DeepReadonly<AuthoringRecovery>;
	templateSourceFingerprint: string;
	templateSourceId: Id<'templateSources'> | null;
	authoringGeneration: number;
	phase: 'saving' | 'uncertain' | 'recovery' | 'confirmed';
	message: string;
	confirmation?: DeepReadonly<Confirmation>;
	learnedTargetId?: string;
	recoveryWitness?: {
		watermark: AuthoringWatermark & AuthoringSourceIdentity;
	} & ({ kind: 'conflict'; itemId: string; minimumContentRevision: number } | { kind: 'missing' });
	structureAccepted: boolean;
	detailAccepted: boolean;
};
const unavailable: AuthoringSource = {
	document: null,
	geometry: null,
	items: null,
	available: false,
	itemsCurrent: false,
	lookup: () => null
};
const watermarkAtLeast = (value: AuthoringWatermark, other: AuthoringWatermark) =>
	value.templateSourceFingerprint === other.templateSourceFingerprint &&
	value.authoringGeneration >= other.authoringGeneration;
const sameSource = (a: AuthoringSourceIdentity, b: AuthoringSourceIdentity) =>
	a.templateSourceId === b.templateSourceId &&
	a.templateSourceFingerprint === b.templateSourceFingerprint;
const PRELOAD_ITEMS = 64;
const PRELOAD_BYTES = 4 * 1024 * 1024;
const RECENT_ITEMS = 8;
type DetailRead = {
	release?: () => void;
	snapshot?: TemplateContentSnapshot;
	error?: string;
	awaiting: boolean;
	observed: boolean;
	token?: object;
	bytes: number;
};
type RetryOutcome = 'pending' | 'accepted' | 'unavailable' | 'failed' | 'retired';
type RetryDetail = {
	selected: boolean;
	draft: boolean;
	recovery: boolean;
	outcome: RetryOutcome;
	token?: object;
	deadline?: number;
	timer?: ReturnType<typeof setTimeout>;
};
type ReadRetry = {
	identity: object;
	generation: number;
	startedAt: number;
	source?: AuthoringSourceIdentity;
	sourceDispatched: boolean;
	sourceToken?: object;
	sourceOutcome: RetryOutcome;
	structureToken?: ReadAttempt;
	structureOutcome: RetryOutcome;
	details: Map<string, RetryDetail>;
	dispatching: boolean;
	settled: boolean;
	cancelFeedback?: () => void;
};

/** Membership lifetime. Read demand is independent of drafts and mounted authoring. */
export class TemplateAuthoringSession {
	private opened = false;
	private detailQueue = new Map<string, object>();
	private flushQueued = false;
	private releaseSource?: () => void;
	private readonly sourceRead: TemplateSource;
	get templateSource() {
		return this.sourceRead.read;
	}
	structure = $state.raw<StructureSnapshot | null>(null);
	structureError = $state('');
	structureRejected = $state(false);
	retryingReads = $state(false);
	private readRetry = $state.raw<ReadRetry>();
	private releaseRetryObserver?: () => void;
	readRetryStatus = $state.raw<
		Readonly<{
			identity: object;
			generation: number;
			source?: AuthoringSourceIdentity;
			outcome: RetryOutcome;
			sourceOutcome: RetryOutcome;
			structureOutcome: RetryOutcome;
			details: readonly Readonly<{ id: string; outcome: RetryOutcome }>[];
		}>
	>();
	private structureLoading = $state(false);
	private structureRetryPending = false;
	private structureRetryStartedAt?: number;
	private structureTerminal = false;
	private structureObserved = false;
	private structureReady = $state(false);
	private structureWatermark?: AuthoringWatermark & AuthoringSourceIdentity;
	private storageEpoch = 0;
	private scheduledDetails = new Map<string, () => void>();
	private writtenDetails = new Map<string, TemplateContentSnapshot>();
	private details = new Map<string, DetailRead>();
	private detailVersion = $state(0);
	private projectedDetails: DeepReadonly<TemplateItemRecord[]> = [];
	private preloadTemplateSource: string | null = null;
	private recentIds: string[] = [];
	private openedAt = new Map<string, number>();
	private nearbyIds: readonly string[] = [];
	private memberIds: string[] = [];
	private ranking: string[] = [];
	private rankingDirty = true;
	private failedPreloads = new Set<string>();
	private rejectedDetails = new Set<string>();
	private nearbyReporter = $state.raw<((ids: readonly string[]) => void) | undefined>();
	private syncing = false;
	private releasingReads = false;
	private resync = false;
	private slot = $state.raw<Submission | null>(null);
	private frozen = $state(false);
	private available = $state(true);
	private suspended = $state(false);
	private disposed = $state(false);
	private source = $state.raw<(() => AuthoringSource) | null>(null);
	private get attached() {
		return this.source !== null;
	}
	private editor = $state.raw<AuthoringController | null>(null);
	// The controller outlives the route that first reads it, so its deriveds need a session-owned root.
	private releaseEditor?: () => void;
	private trackedEntry: object | null = null;
	private entrySource: AuthoringSourceIdentity | null = null;
	private selectedId = $state<string | null>(null);
	private requestedSelection = $state.raw<
		| (AuthoringSelectionRequest & {
				entry: object | null;
				target: SourceTarget;
		  })
		| null
	>(null);
	private structureRelease?: () => void;
	private structureToken?: ReadAttempt;
	private transport: SaveTransport;
	private attempt: object | null = null;
	private running: Promise<void> | null = null;
	private generation = 0;
	private transportGeneration = $state(0);
	private unregister?: () => void;
	private leaveWaiters = new Set<() => void>();
	completion = $state.raw<{ kind: 'saved' | 'deleted' } | null>(null);
	constructor(
		private options: {
			client: SnapshotClient & Pick<ConvexClient, 'mutation'>;
			membershipId: Id<'memberships'>;
			companyId: Id<'companies'>;
			audience: TemplateAudience;
			templateSource: TemplateSource;
			registerEditor: (editor: SessionEditor) => () => void;
			onLiveStructure?: (structure: TemplateStructureReceipt | null, generation: number) => void;
			generation?: () => number;
			retireStartup?: () => void;
			authoringAdmitted?: () => boolean;
		}
	) {
		this.sourceRead = options.templateSource;
		this.transportGeneration = options.generation?.() ?? 0;
		this.transport = convexSaveTransport(options.client, options.membershipId, options.audience);
	}
	private get copy() {
		return templateCopy(this.options.audience);
	}
	start() {
		const owner = this;
		this.releaseRetryObserver = $effect.root(() => {
			$effect(() => {
				const action = this.readRetry;
				const status = this.templateSource.status;
				void this.templateSource.available;
				void this.templateSource.data;
				const generation = this.options.generation?.() ?? this.transportGeneration;
				untrack(() => {
					if (action && this.readRetry === action)
						this.observeRetrySource(action, status, generation);
					this.syncSubscriptions();
				});
			});
		});
		this.unregister = this.options.registerEditor({
			get pending() {
				return owner.pending;
			},
			prepareToLeave: () => this.prepareToLeave(),
			retry: () => {
				void this.retry();
			},
			suspend: () => {
				this.suspended = true;
				this.syncSubscriptions();
			},
			resume: () => {
				this.suspended = false;
				this.syncSubscriptions();
			},
			freeze: (frozen) => {
				this.frozen = frozen;
				this.syncSubscriptions();
			},
			discard: () => this.discard(),
			restartTransport: () => this.restartTransport()
		});
	}
	configure(available: boolean, frozen: boolean, transportGeneration: number) {
		untrack(() => {
			const lostAvailability = !available && this.available;
			this.available = available;
			this.frozen = frozen;
			if (!available || transportGeneration !== this.transportGeneration) this.retireReadRetry();
			if (lostAvailability) {
				this.storageEpoch++;
				for (const cancel of this.scheduledDetails.values()) cancel();
				this.scheduledDetails.clear();
				this.structure = null;
				for (const id of this.details.keys()) this.releaseDetail(id, true);
				this.writtenDetails.clear();
				this.sourceRead.storage?.clearTemplates(this.options.audience);
			}
			if (transportGeneration !== this.transportGeneration) {
				this.transportGeneration = transportGeneration;
				this.restartTransport();
			}
			this.syncSubscriptions();
		});
	}
	/**
	 * Open compact reads for the membership lifetime, independent of temporary UI/intent leases.
	 * Releasing an intent must not discard drafts or unsubscribe retained audience structures.
	 */
	retainReads() {
		return untrack(() => {
			this.opened = true;
			this.syncSubscriptions();
			return () => {};
		});
	}

	private Controller?: typeof AuthoringController;
	installController(Controller: typeof AuthoringController) {
		this.Controller = Controller;
	}
	get controller() {
		if (!this.editor) {
			const owner = this;
			const Controller = this.Controller;
			if (!Controller)
				throw new Error('Open the template editor before creating a template draft.');
			let editor!: AuthoringController;
			this.releaseEditor = $effect.root(() => {
				editor = new Controller(
					() => {
						this.trackEntrySource();
						return this.source?.() ?? unavailable;
					},
					{
						get available() {
							return owner.canSubmit;
						},
						get reason() {
							if (!owner.available) return owner.copy.unavailable;
							if (owner.frozen || owner.suspended) return 'Waiting for your account to be ready…';
							if (owner.slot?.phase === 'recovery')
								return 'Restore or discard the retained draft before saving another draft.';
							if (owner.slot)
								return 'Wait for the submitted save to finish before saving another draft.';
							return owner.structureError || owner.copy.refreshing;
						},
						submit: (operation, recovery) => this.submit(operation, recovery)
					},
					this.options.audience
				);
			});
			this.editor = editor;
		}
		return this.editor;
	}
	private trackEntrySource() {
		if (this.editor?.entry !== this.trackedEntry) {
			this.trackedEntry = this.editor?.entry ?? null;
			this.entrySource = this.structure;
		}
	}
	attach(source: () => AuthoringSource) {
		return untrack(() => {
			if (this.source !== source) this.resetPreloading();
			this.source = source;
			this.opened = true;
			this.syncSubscriptions();
			return () => {
				untrack(() => {
					if (this.source !== source) return;
					this.trackEntrySource();
					this.resetPreloading();
					this.source = null;
					this.requestedSelection = null;
					this.selectedId = this.editor?.draft?.persistedId ?? null;
					this.preloadTemplateSource = null;
					// Audience deactivation releases UI demand, never the owner's draft or save.
					this.syncSubscriptions();
				});
			};
		});
	}
	/** Retained dirty intent stays in its original owner; it never binds to a new source. */
	get entryMatchesSource() {
		const entry = this.editor?.entry;
		return (
			!entry ||
			entry !== this.trackedEntry ||
			Boolean(this.entrySource && this.structure && sameSource(this.entrySource, this.structure))
		);
	}

	get pending() {
		return Boolean(this.slot || this.editor?.hasUnsavedWork);
	}
	get hydratedDetails(): DeepReadonly<TemplateItemRecord[]> {
		const records: DeepReadonly<TemplateItemRecord>[] = [];
		if (this.selectedId) {
			const detail = this.detail(this.selectedId);
			if (detail) records.push(detail);
		}
		const result = this.slot?.confirmation;
		if (result?.status === 'saved' && !records.some((record) => record._id === result.item._id)) {
			const detail = this.detail(result.item._id);
			if (detail) records.push(detail);
		}
		if (
			records.length !== this.projectedDetails.length ||
			records.some((record, index) => record !== this.projectedDetails[index])
		)
			this.projectedDetails = records;
		return this.projectedDetails;
	}
	get canSubmit() {
		this.trackEntrySource();
		const source = this.source?.();
		const id = this.editor?.draft?.persistedId;
		return (
			this.attached &&
			this.available &&
			!this.frozen &&
			!this.suspended &&
			!this.slot &&
			this.current &&
			this.entryMatchesSource &&
			Boolean(source?.available && source.itemsCurrent && source.editingAvailable !== false) &&
			(!id || Boolean(this.authoritativeDetail(id, this.observedDetail(id))))
		);
	}
	get coherent() {
		return Boolean(this.structure?.ready && this.sourceRead.matchesEnvelope(this.structure));
	}
	private get readScopeCurrent() {
		return (
			!this.disposed &&
			this.available &&
			!this.suspended &&
			(this.options.generation?.() ?? this.transportGeneration) === this.transportGeneration
		);
	}
	private sourceMatchesStructure(status = this.templateSource.status) {
		const base = this.structure;
		return Boolean(
			base?.ready &&
			status?.generation === this.transportGeneration &&
			status.source !== undefined &&
			(status.source === null
				? base.templateSourceId === null && base.templateSourceFingerprint === ''
				: status.source.id === base.templateSourceId &&
					status.source.fingerprint === base.templateSourceFingerprint)
		);
	}
	private get detailScopeCurrent() {
		return Boolean(
			this.readScopeCurrent &&
			this.templateSource.available &&
			this.coherent &&
			this.sourceMatchesStructure() &&
			!this.structureRejected &&
			!this.templateSource.rejected &&
			(!this.templateSource.data ||
				this.templateSource.data.templateSourceFingerprint ===
					this.structure?.templateSourceFingerprint)
		);
	}
	private get scopedRetryStatus() {
		const status = this.readRetryStatus;
		return this.readScopeCurrent &&
			status?.generation === this.transportGeneration &&
			status.source &&
			this.structure?.ready &&
			sameSource(status.source, this.structure)
			? status
			: undefined;
	}
	private get requiredReadsCurrent() {
		const source = this.templateSource.status;
		if (!this.sourceMatchesStructure(source) || this.templateSource.error) return false;
		if (source?.outcome === 'failed') return false;
		if (source?.outcome === 'retired' && !this.templateSource.data) return false;
		if (
			source?.outcome === 'accepted' &&
			source.acceptedFingerprint !== this.structure?.templateSourceFingerprint
		)
			return false;
		// Initial exact cache/stream bytes still use independent live/render admission.
		// A forced refresh needs its own positive live or explicit-empty receipt.
		if (
			source?.request &&
			source.outcome !== 'retired' &&
			!(
				(source.outcome === 'accepted' &&
					source.provenance === 'live' &&
					source.acceptedFingerprint === this.structure?.templateSourceFingerprint) ||
				(source.outcome === 'empty' && source.source === null)
			)
		)
			return false;
		const retry = this.scopedRetryStatus;
		if (!retry || retry.identity !== this.readRetry?.identity) return true;
		return (
			!(
				source?.request === retry.identity &&
				(retry.sourceOutcome === 'pending' || retry.sourceOutcome === 'failed')
			) &&
			retry.structureOutcome !== 'pending' &&
			retry.structureOutcome !== 'failed'
		);
	}

	get current() {
		return Boolean(
			(this.options.authoringAdmitted?.() ?? true) &&
			this.detailScopeCurrent &&
			this.requiredReadsCurrent &&
			this.structureReady &&
			!this.structureLoading &&
			!this.structureError
		);
	}
	private retryDetailError(id: string) {
		const member = this.scopedRetryStatus?.details.find((member) => member.id === id);
		if (member?.outcome !== 'failed' || !this.pinnedIds().has(id)) return '';
		const snapshot = this.observedDetail(id);
		return snapshot?.status === 'present' &&
			snapshot.item._id === id &&
			this.structure &&
			detailMatches(this.structure, snapshot)
			? ''
			: this.copy.loadFailed;
	}
	get detailError() {
		void this.detailVersion;
		for (const id of this.pinnedIds()) {
			const error = this.details.get(id)?.error || this.retryDetailError(id);
			if (error) return error;
		}
		return '';
	}
	get phase() {
		return this.slot?.phase;
	}
	get message() {
		if (
			this.slot?.phase === 'recovery' &&
			this.structure?.ready &&
			!sameSource(this.slot, this.structure)
		)
			return 'The template source changed. Your submitted draft is retained for its original template.';
		return this.slot?.message || this.structureError || this.detailError;
	}
	get status() {
		switch (this.slot?.phase) {
			case 'saving':
				return this.copy.saving;
			case 'confirmed':
				return this.structureError || this.detailError ? this.copy.savedRefresh : this.copy.saved;
			case 'uncertain':
				return this.copy.confirmationNeeded;
			case 'recovery':
				return this.copy.draftNeedsAttention;
			default:
				return null;
		}
	}
	get needsAttention() {
		return (
			Boolean(this.editor?.hasUnsavedWork) ||
			this.slot?.phase === 'uncertain' ||
			this.slot?.phase === 'recovery' ||
			(this.slot?.phase === 'confirmed' && Boolean(this.structureError || this.detailError))
		);
	}
	get hasPanel() {
		return Boolean(this.editor?.entry || this.pendingPanel);
	}
	get pendingPanel() {
		const request = this.requestedSelection;
		if (request?.status !== 'pending') return null;
		void this.detailVersion;
		return {
			...request,
			error: this.details.get(request.itemId)?.error || this.retryDetailError(request.itemId),
			body: this.readDetail(request.itemId)
		};
	}
	get selectionRequest(): AuthoringSelectionRequest | null {
		const request = this.requestedSelection;
		if (!request) return null;
		const { token, itemId, annotationId, status } = request;
		return { token, itemId, annotationId, status };
	}
	get pendingRenderKey() {
		const slot = this.slot;
		const operation = slot?.operation;
		return slot &&
			slot.phase !== 'recovery' &&
			slot.phase !== 'confirmed' &&
			operation?.kind === 'save'
			? operation.request.id
				? this.structure?.items.find((item) => item._id === operation.request.id)?.renderKey
				: operation.request.operationId
			: undefined;
	}
	get projectedStructure(): StructureSnapshot | null {
		const base = this.structure,
			slot = this.slot;
		if (!base?.ready || !slot || slot.phase === 'recovery' || !sameSource(slot, base)) return base;
		const response = slot.confirmation;
		if (response && slot.structureAccepted) return base;
		const operation = slot.operation;
		const id =
			response?.status === 'saved'
				? response.item._id
				: operation.kind === 'save'
					? (operation.request.id ??
						base.items.find((item) => item.renderKey === operation.request.operationId)?._id)
					: operation.id;
		if (operation.kind === 'delete')
			return { ...base, items: base.items.filter((item) => item._id !== id) };
		const old = base.items.find((item) => item._id === id);
		const record =
			response?.status === 'saved'
				? response.item
				: {
						...operation.request.item,
						_id: (id ?? `pending:${operation.request.operationId}`) as Id<'playbookItems'>,
						_creationTime: old?._creationTime ?? 0,
						companyId: this.options.companyId,
						contentRevision: operation.request.expectedContentRevision + 1,
						renderKey: old?.renderKey ?? operation.request.operationId
					};
		const projected = this.projectItemStructure(record, record.renderKey);
		return {
			...base,
			items: old
				? base.items.map((item) => (item._id === id ? projected : item))
				: [...base.items, projected]
		};
	}
	private projectItemStructure(item: DeepReadonly<TemplateItemRecord>, renderKey?: string) {
		return {
			...itemStructure(item, renderKey),
			companyId: this.options.companyId
		};
	}
	/** Read eligibility is independent of renderer/selection readiness. */
	configurePreloading(templateSourceFingerprint: string | null) {
		if (this.preloadTemplateSource === templateSourceFingerprint) return;
		this.preloadTemplateSource = templateSourceFingerprint;
		this.resetPreloading();
		this.syncSubscriptions();
	}
	get itemPreload() {
		return this.nearbyReporter;
	}
	private get canPreload() {
		return Boolean(
			!this.disposed &&
			this.attached &&
			this.available &&
			!this.suspended &&
			!this.frozen &&
			this.current &&
			this.preloadTemplateSource &&
			this.preloadTemplateSource === this.structure?.templateSourceFingerprint
		);
	}
	private observedDetail(id: string) {
		void this.detailVersion;
		const entry = this.details.get(id);
		const value = entry?.error || !entry?.observed ? undefined : entry.snapshot;
		return value?.status === 'present' && value.item.audience === this.options.audience
			? value
			: undefined;
	}
	private authoritativeDetail(id: string, value: TemplateContentSnapshot | undefined) {
		const base = this.structure;
		if (!this.current || !base?.ready || !value?.ready || !sameSource(value, base)) return;
		const head = base.items.find((item) => item._id === id);
		if (
			value.status === 'present' &&
			head &&
			head._id === value.item._id &&
			head.companyId === value.item.companyId &&
			head._creationTime === value.item._creationTime &&
			head.contentRevision === value.item.contentRevision &&
			head.renderKey === value.item.renderKey
		)
			return value;
	}
	/** Exact-head retained reading never enters the editable/recovery projection. */
	readDetail(id: string): DeepReadonly<TemplateItemRecord> | null {
		void this.detailVersion;
		const value = this.details.get(id)?.snapshot,
			base = this.structure;
		return this.detailScopeCurrent &&
			!this.slot &&
			base &&
			value &&
			detailMatches(base, value) &&
			value.status === 'present' &&
			value.item.audience === this.options.audience &&
			value.item._id === id
			? value.item
			: null;
	}

	detail(id: string): DeepReadonly<TemplateItemRecord> | null {
		const ordinary = this.authoritativeDetail(id, this.observedDetail(id));
		if (ordinary) return ordinary.item;
		const slot = this.slot,
			result = slot?.confirmation;
		if (
			this.current &&
			this.structure &&
			slot &&
			sameSource(slot, this.structure) &&
			result?.status === 'saved' &&
			result.item._id === id &&
			!slot.detailAccepted
		)
			return result.item;
		return null;
	}
	detailStatus(id: string): 'present' | 'missing' | 'loading' {
		if (this.current && !this.structure!.items.some((item) => item._id === id)) return 'missing';
		return this.authoritativeDetail(id, this.observedDetail(id)) ? 'present' : 'loading';
	}
	acceptSource() {
		this.trackEntrySource();
		const editorId = this.editor?.draft?.persistedId,
			selectedId = this.selectedId,
			request = this.requestedSelection;
		if (this.entryMatchesSource) this.editor?.accept();
		if (this.requestedSelection && this.editor?.entry !== this.requestedSelection.entry) {
			this.requestedSelection = null;
			this.selectedId = this.editor?.draft?.persistedId ?? null;
		}
		const resolved = this.openRequestedSelection();
		if (!this.editor?.entry && !this.requestedSelection && this.selectedId) {
			this.selectedId = null;
		}
		if (
			resolved ||
			request !== this.requestedSelection ||
			selectedId !== this.selectedId ||
			editorId !== this.editor?.draft?.persistedId
		)
			this.syncSubscriptions();
	}
	private rememberOpen(itemId: string) {
		this.openedAt.set(itemId, Date.now());
		if (this.recentIds[0] === itemId) return;
		this.recentIds = [itemId, ...this.recentIds.filter((id) => id !== itemId)].slice(
			0,
			RECENT_ITEMS
		);
		for (const id of this.openedAt.keys())
			if (!this.recentIds.includes(id)) this.openedAt.delete(id);
	}
	select(itemId: string, annotationId: string): AnnotationAdmission {
		if (!this.detailScopeCurrent || !this.structure?.ready || itemId.startsWith('pending:'))
			return { status: 'rejected' };
		const head = this.structure?.items.find((item) => item._id === itemId);
		if (!head) return { status: 'rejected' };
		if (
			this.slot &&
			this.pendingRenderKey === this.structure?.items.find((item) => item._id === itemId)?.renderKey
		)
			return { status: 'rejected' };
		const decision = this.controller.assess({ kind: 'switch-item', itemId });
		if (decision.kind !== 'allowed') {
			this.controller.reportBlocked(decision.message);
			return { status: 'rejected' };
		}
		this.selectedId = itemId;
		this.rememberOpen(itemId);
		this.writtenDetails.delete(itemId);
		this.scheduleDetail(itemId);
		if (this.details.get(itemId)?.error) this.releaseDetail(itemId, true);
		const token = {};
		this.requestedSelection = {
			token,
			itemId,
			annotationId,
			status: 'pending',
			target: head.trigger.target,
			entry: this.controller.entry
		};
		this.openRequestedSelection();
		this.syncSubscriptions();
		return { status: 'accepted', token };
	}
	cancelSelection() {
		if (this.requestedSelection?.status !== 'pending') return false;
		this.requestedSelection = null;
		this.selectedId = this.editor?.draft?.persistedId ?? null;
		this.syncSubscriptions();
		return true;
	}
	private openRequestedSelection() {
		const request = this.requestedSelection;
		if (!request || request.status !== 'pending' || !this.attached || !this.source?.().available)
			return false;
		const status = this.detailStatus(request.itemId);
		if (status === 'loading') return false;
		if (
			status === 'missing' ||
			!this.controller.requestItemSwitch(request.itemId, request.annotationId)
		) {
			this.requestedSelection = null;
			this.selectedId = this.controller.draft?.persistedId ?? null;
			return true;
		}
		this.requestedSelection = { ...request, status: 'opened', entry: this.controller.entry };
		return true;
	}
	private submit(operation: DeepReadonly<Operation>, recovery: AuthoringRecovery) {
		if (!this.canSubmit || !this.structure) return false;
		this.completion = null;
		this.slot = {
			operation: immutable(operation),
			recovery: immutable(recovery),
			templateSourceFingerprint: this.structure.templateSourceFingerprint,
			templateSourceId: this.structure.templateSourceId,
			authoringGeneration: this.structure.authoringGeneration,
			phase: 'saving' as const,
			message: '',
			structureAccepted: false,
			detailAccepted: false
		};
		this.syncSubscriptions();
		void this.send();
		return true;
	}
	async retry() {
		if (this.slot?.phase !== 'uncertain' || !this.available || this.suspended) return;
		this.slot = { ...this.slot, phase: 'saving', message: '' };
		await this.send();
	}
	private async send() {
		const slot = this.slot;
		if (!slot || this.running || slot.phase !== 'saving') return;
		const attempt = (this.attempt = {}),
			generation = this.generation;
		const work = (async () => {
			try {
				const result = await this.transport(slot.operation);
				if (
					this.disposed ||
					generation !== this.generation ||
					attempt !== this.attempt ||
					!this.slot
				)
					return;
				if (result.status === 'saved' || result.status === 'deleted') {
					this.slot = {
						...this.slot,
						templateSourceFingerprint: result.templateSourceFingerprint,
						templateSourceId: result.templateSourceId,
						phase: 'confirmed',
						confirmation: immutable(result),
						message: ''
					};
					if (result.status === 'saved') this.acceptSavedDetail(result);
					this.completion = { kind: result.status };
					this.syncSubscriptions();
					this.reconcile();
				} else {
					this.slot = {
						...this.slot,
						...(result.status === 'conflict' || result.status === 'missing'
							? {
									recoveryWitness: {
										...(result.status === 'conflict'
											? {
													kind: 'conflict' as const,
													itemId: result.item._id,
													minimumContentRevision: result.item.contentRevision
												}
											: { kind: 'missing' as const }),
										watermark: {
											templateSourceFingerprint: result.templateSourceFingerprint,
											templateSourceId: result.templateSourceId,
											authoringGeneration: result.authoringGeneration,
											structuralGeneration: result.structuralGeneration
										}
									}
								}
							: {}),
						phase: 'recovery',
						message:
							result.status === 'rejected'
								? result.message
								: result.status === 'conflict'
									? this.copy.submittedConflict
									: this.copy.submittedDeleted
					};
				}
				this.syncSubscriptions();
			} catch {
				if (generation !== this.generation || attempt !== this.attempt || !this.slot) return;
				this.slot = {
					...this.slot,
					phase: 'uncertain',
					message: 'The connection was interrupted. Retry to confirm the same operation.'
				};
			} finally {
				if (attempt === this.attempt) {
					this.attempt = null;
					this.running = null;
					this.settleLeave();
				}
			}
		})();
		this.running = work;
		await work;
	}
	private reconcile() {
		const slot = this.slot,
			result = slot?.confirmation,
			structure = this.structure;
		if (!slot || slot.phase !== 'confirmed' || !result || !structure?.ready || !this.current)
			return;
		if (!sameSource(structure, result)) {
			// A complete later source observation supersedes the old source, including absence.
			if (structure.authoringGeneration > result.authoringGeneration) this.slot = null;
			this.syncSubscriptions();
			this.settleLeave();
			return;
		}
		if (!watermarkAtLeast(structure, result)) return;
		const id =
			result.status === 'saved'
				? result.item._id
				: slot.operation.kind === 'delete'
					? slot.operation.id
					: undefined;
		const head = structure.items.find((item) => item._id === id);
		const structureAccepted =
			slot.structureAccepted ||
			(result.status === 'deleted'
				? !head
				: !head
					? structure.authoringGeneration > result.authoringGeneration
					: head.contentRevision >= result.item.contentRevision &&
						(head.contentRevision > result.item.contentRevision ||
							(head.renderKey === result.item.renderKey &&
								equalItemStructure(head, this.projectItemStructure(result.item)))));
		const detail = id ? this.authoritativeDetail(id, this.observedDetail(id)) : undefined;
		const detailAccepted =
			slot.detailAccepted ||
			(result.status === 'deleted' || !head
				? structureAccepted
				: Boolean(
						detail &&
						(detail.item.contentRevision > result.item.contentRevision ||
							(detail.item.contentRevision === result.item.contentRevision &&
								detail.item.lastOperation?.id === result.item.lastOperation?.id &&
								detail.item.lastOperation?.callerId === result.item.lastOperation?.callerId &&
								detail.item.currentRevisionId === result.item.currentRevisionId))
					));
		this.slot =
			structureAccepted && detailAccepted ? null : { ...slot, structureAccepted, detailAccepted };
		this.syncSubscriptions();
		this.settleLeave();
	}
	/** Learn identity without ever changing the immutable retry operation. */
	private submissionTarget(): string | undefined {
		const slot = this.slot;
		if (!slot) return;
		const operation = slot.operation;
		const id =
			slot.confirmation?.status === 'saved'
				? slot.confirmation.item._id
				: ((slot.recoveryWitness?.kind === 'conflict' ? slot.recoveryWitness.itemId : undefined) ??
					(operation.kind === 'delete' ? operation.id : operation.request.id) ??
					(this.structure?.ready && operation.kind === 'save'
						? this.structure.items.find((item) => item.renderKey === operation.request.operationId)
								?._id
						: undefined) ??
					slot.learnedTargetId);
		return id;
	}
	private pinnedIds() {
		const ids = new Set<string>();
		if (this.attached && this.selectedId) ids.add(this.selectedId);
		const editorId = this.editor?.draft?.persistedId;
		if (editorId) ids.add(editorId);
		const target = this.submissionTarget();
		if (target) ids.add(target);
		return ids;
	}
	private releaseDetail(id: string, discard = false) {
		const entry = this.details.get(id);
		if (!entry || (!discard && !entry.release && entry.snapshot)) return;
		const release = entry.release;
		entry.release = undefined;
		entry.token = undefined;
		entry.awaiting = false;
		this.detailQueue.delete(id);
		if (discard || !entry.snapshot) this.details.delete(id);
		if (this.pinnedIds().has(id)) this.detailVersion++;
		release?.();
	}
	private trimRetained() {
		const pins = this.pinnedIds();
		const optional = [...this.details].filter(([id]) => !pins.has(id));
		optional.sort(
			([a, av], [b, bv]) =>
				Number(Boolean(bv.release)) - Number(Boolean(av.release)) ||
				(this.ranking.indexOf(a) < 0 ? Infinity : this.ranking.indexOf(a)) -
					(this.ranking.indexOf(b) < 0 ? Infinity : this.ranking.indexOf(b))
		);
		let count = 0,
			bytes = 0;
		for (const [id, entry] of optional) {
			if (count >= PRELOAD_ITEMS || bytes + entry.bytes > PRELOAD_BYTES) {
				this.releaseDetail(id, true);
				continue;
			}
			count++;
			bytes += entry.bytes;
		}
	}

	private resetPreloading() {
		this.nearbyReporter = undefined;
		this.nearbyIds = [];
		this.ranking = [];
		this.rankingDirty = true;
		this.failedPreloads.clear();
		const pins = this.pinnedIds();
		for (const id of this.details.keys()) if (!pins.has(id)) this.releaseDetail(id);
	}
	private updateRanking() {
		if (!this.rankingDirty) return;
		this.rankingDirty = false;
		const members = this.memberIds;
		const current = new Set(members);
		// Only the viewer's eager pages justify optional live bodies. A selected item
		// and an in-flight save remain pinned independently of this admission list.
		const next = [...new Set(this.nearbyIds)].filter((id) => current.has(id));
		if (next.length === this.ranking.length && next.every((id, i) => id === this.ranking[i]))
			return;
		this.ranking = next;
		this.failedPreloads.clear();
	}
	private syncSubscriptions() {
		if (this.disposed) return;
		if (this.syncing || this.releasingReads) {
			this.resync = true;
			return;
		}
		this.syncing = true;
		try {
			do {
				this.resync = false;
				this.syncReads();
			} while (this.resync);
		} finally {
			this.syncing = false;
		}
	}
	private withdrawStructure(value: StructureSnapshot | null) {
		this.trackEntrySource();
		// Invalidate publication and detail owners before any cleanup can reenter.
		this.storageEpoch++;
		this.structure = value;
		this.structureReady = false;
		this.memberIds = [];
		this.rankingDirty = true;
		const cancellations = [...this.scheduledDetails.values()];
		this.scheduledDetails.clear();
		this.writtenDetails.clear();
		const releases = [...this.details.values()].map((entry) => {
			const release = entry.release;
			entry.release = undefined;
			entry.token = undefined;
			entry.awaiting = false;
			return release;
		});
		this.details.clear();
		this.detailQueue.clear();
		this.detailVersion++;
		for (const cancel of cancellations) cancel();
		for (const release of releases) release?.();
	}
	private acquireStructure() {
		if ((this.options.generation?.() ?? this.transportGeneration) !== this.transportGeneration)
			return;
		const isRetry = this.structureRetryPending;
		this.structureRetryPending = false;
		const startedAt = isRetry ? this.structureRetryStartedAt : undefined;
		this.structureRetryStartedAt = undefined;
		this.structureLoading = true;
		const generation = this.transportGeneration;
		const attempt = new ReadAttempt(15_000);
		let subscription: ReturnType<SnapshotClient['onUpdate']> | undefined;
		let cancelFeedback: (() => void) | undefined;
		let failed = false;
		let delivered = false;
		const owns = () =>
			!this.disposed &&
			this.available &&
			!this.suspended &&
			this.transportGeneration === generation &&
			(this.options.generation?.() ?? generation) === generation &&
			this.structureToken === attempt;
		const active = () => owns() && !failed && !attempt.signal.aborted;
		const releaseSubscription = () => {
			const handle = subscription;
			subscription = undefined;
			try {
				handle?.();
			} catch (cause) {
				logReadError('Template structure subscription cleanup failed.', cause);
			}
		};
		const clearFeedback = () => {
			const cancel = cancelFeedback;
			cancelFeedback = undefined;
			cancel?.();
		};
		const release = () => {
			this.settleRetryStructure(attempt, 'retired');
			if (this.structureToken === attempt) this.structureToken = undefined;
			if (this.structureRelease === release) this.structureRelease = undefined;
			attempt.signal.removeEventListener('abort', abort);
			attempt.abort();
			clearFeedback();
			releaseSubscription();
		};
		const failTransport = (cause?: unknown) => {
			if (!owns() || failed) return;
			failed = true;
			this.structureTerminal = true;
			this.structureLoading = false;
			this.settleRetryStructure(attempt, 'failed');
			this.structureError = this.copy.refreshFailed;
			logReadError('Template structure acquisition failed.', cause);
			release();
			this.syncSubscriptions();
			this.settleLeave();
		};
		const abort = () => {
			if (attempt.abortOutcome?.kind === 'timeout') failTransport(attempt.signal.reason);
		};
		// Install ownership before eviction or SDK code can synchronously deliver.
		this.structureToken = attempt;
		this.structureRelease = release;
		if (isRetry && this.readRetry && this.ownsReadRetry(this.readRetry))
			this.readRetry.structureToken = attempt;
		attempt.signal.addEventListener('abort', abort, { once: true });
		const accept = (value: StructureSnapshot) => {
			if (!active() || value === undefined) return;
			// A missing pointer can validly report generation zero; stale ready
			// deliveries cannot publish a receipt or settle first acquisition.
			if (
				this.structureWatermark &&
				value.ready &&
				sameSource(value, this.structureWatermark) &&
				value.authoringGeneration < this.structureWatermark.authoringGeneration
			)
				return;
			// Capture an unobserved entry against the old structure before replacement.
			this.trackEntrySource();
			this.settleRetryStructure(attempt, value.ready ? 'accepted' : 'unavailable', value);
			delivered = true;
			attempt.complete();
			clearFeedback();
			this.structureObserved = true;
			this.structureReady = value.ready;
			if (!value.ready) {
				this.structureWatermark = undefined;
				this.withdrawStructure(immutable(value));
				this.sourceRead.observeEnvelope(value);
				if (!active()) return;
				this.structureLoading = false;
				this.structureError = '';
				this.structureRejected = false;
				this.options.onLiveStructure?.(value, generation);
				if (!active()) return;
				this.syncSubscriptions();
				this.settleLeave();
				return;
			}
			const members = value.items.map((item) => item._id as string);
			if (
				members.length !== this.memberIds.length ||
				members.some((id, i) => id !== this.memberIds[i])
			) {
				this.memberIds = members;
				this.rankingDirty = true;
			}
			const previousSource = this.structure ?? this.structureWatermark;
			if (previousSource && !sameSource(previousSource, value)) {
				this.storageEpoch++;
				this.writtenDetails.clear();
				this.recentIds = [];
				this.openedAt.clear();
				this.rejectedDetails.clear();
				for (const id of this.details.keys()) this.releaseDetail(id, true);
				this.requestedSelection = null;
				if (!this.editor?.hasUnsavedWork) this.editor?.discard();
				this.selectedId = this.editor?.draft?.persistedId ?? null;
			}
			const previous = this.structure;
			this.structureObserved = true;
			this.structure = immutable(value);
			this.structureWatermark = {
				templateSourceId: value.templateSourceId,
				templateSourceFingerprint: value.templateSourceFingerprint,
				authoringGeneration: value.authoringGeneration,
				structuralGeneration: value.structuralGeneration
			};
			this.sourceRead.observeEnvelope(this.structure);
			if (!active()) return;
			for (const [id, entry] of this.details) {
				const before = previous?.items.find((item) => item._id === id);
				const head = value.items.find((item) => item._id === id);
				const saved = this.slot?.confirmation;
				const awaitingSaveHead =
					saved?.status === 'saved' &&
					saved.item._id === id &&
					entry.snapshot?.status === 'present' &&
					entry.snapshot.item.contentRevision === saved.item.contentRevision &&
					head &&
					head.contentRevision < saved.item.contentRevision;
				if (
					!awaitingSaveHead &&
					((entry.snapshot && !detailMatches(this.structure, entry.snapshot)) ||
						(entry.awaiting && before?.contentRevision !== head?.contentRevision))
				)
					this.releaseDetail(id, true);
			}
			this.detailVersion++;
			this.structureError = '';
			this.structureRejected = false;
			this.structureLoading = false;
			this.options.onLiveStructure?.(value, generation);
			if (!active()) return;
			this.syncSubscriptions();
			this.reconcile();
		};
		const fail = (cause?: unknown) => {
			if (!active()) return;
			failed = true;
			attempt.complete();
			this.structureTerminal = true;
			this.settleRetryStructure(attempt, 'failed');
			clearFeedback();
			try {
				this.structureRejected = true;
				this.withdrawStructure(null);
				this.sourceRead.retireStartup();
				if (!owns()) return;
				this.options.onLiveStructure?.(null, generation);
				logReadError('Template structure query failed.', cause);
				if (!owns()) return;
				this.sourceRead.storage?.clearTemplates(this.options.audience);
				this.syncSubscriptions();
				if (!owns()) return;
				const cancel = holdRetryFeedback(startedAt, () => {
					if (!owns()) return;
					this.structureLoading = false;
					this.structureError = this.copy.refreshFailed;
					this.syncSubscriptions();
					this.settleLeave();
				});
				if (owns()) cancelFeedback = cancel;
				else cancel();
			} finally {
				// Delivered failure is semantic; this abort only retires SDK work.
				attempt.abort(cause, 'retired');
				releaseSubscription();
			}
		};
		const subscribe = () => {
			if (!active()) return;
			try {
				subscription = this.options.client.onUpdate(
					api.playbook.items.currentStructure,
					{ audience: this.options.audience },
					accept,
					fail
				);
				if (!active()) {
					// Synchronous failure/retirement may precede the returned handle.
					releaseSubscription();
					return;
				}
				if (!delivered) {
					const cached = subscription.getCurrentValue?.();
					if (cached !== undefined) accept(cached);
				}
			} catch (cause) {
				fail(cause);
			}
		};
		try {
			const args = { audience: this.options.audience };
			if (isRetry) releaseStartupRouteReads();
			if (!active()) return;
			if (
				isRetry &&
				hasCachedQueryError(this.options.client, api.playbook.items.currentStructure, args)
			) {
				void waitForQueryEviction(
					this.options.client,
					api.playbook.items.currentStructure,
					args,
					attempt.signal
				).then(subscribe, failTransport);
			} else {
				subscribe();
			}
		} catch (cause) {
			failTransport(cause);
		}
	}
	private syncReads() {
		const needed = this.readScopeCurrent && (this.opened || Boolean(this.slot));
		if (!needed) {
			this.releaseSubscriptions();
			return;
		}
		this.releaseSource ??= this.sourceRead.retain(false);
		if (!this.structureRelease && !this.structureTerminal) this.acquireStructure();
		this.syncRetryDetails();
		const pins = new Set(
			[...this.pinnedIds()].filter((id) => this.detailScopeCurrent && this.memberIds.includes(id))
		);
		const target = this.submissionTarget();
		if (this.slot && target && target !== this.slot.learnedTargetId)
			this.slot = { ...this.slot, learnedTargetId: target };
		const eligible = this.canPreload;
		if (!eligible) this.resetPreloading();
		else {
			if (!this.nearbyReporter) {
				const source = this.source,
					templateSource = this.preloadTemplateSource;
				const report = (ids: readonly string[]) => {
					if (
						this.nearbyReporter !== report ||
						this.source !== source ||
						this.preloadTemplateSource !== templateSource ||
						!this.canPreload
					)
						return;
					if (
						ids.length === this.nearbyIds.length &&
						ids.every((id, i) => id === this.nearbyIds[i])
					)
						return;
					this.nearbyIds = [...ids];
					this.rankingDirty = true;
					this.syncSubscriptions();
				};
				this.nearbyReporter = report;
			}
			this.updateRanking();
		}
		const optional = new Set<string>();
		let bytes = 0;
		if (eligible) {
			for (let i = 0; i < this.ranking.length; i++) {
				const id = this.ranking[i];
				if (pins.has(id) || this.failedPreloads.has(id)) continue;
				const entry = this.details.get(id);
				if (entry?.error) {
					this.failedPreloads.add(id);
					continue;
				}
				if (bytes + (entry?.bytes ?? 0) > PRELOAD_BYTES) {
					this.failedPreloads.add(id);
					continue;
				}
				optional.add(id);
				bytes += entry?.bytes ?? 0;
				if (optional.size === PRELOAD_ITEMS) break;
			}
		}
		for (const id of this.details.keys())
			if (!pins.has(id) && !optional.has(id)) this.releaseDetail(id);
		// Foreground dispatch is independent of the optional first-result pump.
		for (const id of pins) this.subscribeDetail(id);
		for (const id of optional) this.subscribeDetail(id);
		this.trimRetained();
	}
	private acceptSavedDetail(result: Extract<Confirmation, { status: 'saved' }>) {
		const id = result.item._id;
		this.releaseDetail(id, true);
		const snapshot = immutable({
			ready: true as const,
			status: 'present' as const,
			templateSourceId: result.templateSourceId,
			templateSourceFingerprint: result.templateSourceFingerprint,
			item: result.item
		});
		this.details.set(id, {
			awaiting: false,
			observed: true,
			snapshot,
			bytes: new TextEncoder().encode(JSON.stringify(result.item)).byteLength
		});
		this.failedPreloads.delete(id);
		this.rejectedDetails.delete(id);
		this.detailVersion++;
		this.scheduleDetail(id);
	}
	private subscribeDetail(id: string) {
		let entry = this.details.get(id);
		if (entry?.release || entry?.error) return;
		const saved = this.slot?.confirmation;
		if (
			saved?.status === 'saved' &&
			saved.item._id === id &&
			entry?.snapshot?.status === 'present' &&
			entry.snapshot.item.contentRevision === saved.item.contentRevision
		)
			return;
		if (
			entry?.observed &&
			entry.snapshot &&
			this.structure &&
			detailMatches(this.structure, entry.snapshot)
		)
			return;
		entry ??= { awaiting: true, observed: false, bytes: 0 };
		entry.awaiting = true;
		entry.observed = false;
		const token = (entry.token = {});
		const action = this.readRetry;
		const member = action?.details.get(id);
		if (action && member?.outcome === 'pending' && this.ownsReadRetry(action)) member.token = token;
		this.details.set(id, entry);
		this.detailQueue.set(id, token);
		entry.release = () => {};
		if (this.flushQueued) return;
		this.flushQueued = true;
		queueMicrotask(() => {
			this.flushQueued = false;
			this.flushDetails();
		});
	}
	private flushDetails() {
		if (!this.detailScopeCurrent || !this.structure?.ready) return;
		const pins = this.pinnedIds();
		const queued = [...this.detailQueue].sort(
			([a], [b]) => Number(pins.has(b)) - Number(pins.has(a))
		);
		this.detailQueue.clear();
		for (let offset = 0; offset < queued.length; offset += PRELOAD_ITEMS)
			void this.readDetails(queued.slice(offset, offset + PRELOAD_ITEMS), this.structure);
	}
	private async readDetails(selected: [string, object][], base: StructureSnapshot) {
		if (!this.detailScopeCurrent || this.structure !== base) return;
		const attempt = new ReadAttempt(15_000);
		const generation = this.transportGeneration;
		const active = (id: string, token: object) => {
			const before = base.items.find((item) => item._id === id);
			const head = this.structure?.items.find((item) => item._id === id);
			return Boolean(
				this.detailScopeCurrent &&
				this.transportGeneration === generation &&
				this.structure &&
				sameSource(base, this.structure) &&
				this.details.get(id)?.token === token &&
				before &&
				head &&
				before.audience === this.options.audience &&
				head.audience === this.options.audience &&
				before.companyId === head.companyId &&
				before._creationTime === head._creationTime &&
				before.contentRevision === head.contentRevision &&
				before.renderKey === head.renderKey
			);
		};
		const abort = () => {
			if (attempt.abortOutcome?.kind !== 'timeout') return;
			for (const [id, token] of selected)
				if (active(id, token)) this.settleRetryDetail(id, token, 'failed');
		};
		attempt.signal.addEventListener('abort', abort, { once: true });
		for (const [id, token] of selected) {
			const entry = this.details.get(id);
			if (entry?.token !== token) continue;
			entry.release = () => {
				if (!selected.some(([other, key]) => active(other, key))) attempt.abort();
			};
		}
		const accept = (id: string, token: object, value: TemplateContentSnapshot) => {
			if (!active(id, token)) return;
			const action = this.readRetry;
			const member = action?.details.get(id);
			if (
				action &&
				member?.outcome === 'pending' &&
				member.token === token &&
				member.deadline !== undefined &&
				Date.now() >= member.deadline
			) {
				this.expireRetryDetail(action, id, member);
				return;
			}
			const entry = this.details.get(id)!;
			if (
				value.status !== 'present' ||
				value.item.audience !== this.options.audience ||
				value.item._id !== id ||
				!this.structure ||
				!detailMatches(this.structure, value)
			) {
				this.releaseDetail(id, true);
				return;
			}
			this.settleRetryDetail(id, token, 'accepted');
			entry.snapshot = immutable(value);
			entry.bytes = new TextEncoder().encode(JSON.stringify(value.item)).byteLength;
			entry.awaiting = false;
			entry.observed = true;
			entry.error = undefined;
			entry.release = undefined;
			entry.token = undefined;
			this.failedPreloads.delete(id);
			this.rejectedDetails.delete(id);
			this.scheduleDetail(id);
			if (this.pinnedIds().has(id)) this.detailVersion++;
		};
		try {
			const storage = this.sourceRead.storage;
			storage?.demand();
			const hinted = storage
				? selected.filter(
						([id, token]) =>
							!this.rejectedDetails.has(id) &&
							active(id, token) &&
							storage.hasTemplateDetail(this.options.audience, base, id)
					)
				: [];
			await lookupStorage(
				storage && hinted.length
					? async (signal) => {
							const eligible = hinted.filter(
								([id, token]) => !this.rejectedDetails.has(id) && active(id, token)
							);
							if (!eligible.length) return true;
							const values = await storage.readTemplateDetails(
								this.options.audience,
								base,
								eligible.map(([id]) => id),
								signal
							);
							if (signal.aborted) return true;
							for (const [id, token] of eligible) {
								const value = values.get(id);
								if (value && detailMatches(base, value)) accept(id, token, value);
							}
							return true;
						}
					: undefined,
				attempt.signal
			);
			attempt.signal.throwIfAborted();
			const missing = selected.filter(([id, token]) => active(id, token));
			if (missing.length) {
				const acceptResult = (
					result: FunctionReturnType<typeof api.playbook.items.batchContent>
				) => {
					const values = new Map(result.map(({ id, content }) => [id as string, content]));
					for (const [id, token] of missing) {
						const value = values.get(id);
						if (!active(id, token)) continue;
						if (!value) this.failDetail(id);
						else if (!value.ready || value.status === 'missing') {
							if (this.structure && sameSource(this.structure, value)) {
								this.settleRetryDetail(id, token, 'unavailable');
								this.failDetail(id);
							} else this.releaseDetail(id, true);
						} else accept(id, token, value);
					}
				};
				await queryOnce(
					this.options.client,
					api.playbook.items.batchContent,
					{
						audience: this.options.audience,
						ids: missing.map(([id]) => id as Id<'playbookItems'>)
					},
					attempt.signal,
					(delivery) => {
						if (attempt.signal.aborted) return;
						attempt.complete();
						if (delivery.kind === 'value') acceptResult(delivery.value);
						else
							for (const [id, token] of missing)
								if (active(id, token)) this.settleRetryDetail(id, token, 'failed');
					}
				);
			}
		} catch {
			for (const [id, token] of selected) if (active(id, token)) this.failDetail(id);
		} finally {
			attempt.signal.removeEventListener('abort', abort);
			attempt.complete();
			this.reconcile();
			this.openRequestedSelection();
			this.syncSubscriptions();
		}
	}
	private failDetail(id: string) {
		const entry = this.details.get(id);
		if (!entry) return;
		this.settleRetryDetail(id, entry.token, 'failed');
		entry.awaiting = false;
		entry.observed = false;
		entry.release = undefined;
		entry.token = undefined;
		entry.snapshot = undefined;
		entry.bytes = 0;
		this.rejectedDetails.add(id);
		if (this.structure)
			this.sourceRead.storage?.forgetTemplateDetail(this.options.audience, this.structure, id);
		if (this.pinnedIds().has(id)) {
			entry.error = this.copy.loadFailed;
			this.detailVersion++;
			this.settleLeave();
		} else {
			this.failedPreloads.add(id);
			this.details.delete(id);
		}
	}
	presented() {
		this.sourceRead.markPresented();
	}
	private scheduleDetail(id: string) {
		const storage = this.sourceRead.storage,
			base = this.structure,
			snapshot = this.details.get(id)?.snapshot;
		if (
			!this.detailScopeCurrent ||
			!storage ||
			!base?.ready ||
			!snapshot ||
			this.rejectedDetails.has(id) ||
			!this.recentIds.includes(id) ||
			snapshot.status !== 'present' ||
			snapshot.item.audience !== this.options.audience ||
			snapshot.item._id !== id ||
			!detailMatches(base, snapshot) ||
			this.writtenDetails.get(id) === snapshot
		)
			return;
		this.scheduledDetails.get(id)?.();
		const epoch = this.storageEpoch;
		const generation = this.transportGeneration;
		const valid = () =>
			this.detailScopeCurrent &&
			this.transportGeneration === generation &&
			epoch === this.storageEpoch &&
			this.structure === base &&
			this.details.get(id)?.snapshot === snapshot &&
			this.details.get(id)?.observed === true &&
			!this.rejectedDetails.has(id) &&
			this.recentIds.includes(id) &&
			snapshot.status === 'present' &&
			snapshot.item.audience === this.options.audience &&
			snapshot.item._id === id &&
			detailMatches(base, snapshot);
		this.scheduledDetails.set(
			id,
			this.sourceRead.scheduleStorage('detail:' + this.options.audience + ':' + id, () => {
				this.scheduledDetails.delete(id);
				if (!valid()) return;
				this.writtenDetails.set(id, snapshot);
				storage.writeTemplateDetail(
					this.options.audience,
					base,
					snapshot,
					this.openedAt.get(id) ?? Date.now(),
					valid
				);
			})
		);
	}

	/** Resolve both button readiness and execution against the same current authority. */
	private recoveryContext(): {
		slot: Submission;
		current: DeepReadonly<TemplateItemRecord> | null;
	} | null {
		if (
			!this.slot ||
			this.slot.phase !== 'recovery' ||
			!this.attached ||
			!this.current ||
			this.frozen ||
			!this.source?.().available
		)
			return null;
		const id = this.submissionTarget(),
			slot = this.slot,
			structure = this.structure!;
		if (!sameSource(slot, structure)) return null;
		const witness = slot.recoveryWitness;
		// A fallback server watermark cannot weaken the submission's observed timeline.
		for (const authority of witness ? [slot, witness.watermark] : [slot]) {
			if (sameSource(structure, authority)) {
				if (structure.authoringGeneration < authority.authoringGeneration) return null;
			} else if (structure.authoringGeneration <= authority.authoringGeneration) return null;
		}
		if (!id) return { slot, current: null };
		const detail = this.authoritativeDetail(id, this.observedDetail(id)),
			head = structure.items.find((item) => item._id === id);
		if (witness && sameSource(structure, witness.watermark)) {
			if (witness.kind === 'missing' && head) return null;
			if (
				witness.kind === 'conflict' &&
				!head &&
				structure.authoringGeneration <= witness.watermark.authoringGeneration
			)
				return null;
		}
		if (!head) return { slot, current: null };
		const floor =
			witness?.kind === 'conflict'
				? witness.minimumContentRevision
				: slot.operation.kind === 'save'
					? slot.operation.request.expectedContentRevision
					: slot.operation.expectedContentRevision;
		if (!detail || detail.item.contentRevision < floor) return null;
		return { slot, current: detail.item };
	}
	restore(replaceDraft = false) {
		const context = this.recoveryContext();
		if (!context || (this.controller.hasUnsavedWork && !replaceDraft)) return false;
		this.controller.restore(context.slot.recovery, context.current);
		if (context.current) this.rememberOpen(context.current._id);
		this.slot = null;
		this.requestedSelection = null;
		this.selectedId = context.current?._id ?? null;
		this.syncSubscriptions();
		return true;
	}
	get recoveryCanRestore() {
		return Boolean(this.recoveryContext());
	}
	discardRecovery() {
		if (this.slot?.phase === 'recovery') {
			this.slot = null;
			this.syncSubscriptions();
		}
	}
	private async prepareToLeave() {
		const generation = this.generation;
		if (this.running) await this.running;
		if (generation !== this.generation) return false;
		if (this.slot?.phase !== 'confirmed' || this.structureError || this.detailError)
			return !this.pending;
		return new Promise<boolean>((resolve) => {
			const check = () => {
				if (
					generation === this.generation &&
					this.slot?.phase === 'confirmed' &&
					!this.structureError &&
					!this.detailError
				)
					return;
				this.leaveWaiters.delete(check);
				resolve(generation === this.generation && !this.pending);
			};
			this.leaveWaiters.add(check);
			check();
		});
	}
	private settleLeave() {
		for (const check of [...this.leaveWaiters]) check();
	}
	private restartTransport() {
		this.generation++;
		this.attempt = null;
		this.running = null;
		if (this.slot?.phase === 'saving')
			this.slot = {
				...this.slot,
				phase: 'uncertain',
				message: 'The connection changed. Retry to confirm this operation.'
			};
		this.releaseSubscriptions();
		this.syncSubscriptions();
		this.settleLeave();
	}
	discard() {
		this.generation++;
		this.attempt = null;
		this.running = null;
		this.slot = null;
		this.requestedSelection = null;
		this.selectedId = null;
		this.editor?.discard();
		this.completion = null;
		this.syncSubscriptions();
		this.settleLeave();
	}
	retryReads() {
		if (
			this.retryingReads ||
			this.disposed ||
			!this.available ||
			this.suspended ||
			(!this.opened && !this.slot) ||
			(this.options.generation?.() ?? this.transportGeneration) !== this.transportGeneration
		)
			return;
		const selected = this.attached ? this.selectedId : null;
		const draft = this.editor?.draft?.persistedId;
		const recovery = this.submissionTarget();
		const details = new Map<string, RetryDetail>();
		for (const id of [selected, draft, recovery]) {
			if (!id || id.startsWith('pending:')) continue;
			details.set(id, {
				selected: id === selected,
				draft: id === draft,
				recovery: id === recovery,
				outcome: 'pending'
			});
		}
		const status = this.templateSource.status;
		const source = this.structure?.ready ? this.structure : this.structureWatermark;
		const sourceReceipt =
			status?.generation === this.transportGeneration && status.outcome !== 'retired'
				? status
				: undefined;
		const action: ReadRetry = {
			identity: Object.freeze({}),
			generation: this.transportGeneration,
			startedAt: Date.now(),
			source:
				sourceReceipt?.source !== undefined
					? Object.freeze({
							templateSourceId: sourceReceipt.source?.id ?? null,
							templateSourceFingerprint: sourceReceipt.source?.fingerprint ?? ''
						})
					: source
						? this.retrySourceIdentity(source)
						: undefined,
			sourceDispatched: false,
			sourceOutcome: 'pending',
			structureOutcome: 'pending',
			details,
			dispatching: true,
			settled: false
		};
		// Publish the whole action before startup retirement or SDK dispatch can reenter.
		this.readRetry = action;
		this.publishRetryStatus(action, 'pending');
		this.retryingReads = true;
		try {
			this.options.retireStartup?.();
			if (!this.ownsReadRetry(action)) return;
			this.releaseSubscriptions(true);
			if (!this.ownsReadRetry(action)) return;
			this.structureRetryPending = true;
			this.structureRetryStartedAt = action.startedAt;
			action.sourceDispatched = true;
			this.templateSource.retry(action.identity);
			this.observeRetrySource(action, this.templateSource.status);
			// A genuine source replacement may retire participation; useful audience reads continue.
			this.syncSubscriptions();
		} catch (cause) {
			if (this.readRetry === action) {
				if (action.sourceOutcome === 'pending') action.sourceOutcome = 'failed';
				if (action.structureOutcome === 'pending') action.structureOutcome = 'failed';
				this.structureRetryPending = false;
				this.structureRetryStartedAt = undefined;
				this.blockRetryDetails(action);
				logReadError('Template read retry startup failed.', cause);
			}
		} finally {
			action.dispatching = false;
			this.finishReadRetry(action);
			if (this.resync && !this.syncing && !this.releasingReads) this.syncSubscriptions();
		}
	}
	private retrySourceIdentity(source: AuthoringSourceIdentity): AuthoringSourceIdentity {
		return Object.freeze({
			templateSourceId: source.templateSourceId,
			templateSourceFingerprint: source.templateSourceFingerprint
		});
	}
	private ownsReadRetry(action: ReadRetry) {
		return (
			this.readRetry === action &&
			!this.disposed &&
			this.available &&
			!this.suspended &&
			this.transportGeneration === action.generation &&
			(this.options.generation?.() ?? action.generation) === action.generation
		);
	}
	private publishRetryStatus(action: ReadRetry, outcome: RetryOutcome) {
		this.readRetryStatus = Object.freeze({
			identity: action.identity,
			generation: action.generation,
			source: action.source,
			outcome,
			sourceOutcome: action.sourceOutcome,
			structureOutcome: action.structureOutcome,
			details: Object.freeze(
				[...action.details].map(([id, member]) => Object.freeze({ id, outcome: member.outcome }))
			)
		});
	}
	private observeRetrySource(
		action: ReadRetry,
		status: TemplateSourceReadStatus | undefined,
		generation = this.options.generation?.() ?? this.transportGeneration
	) {
		if (!this.ownsReadRetry(action) || generation !== action.generation) {
			if (this.readRetry === action) this.retireReadRetry();
			return;
		}
		if (action.settled || !action.sourceDispatched) return;
		if (
			!status ||
			status.request !== action.identity ||
			status.generation !== action.generation ||
			(action.sourceToken && status.token !== action.sourceToken)
		) {
			action.sourceOutcome = 'retired';
		} else {
			action.sourceToken = status.token;
			const source =
				status.source === undefined
					? undefined
					: {
							templateSourceId: status.source?.id ?? null,
							templateSourceFingerprint: status.source?.fingerprint ?? ''
						};
			if (source && action.source && !sameSource(source, action.source)) {
				this.retireReadRetry();
				return;
			}
			if (!action.source && source) action.source = this.retrySourceIdentity(source);
			if (status.outcome === 'accepted') {
				action.sourceOutcome =
					status.provenance === 'live' &&
					(!action.source || status.acceptedFingerprint === action.source.templateSourceFingerprint)
						? 'accepted'
						: 'retired';
			} else if (status.outcome === 'empty') {
				action.sourceOutcome = status.source === null ? 'accepted' : 'retired';
			} else if (status.outcome === 'failed' || status.outcome === 'retired') {
				action.sourceOutcome = status.outcome;
			}
		}
		if (action.sourceOutcome === 'failed' || action.sourceOutcome === 'retired')
			this.blockRetryDetails(action);
		this.finishReadRetry(action);
	}
	private settleRetryStructure(
		attempt: ReadAttempt,
		outcome: RetryOutcome,
		value?: StructureSnapshot
	) {
		const action = this.readRetry;
		if (!action || action.settled || !this.ownsReadRetry(action)) return;
		if (action.structureToken !== attempt) return;
		if (outcome === 'retired' && action.structureOutcome !== 'pending') return;
		if (action.structureOutcome === 'unavailable' || action.structureOutcome === 'failed') return;
		if (value?.ready) {
			if (action.source && !sameSource(action.source, value)) {
				this.retireReadRetry();
				return;
			}
			action.source ??= this.retrySourceIdentity(value);
			action.structureOutcome = 'pending';
			// Revalidate an early source delivery now that structure has bound identity.
			this.observeRetrySource(action, this.templateSource.status);
			if (this.readRetry !== action) return;
			for (const [id, member] of action.details) {
				const snapshot = this.details.get(id)?.snapshot;
				if (
					member.outcome === 'accepted' &&
					(!snapshot ||
						snapshot.status !== 'present' ||
						snapshot.item._id !== id ||
						!detailMatches(value, snapshot))
				)
					member.outcome = 'pending';
			}
		}
		action.structureOutcome = outcome;
		if (outcome !== 'accepted') {
			this.blockRetryDetails(action);
			this.finishReadRetry(action);
		} else this.publishRetryStatus(action, 'pending');
	}
	private blockRetryDetails(action: ReadRetry) {
		for (const member of action.details.values()) {
			if (member.outcome !== 'pending') continue;
			member.outcome = 'unavailable';
			clearTimeout(member.timer);
			member.timer = undefined;
		}
	}
	private syncRetryDetails() {
		const action = this.readRetry;
		if (!action || action.settled) return;
		if (!this.ownsReadRetry(action)) {
			this.retireReadRetry();
			return;
		}
		if (action.sourceOutcome === 'failed' || action.sourceOutcome === 'retired') {
			this.blockRetryDetails(action);
			this.finishReadRetry(action);
			return;
		}
		for (const [id, member] of action.details) {
			if (member.outcome !== 'pending' && member.outcome !== 'accepted') continue;
			const needed =
				(member.selected && this.attached && this.selectedId === id) ||
				(member.draft && this.editor?.draft?.persistedId === id) ||
				(member.recovery && this.submissionTarget() === id);
			if (!needed) {
				member.outcome = 'retired';
				clearTimeout(member.timer);
				member.timer = undefined;
				continue;
			}
			if (action.structureOutcome !== 'accepted') continue;
			const base = this.structure;
			if (!base?.ready || !base.items.some((item) => item._id === id)) {
				member.outcome = 'unavailable';
				clearTimeout(member.timer);
				member.timer = undefined;
				continue;
			}
			// One budget starts at the prerequisite, including queue/lookup and replacements.
			member.deadline ??= Date.now() + 15_000;
			if (member.outcome === 'pending' && Date.now() >= member.deadline) {
				this.expireRetryDetail(action, id, member);
				continue;
			}
			const entry = this.details.get(id);
			if (
				!entry?.error &&
				!this.rejectedDetails.has(id) &&
				entry?.observed &&
				entry.snapshot?.status === 'present' &&
				entry.snapshot.item.audience === this.options.audience &&
				entry.snapshot.item._id === id &&
				detailMatches(base, entry.snapshot)
			) {
				member.outcome = 'accepted';
				clearTimeout(member.timer);
				member.timer = undefined;
				continue;
			}
			member.outcome = 'pending';
			if (member.timer === undefined) {
				member.timer = setTimeout(
					() => {
						member.timer = undefined;
						this.expireRetryDetail(action, id, member);
					},
					Math.max(0, member.deadline - Date.now())
				);
			}
			if (entry?.token) member.token = entry.token;
		}
		this.finishReadRetry(action);
	}
	private expireRetryDetail(action: ReadRetry, id: string, member: RetryDetail) {
		if (!this.ownsReadRetry(action) || action.settled || member.outcome !== 'pending') return;
		member.outcome = 'failed';
		clearTimeout(member.timer);
		member.timer = undefined;
		const entry = this.details.get(id);
		if (member.token && entry?.token === member.token) {
			const release = entry.release;
			this.failDetail(id);
			release?.();
		}
		this.finishReadRetry(action);
	}
	private settleRetryDetail(id: string, token: object | undefined, outcome: RetryOutcome) {
		const action = this.readRetry;
		const member = action?.details.get(id);
		if (
			!action ||
			action.settled ||
			!this.ownsReadRetry(action) ||
			!member ||
			member.outcome !== 'pending' ||
			!token ||
			member.token !== token
		)
			return;
		member.outcome = outcome;
		clearTimeout(member.timer);
		member.timer = undefined;
		this.finishReadRetry(action);
	}
	private finishReadRetry(action: ReadRetry) {
		if (this.readRetry !== action || action.settled || action.dispatching) return;
		if (!this.ownsReadRetry(action)) {
			this.retireReadRetry();
			return;
		}
		const outcomes = [action.sourceOutcome, action.structureOutcome];
		for (const member of action.details.values()) outcomes.push(member.outcome);
		if (outcomes.includes('pending')) {
			this.publishRetryStatus(action, 'pending');
			return;
		}
		action.settled = true;
		const outcome = outcomes.includes('failed')
			? 'failed'
			: outcomes.includes('retired')
				? 'retired'
				: outcomes.includes('unavailable')
					? 'unavailable'
					: 'accepted';
		this.publishRetryStatus(action, outcome);
		const cancel = holdRetryFeedback(action.startedAt, () => {
			if (this.readRetry !== action) return;
			action.cancelFeedback = undefined;
			this.readRetry = undefined;
			this.retryingReads = false;
		});
		if (this.readRetry === action) action.cancelFeedback = cancel;
		else cancel();
	}
	private retireReadRetry() {
		const action = this.readRetry;
		if (!action) return;
		this.readRetry = undefined;
		this.retryingReads = false;
		this.structureRetryPending = false;
		this.structureRetryStartedAt = undefined;
		if (action.sourceOutcome === 'pending') action.sourceOutcome = 'retired';
		if (action.structureOutcome === 'pending') action.structureOutcome = 'retired';
		for (const member of action.details.values())
			if (member.outcome === 'pending') member.outcome = 'retired';
		this.publishRetryStatus(action, 'retired');
		for (const member of action.details.values()) {
			clearTimeout(member.timer);
			member.timer = undefined;
		}
		const cancel = action.cancelFeedback;
		action.cancelFeedback = undefined;
		cancel?.();
	}
	private releaseSubscriptions(preserveRetry = false) {
		if (!preserveRetry) this.retireReadRetry();
		if (this.releasingReads) return;
		this.releasingReads = true;
		const releaseSource = preserveRetry ? undefined : this.releaseSource;
		if (!preserveRetry) this.releaseSource = undefined;
		const release = this.structureRelease;
		this.structureRelease = undefined;
		this.structureToken = undefined;
		this.structureTerminal = false;
		this.structureLoading = true;
		this.structureObserved = false;
		this.structureReady = false;
		try {
			releaseSource?.();
			this.resetPreloading();
			release?.();
			for (const id of [...this.details.keys()]) this.releaseDetail(id);
			this.trimRetained();
		} finally {
			this.releasingReads = false;
		}
	}
	destroy() {
		this.disposed = true;
		this.source = null;
		this.retireReadRetry();
		this.releaseRetryObserver?.();
		this.releaseRetryObserver = undefined;
		this.storageEpoch++;
		for (const cancel of this.scheduledDetails.values()) cancel();
		this.scheduledDetails.clear();
		this.discard();
		this.releaseEditor?.();
		this.releaseSubscriptions();
		this.unregister?.();
		this.details.clear();
		this.projectedDetails = [];
	}
}
const key = Symbol('template-authoring-session');
export const setTemplateAuthoringSession = (
	session: TemplateAuthoringSession,
	audience: TemplateAudience
) => setContext(audience === 'buyer' ? buyerKey : key, session);
const buyerKey = Symbol('buyer-template-authoring-session');
export const getTemplateAuthoringSession = (audience: TemplateAudience) =>
	getContext<TemplateAuthoringSession>(audience === 'buyer' ? buyerKey : key);
