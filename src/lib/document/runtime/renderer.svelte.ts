import type { DeepReadonly } from '$lib/utils/immutable';
import { iterateSelectionDocument } from '../selection/model';
import { tick } from 'svelte';
import type { CompositionRequest } from '$lib/document/compose/composition-artifacts';
import type { Priority } from './scheduler';
import type { LayoutProfiles } from '../pagination/profile';
import type { DocumentCompositionEngine } from '$lib/document/compose/compose';
import type { ResolvedBlock } from '$lib/document/model';
import { DocumentSpacing } from '$lib/document/format';
import { DocumentArtifacts } from './artifacts';
import { sameSelection, type ContractChange } from '$lib/playbook/model';
import {
	firstCheckpoint,
	iterateIncrementalDocument,
	type PaginationHistory
} from '../pagination/incremental';
import { iterateReconciledPages } from '../pagination/reconcile';
import { type LayoutProfiler, StaleLayoutProfileError } from '../pagination/profiler';
import { PROFILE_LOOKAHEAD_BLOCKS } from '../pagination/profile-batch';
import { type PreparedBlock } from '../pagination/prepare';
import {
	initialRevealPageCount,
	readInitialRevealGeometry,
	type InitialRevealGeometry
} from './initial-reveal';
import {
	countStartupWork,
	createPerfSample,
	recordColdStart,
	recordPerfSample,
	type RenderPerfSample
} from './render-perf';
import {
	samePreviewChanges,
	EMPTY_PREVIEW_CHANGES,
	type ConcessionSelection,
	type DocumentRenderSource,
	type RenderSnapshot,
	type RenderFailure,
	type RenderJobMeta
} from './types';

const OBSOLETE = Symbol('obsolete render');

interface RenderCurrentInput {
	source: DocumentRenderSource;
	concessions: ConcessionSelection;
	/** Caller-owned preview changes must be immutable for the request's lifetime. */
	previewChanges?: DeepReadonly<ContractChange[]>;
	profiler: LayoutProfiler;
	priority?: Priority;
	/** Initial activation can publish exact closed pages; warm updates commit atomically. */
	progressive?: boolean;
	/** Read once for this generation's first closed page, before any paint wait. */
	initialReveal?: () => InitialRevealGeometry;
	/** Build SelectionDocument (authoring selection & structural boundary controls). Defaults to view !== 'effective'. */
	includeSelectionDocument?: boolean;
	/** Caller already verified no active concession conflicts (with no preview changes). */
	conflictsValidated?: boolean;
}
interface RenderRequest extends RenderCurrentInput {
	previewChanges: DeepReadonly<ContractChange[]>;
	generation: number;
	perf?: RenderPerfSample;
	abort: AbortController;
	composition?: CompositionRequest;
	initialBatchPaint?: { epoch: string; promise: Promise<void>; release: () => void };
	initialBatchDemand?: { promise: Promise<void>; release: () => void };
	initialBatchHandled?: boolean;
	initialRevealPages?: number;
	previousPages?: {
		layoutEpoch: string;
		pages: readonly import('../pagination/types').PaginatedPage[];
	};
}

/** Latest-request worker: compose, prepare, profile, paginate, reconcile, commit. */
export class DocumentRenderController {
	constructor(readonly view: import('$lib/document/model').DocumentView = 'redline') {
		countStartupWork('rendererCreated');
	}
	snapshot = $state.raw<RenderSnapshot | null>(null);
	pending = $state.raw<RenderJobMeta | null>(null);
	error = $state.raw<RenderFailure | null>(null);
	/** Shared pagination/mount target; contains no source, pages or DOM. */
	#initialReveal = $state.raw<{
		readonly generation: number;
		readonly pageCount: number;
	} | null>(null);
	get initialReveal() {
		return this.#initialReveal;
	}
	#generation = 0;
	#next?: RenderRequest;
	#inflight?: RenderRequest;
	#running = false;
	#abort?: AbortController;
	#geometry?: {
		blocks: readonly PreparedBlock[];
		profiles: LayoutProfiles;
		epoch: string;
		owner: symbol;
		history: PaginationHistory;
	};
	#protectedGeometry?: { profiler: LayoutProfiler; owner: symbol };
	#composition?: DocumentCompositionEngine;
	#artifacts?: DocumentArtifacts;
	#ownsArtifacts = false;
	get artifacts() {
		return this.#artifacts;
	}
	get paginationHistory() {
		return this.#geometry?.history;
	}
	#commitListeners = new Set<() => void>();
	#cancelPaintObservation?: () => void;
	#destroyed = false;
	destroy() {
		this.#destroyed = true;
		this.cancelPending();
		this.#cancelPaintObservation?.();
		this.#commitListeners.clear();
		this.#composition = undefined;
		if (this.#ownsArtifacts) this.#artifacts?.destroy();
		this.#artifacts = undefined;
		this.#protectedGeometry?.profiler.release(this.#protectedGeometry.owner);
		this.#protectedGeometry = undefined;
		this.snapshot = null;
		this.#initialReveal = null;
		this.#geometry = undefined;
	}
	beforeCommit(listener: () => void) {
		this.#commitListeners.add(listener);
		return () => {
			this.#commitListeners.delete(listener);
		};
	}
	isCurrent({
		source,
		concessions,
		profiler,
		previewChanges = EMPTY_PREVIEW_CHANGES,
		includeSelectionDocument = this.view !== 'effective'
	}: RenderCurrentInput) {
		return (
			profiler.epoch !== undefined &&
			this.snapshot?.layoutEpoch === profiler.epoch &&
			this.snapshot?.source === source &&
			(!includeSelectionDocument || Boolean(this.snapshot?.selectionDocument)) &&
			sameSelection(this.snapshot.concessions, concessions) &&
			samePreviewChanges(this.snapshot.previewChanges, previewChanges)
		);
	}
	isPreparingCurrent(input: RenderCurrentInput) {
		const job = this.pending;
		return Boolean(
			job &&
			(job.generation === this.#generation || (job.status === 'failed' && Boolean(this.error))) &&
			job.layoutEpoch !== undefined &&
			job.layoutEpoch === input.profiler.epoch &&
			job.source === input.source &&
			sameSelection(job.concessions, input.concessions) &&
			samePreviewChanges(job.previewChanges, input.previewChanges ?? EMPTY_PREVIEW_CHANGES)
		);
	}
	#displayActive = false;
	#firstRevealOnly = false;
	/** Idle admission may prepare an exact prefix without authorizing the document tail. */
	setFirstRevealOnly(value: boolean) {
		this.#firstRevealOnly = value;
		if (!value) this.#inflight?.initialBatchDemand?.release();
	}
	async #waitForTailDemand(request: RenderRequest) {
		if (
			!this.#firstRevealOnly ||
			request.priority?.() !== 'background' ||
			!this.pending?.initialBatchReady
		)
			return;
		const signal = request.abort.signal;
		let release!: () => void;
		const promise = new Promise<void>((resolve, reject) => {
			const cancel = () => {
				signal.removeEventListener('abort', cancel);
				reject(signal.reason);
			};
			release = () => {
				signal.removeEventListener('abort', cancel);
				resolve();
			};
			if (signal.aborted) cancel();
			else signal.addEventListener('abort', cancel, { once: true });
		});
		request.initialBatchDemand = { promise, release };
		await promise;
		request.initialBatchDemand = undefined;
	}
	#displayRevealed: { generation: number; layoutEpoch: string } | null = null;
	/** Parked preparation cannot wait for a physical paint from an absent viewer. */
	setDisplayActive(active: boolean) {
		this.#displayActive = active;
		if (!active) {
			this.#displayRevealed = null;
			this.#inflight?.initialBatchPaint?.release();
		}
	}
	/** DOM reveal controls pacing; it does not acknowledge a later paint opportunity. */
	setDisplayRevealed(display: { generation: number; layoutEpoch: string } | null): boolean {
		if (
			this.#displayRevealed?.generation === display?.generation &&
			this.#displayRevealed?.layoutEpoch === display?.layoutEpoch
		)
			return false;
		// Retain only the witness, never the caller's source, pages or DOM.
		this.#displayRevealed = display
			? { generation: display.generation, layoutEpoch: display.layoutEpoch }
			: null;
		return true;
	}
	/** Only a flushed, admitted batch from this exact request can acknowledge visibility. */
	acknowledgeInitialBatchPaint(generation: number, epoch: string) {
		const request = this.#inflight;
		if (request?.generation !== generation || !this.#isCurrent(request, epoch)) return;
		if (request.initialBatchPaint?.epoch !== epoch || !this.#displayActive || document.hidden)
			return;
		if (request.perf) {
			request.perf.initialBatchVisibleAt = performance.now();
			recordPerfSample(request.perf);
		}
		request.initialBatchPaint.release();
	}
	#publishInitialBatch(request: RenderRequest, epoch: string) {
		if (request.initialBatchHandled) return;
		request.initialBatchHandled = true;
		if (request.perf) {
			request.perf.initialBatchAt = performance.now();
			recordPerfSample(request.perf);
		}
		if (!this.#displayActive || document.hidden) return;
		const signal = request.abort.signal;
		let release!: () => void;
		const promise = new Promise<void>((resolve, reject) => {
			const cleanup = () => {
				signal.removeEventListener('abort', cancel);
				document.removeEventListener('visibilitychange', visibility);
			};
			const cancel = () => {
				cleanup();
				reject(signal.reason);
			};
			release = () => {
				cleanup();
				resolve();
			};
			// This releases the visible wait, without dispatching suspended background work
			// or claiming a paint. The scheduler still owns tab/priority admission.
			const visibility = () => {
				if (document.hidden) release();
			};
			if (signal.aborted) cancel();
			else {
				signal.addEventListener('abort', cancel, { once: true });
				document.addEventListener('visibilitychange', visibility);
			}
		});
		request.initialBatchPaint = { epoch, promise, release };
	}
	get retainedPageCount() {
		return new Set([...(this.snapshot?.pages ?? []), ...(this.pending?.pages ?? [])]).size;
	}

	protectGeometry(profiler: LayoutProfiler) {
		const geometry = this.#geometry;
		if (!geometry || geometry.epoch !== profiler.epoch) return;
		if (
			this.#protectedGeometry?.profiler !== profiler ||
			this.#protectedGeometry.owner !== geometry.owner
		)
			this.#protectedGeometry?.profiler.release(this.#protectedGeometry.owner);
		profiler.retain(geometry.blocks, geometry.profiles, geometry.epoch, geometry.owner);
		this.#protectedGeometry = { profiler, owner: geometry.owner };
	}
	request(input: RenderCurrentInput) {
		if (this.#destroyed) return;
		const queued = this.#next ?? this.#inflight;
		if (
			this.pending?.status === 'running' &&
			this.pending.layoutEpoch === input.profiler.epoch &&
			queued &&
			queued.source === input.source &&
			queued.profiler === input.profiler &&
			Boolean(queued.progressive) === Boolean(input.progressive) &&
			(queued.includeSelectionDocument ?? this.view !== 'effective') ===
				(input.includeSelectionDocument ?? this.view !== 'effective') &&
			sameSelection(queued.concessions, input.concessions) &&
			samePreviewChanges(queued.previewChanges, input.previewChanges ?? EMPTY_PREVIEW_CHANGES)
		)
			return;
		if ((input.priority?.() ?? 'foreground') === 'foreground') input.profiler.beginPreparation();
		const partial =
			this.pending?.status === 'failed' && this.isPreparingCurrent(input)
				? this.pending
				: undefined;
		this.#abort?.abort(OBSOLETE);
		const abort = (this.#abort = new AbortController());
		const generation = ++this.#generation;
		this.#recordCancelled(this.#next);
		this.#next = {
			...input,
			initialRevealPages:
				partial?.initialBatchReady && this.initialReveal?.generation === partial.generation
					? this.initialReveal.pageCount
					: undefined,
			previousPages: partial?.layoutEpoch
				? { layoutEpoch: partial.layoutEpoch, pages: partial.pages }
				: undefined,
			abort,
			concessions: Object.freeze({ ...input.concessions }),
			previewChanges: input.previewChanges ?? EMPTY_PREVIEW_CHANGES,
			generation,
			perf: createPerfSample(generation, input.source.revision)
		};
		if (this.#next.initialRevealPages !== undefined)
			this.#initialReveal = { generation, pageCount: this.#next.initialRevealPages };
		if (this.#next.perf) this.#next.perf.priority = input.priority?.() ?? 'foreground';
		if (input.priority?.() === 'background')
			recordColdStart('background-document-preparation-start');
		this.pending = {
			generation,
			sourceRevision: input.source.revision,
			source: this.#next.source,
			concessions: this.#next.concessions,
			previewChanges: this.#next.previewChanges,
			layoutEpoch: input.profiler.epoch,
			pages: partial?.pages ?? Object.freeze([]),
			initialBatchReady: partial?.initialBatchReady ?? false,
			paginationComplete: false,
			progressive: Boolean(input.progressive),
			status: 'running'
		};
		this.error = null;
		void this.#drain();
	}
	cancelPending() {
		this.#abort?.abort(OBSOLETE);
		this.#abort = undefined;
		this.#displayRevealed = null;
		++this.#generation;
		this.#recordCancelled(this.#next);
		this.#next = undefined;
		this.pending = null;
		this.error = null;
	}
	// Validation failures use the same non-destructive technical-error boundary as rendering.
	fail(error: RenderFailure, retainPartial = false) {
		const partial = retainPartial && this.pending?.pages.length ? this.pending : null;
		this.cancelPending();
		if (partial) this.pending = { ...partial, status: 'failed' };
		this.error = error;
	}
	#recordCancelled(request?: RenderRequest) {
		if (!request?.perf) return;
		request.perf.cancelled = true;
		request.perf.totalMs = performance.now() - request.perf.requestedAt;
		recordPerfSample(request.perf);
	}
	async #drain() {
		if (this.#running) return;
		this.#running = true;
		try {
			while (this.#next) {
				const request = this.#next;
				this.#inflight = request;
				this.#next = undefined;
				try {
					const result = await this.#render(request);
					if (!this.#isCurrent(request, result.snapshot.layoutEpoch)) throw OBSOLETE;
					for (const listener of this.#commitListeners) listener();
					if (!this.#isCurrent(request, result.snapshot.layoutEpoch)) throw OBSOLETE;
					this.#cancelPaintObservation?.();
					this.#geometry = result.geometry;
					this.#artifacts?.composition.retain(result.resolvedBlocks);
					const assignedAt = request.perf ? performance.now() : 0;
					if (!request.progressive && request.initialRevealPages !== undefined)
						this.#initialReveal = {
							generation: request.generation,
							pageCount: request.initialRevealPages
						};
					this.snapshot = result.snapshot;
					this.pending = null;
					if (request.perf?.priority === 'background')
						recordColdStart('background-document-preparation-ready', request.perf.requestedAt);
					if (request.perf) {
						request.perf.snapshotAt = assignedAt;
						request.perf.totalMs = assignedAt - request.perf.requestedAt;
						recordPerfSample(request.perf);
						await tick();
						if (this.#destroyed || this.snapshot?.id !== request.generation) continue;
						request.perf.commitToDomMs = performance.now() - assignedAt;
						request.perf.settledTotalMs = performance.now() - request.perf.requestedAt;
						recordPerfSample(request.perf);
						if ((request.priority?.() ?? 'foreground') === 'foreground')
							this.#observePaint(request);
					}
				} catch (cause) {
					if (
						cause === OBSOLETE ||
						cause instanceof StaleLayoutProfileError ||
						request.generation !== this.#generation
					) {
						if (request.generation === this.#generation) this.cancelPending();
						this.#recordCancelled(request);
						continue;
					}
					if (request.perf) {
						request.perf.failed = true;
						request.perf.totalMs = performance.now() - request.perf.requestedAt;
						recordPerfSample(request.perf);
					}
					this.pending = this.pending?.pages.length ? { ...this.pending, status: 'failed' } : null;
					this.error = { message: 'We couldn’t update the document.', cause };
					// The failure state retains the cause; logs must not copy document data.
					console.error('Document rendering failed.');
				} finally {
					request.composition?.release();
					request.composition = undefined;
				}
			}
		} finally {
			this.#inflight = undefined;
			this.#running = false;
			if (this.#next) void this.#drain();
		}
	}
	#observePaint(request: RenderRequest) {
		const sample = request.perf;
		if (!sample) return;
		this.#cancelPaintObservation?.();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const frame = requestAnimationFrame(() => {
			timer = setTimeout(() => {
				this.#cancelPaintObservation = undefined;
				// The displayed snapshot remains valid while a warm request is pending.
				if (
					this.#destroyed ||
					request.generation !== this.snapshot?.id ||
					sample.failed ||
					(request.priority?.() ?? 'foreground') !== 'foreground'
				)
					return;
				sample.paintOpportunityAt = performance.now();
				sample.inputToPaintOpportunityMs = sample.paintOpportunityAt - sample.inputAt;
				sample.visibleUpdateMs = sample.paintOpportunityAt - sample.requestedAt;
				recordPerfSample(sample);
			}, 0);
		});
		this.#cancelPaintObservation = () => {
			cancelAnimationFrame(frame);
			clearTimeout(timer);
		};
	}
	#isCurrent(request: RenderRequest, epoch: string) {
		return (
			!this.#destroyed &&
			!request.abort.signal.aborted &&
			request.generation === this.#generation &&
			request.profiler.epoch === epoch
		);
	}
	async #render(request: RenderRequest): Promise<{
		snapshot: RenderSnapshot;
		resolvedBlocks: readonly ResolvedBlock[];
		geometry: {
			blocks: readonly PreparedBlock[];
			profiles: LayoutProfiles;
			epoch: string;
			owner: symbol;
			history: PaginationHistory;
		};
	}> {
		// Leave the effect flush before the profile surface uses flushSync.
		await tick();
		if (request.generation !== this.#generation) throw OBSOLETE;
		const epoch = request.profiler.epoch;
		if (epoch === undefined) throw new StaleLayoutProfileError();
		const checkCurrent = () => {
			if (!this.#isCurrent(request, epoch)) throw OBSOLETE;
		};
		const perf = request.perf;
		if (perf) {
			perf.layoutEpoch = epoch;
			perf.renderStartedAt = performance.now();
		}
		if (
			request.source.artifacts
				? this.#artifacts !== request.source.artifacts
				: !this.#artifacts?.compatible(request.source)
		) {
			if (this.#ownsArtifacts) this.#artifacts?.destroy();
			this.#artifacts = request.source.artifacts ?? new DocumentArtifacts(request.source);
			this.#ownsArtifacts = !request.source.artifacts;
			this.#composition = this.#artifacts.createComposer();
		}
		const artifacts = this.#artifacts!;
		const composer = this.#composition!;
		const preparation = artifacts.createPreparation();
		const spacing = new DocumentSpacing();
		const resolvedBlocks: ResolvedBlock[] = [];
		const prepared: PreparedBlock[] = [];
		const priority = request.priority ?? (() => 'foreground');
		const working = (request.composition = artifacts.composition.createRequest());
		const iterator = composer.iterate(
			{
				items: request.source.items,
				activeConcessions: request.concessions,
				previewChanges: request.previewChanges,
				view: this.view,
				conflictsValidated: request.conflictsValidated
			},
			working
		);
		let preparing: ReturnType<typeof preparation.iterate> | undefined;
		let done = false;
		const previousGeometry =
			this.snapshot?.source.sourceIndex === request.source.sourceIndex &&
			this.#geometry?.epoch === epoch
				? this.#geometry
				: undefined;
		let compositionSliceMs = 0,
			preparationSliceMs = 0;
		const recordPreparationSlice = (started: number) => {
			if (!perf) return;
			perf.preparationSlices++;
			perf.maxPreparationSliceMs = Math.max(
				perf.maxPreparationSliceMs,
				performance.now() - started
			);
			perf.maxCompositionSliceMs = Math.max(perf.maxCompositionSliceMs, compositionSliceMs);
			perf.maxTokenPreparationSliceMs = Math.max(
				perf.maxTokenPreparationSliceMs,
				preparationSliceMs
			);
		};
		// Fulfill the demanded index and prepare a bounded lookahead prefix within the slice
		// so LayoutProfiler can batch multiple paragraph bounds into a single DOM layout pass.
		const prepareUntil = (maxBlockIndex: number, stopAt: number) => {
			let composeMs = 0,
				prepareMs = 0;
			try {
				do {
					checkCurrent();
					if (done || prepared.length > maxBlockIndex) return;
					if (preparing) {
						const phaseStart = perf ? performance.now() : 0;
						let next;
						try {
							next = preparing.next();
						} finally {
							if (perf) prepareMs += performance.now() - phaseStart;
						}
						if (next.done) {
							prepared.push(next.value);
							preparing = undefined;
						}
					} else {
						const phaseStart = perf ? performance.now() : 0;
						let next;
						try {
							next = iterator.next();
						} finally {
							if (perf) composeMs += performance.now() - phaseStart;
						}
						if (next.done) {
							done = true;
							if (perf) {
								perf.compositionCompleteAt = performance.now();
								perf.preparationCompleteAt = performance.now();
							}
						} else if (next.value) {
							resolvedBlocks.push(next.value);
							preparing = preparation.iterate(next.value, spacing);
						}
					}
				} while (!done && prepared.length <= maxBlockIndex && performance.now() < stopAt);
			} finally {
				if (perf) {
					perf.composeMs += composeMs;
					perf.prepareMs += prepareMs;
					compositionSliceMs += composeMs;
					preparationSliceMs += prepareMs;
					perf.blocksRecomposed = composer.recomposedBlocks;
					perf.affectedContainers = composer.affectedContainers;
					perf.blocksProcessed = preparation.preparedCount;
					perf.preparedArtifactsReused = preparation.reusedCount;
					perf.containerArtifactsReused = composer.reusedContainers;
					perf.resolvedArtifactsReused = composer.reusedResolvedBlocks;
					perf.tokensProcessed = preparation.tokenCount;
				}
			}
		};
		try {
			// Warm prefix/suffix reconciliation needs the complete candidate sequence.
			// Cold openings instead fulfill preparation demands inside the page loop.
			while (previousGeometry && !done)
				await request.profiler.scheduler.run(
					priority,
					(deadline) => {
						const started = performance.now();
						compositionSliceMs = preparationSliceMs = 0;
						try {
							prepareUntil(Infinity, Math.min(deadline ?? Infinity, started + 4));
						} finally {
							recordPreparationSlice(started);
						}
					},
					request.abort.signal,
					undefined,
					'preparation',
					perf
				);
			checkCurrent();
			const local = request.profiler.createRequest(
				epoch,
				perf,
				previousGeometry?.profiles,
				checkCurrent
			);
			const profiles = local.profiles;
			const checkpoints = [firstCheckpoint(prepared)];
			const pagination = iterateIncrementalDocument(
				prepared,
				profiles,
				previousGeometry?.history,
				perf,
				{ isComplete: () => done }
			);
			const pages: import('../pagination/types').PaginatedPage[] = [];
			const changedPages: number[] = [];
			let pagesReused = 0;
			let paginationDone = false;
			let queued: ReturnType<typeof pagination.next> | undefined;
			let preparationTarget: number | undefined;
			const advance = () => {
				const started = perf ? performance.now() : 0;
				try {
					return pagination.next();
				} finally {
					if (perf) perf.paginateMs += performance.now() - started;
				}
			};
			let reconciliation: ReturnType<typeof iterateReconciledPages> | undefined;
			const paced = () =>
				Boolean(
					request.progressive &&
					this.#displayActive &&
					this.#displayRevealed?.generation === request.generation &&
					this.#displayRevealed.layoutEpoch === epoch &&
					priority() === 'foreground'
				);
			try {
				while (!paginationDone || reconciliation) {
					await request.profiler.scheduler.run(
						priority,
						(deadline) => {
							checkCurrent();
							const started = performance.now();
							const stopAt = Math.min(deadline ?? Infinity, started + 4);
							compositionSliceMs = preparationSliceMs = 0;
							try {
								do {
									if (preparationTarget !== undefined) {
										prepareUntil(preparationTarget + PROFILE_LOOKAHEAD_BLOCKS - 1, stopAt);
										if (done || prepared.length > preparationTarget) preparationTarget = undefined;
									} else if (reconciliation) {
										const reconcileStart = perf ? performance.now() : 0;
										const next = reconciliation.next();
										if (perf) perf.reconcileMs += performance.now() - reconcileStart;
										if (next.done) {
											pages.push(...next.value.pages);
											changedPages.push(...next.value.changedPages);
											pagesReused += next.value.pagesReused;
											reconciliation = undefined;
											checkCurrent();
											if (request.initialRevealPages === undefined) {
												request.initialRevealPages = initialRevealPageCount(
													request.initialReveal?.() ?? readInitialRevealGeometry()
												);
												if (request.progressive)
													this.#initialReveal = {
														generation: request.generation,
														pageCount: request.initialRevealPages
													};
											}
											if (request.progressive && this.pending) {
												this.pending = {
													...this.pending,
													// A retry keeps its already admitted exact prefix while catching up.
													pages:
														pages.length < this.pending.pages.length
															? this.pending.pages
															: Object.freeze([...pages]),
													initialBatchReady:
														this.pending.initialBatchReady ||
														pages.length >= request.initialRevealPages
												};
												if (pages.length >= request.initialRevealPages)
													this.#publishInitialBatch(request, epoch);
												if (pages.length === 1 && perf) {
													perf.firstPageAt = performance.now();
													recordPerfSample(perf);
												}
											}
											if (request.progressive) return;
										}
									} else {
										const next = queued ?? advance();
										queued = undefined;
										if (next.done) {
											paginationDone = true;
											break;
										}
										if (next.value?.type === 'prepare') {
											preparationTarget = next.value.blockIndex;
										} else if (next.value?.type === 'geometry') {
											// Demand first; nearby bounds misses share only a cost-admitted transaction.
											const missing = next.value;
											const resolveStarted = perf ? performance.now() : 0;
											queued = local.resolve(
												missing.block,
												missing.detail,
												(upgrade) => {
													let following = advance();
													if (
														following.value?.type === 'geometry' &&
														following.value.block === missing.block &&
														following.value.detail === 'exact'
													) {
														upgrade();
														following = advance();
													}
													return following;
												},
												{ blocks: prepared, startIndex: missing.blockIndex, deadline: stopAt }
											);

											if (perf) perf.profileResolveMs += performance.now() - resolveStarted;
										} else if (next.value?.type === 'page') {
											checkpoints.push(next.value.next);
											reconciliation = iterateReconciledPages(
												[next.value.page],
												epoch,
												request.previousPages ?? this.snapshot ?? undefined,
												pages.length
											);
										}
									}
								} while (performance.now() < stopAt);
							} finally {
								recordPreparationSlice(started);
							}
						},
						request.abort.signal,
						paced,
						'preparation',
						perf
					);
					const initialBatchPaint = request.initialBatchPaint;
					if (initialBatchPaint) {
						await initialBatchPaint.promise;
						request.initialBatchPaint = undefined;
						checkCurrent();
					}
					await this.#waitForTailDemand(request);
					checkCurrent();
				}
			} finally {
				pagination.return();
				reconciliation?.return({ pages: [], changedPages: [], pagesReused: 0 });
			}
			if (!pages.length) throw new Error('Pagination produced no pages.');
			if (perf) {
				perf.paginationCompleteAt = performance.now();
				recordPerfSample(perf);
			}
			if (request.progressive && this.pending) {
				this.pending = { ...this.pending, paginationComplete: true, initialBatchReady: true };
				this.#publishInitialBatch(request, epoch);
				if (request.initialBatchPaint) {
					await request.initialBatchPaint.promise;
					request.initialBatchPaint = undefined;
					checkCurrent();
				}
			}
			for (let i = pages.length; i < (this.snapshot?.pages.length ?? 0); i++)
				changedPages.push(i + 1);
			if (perf) {
				perf.pageCount = pages.length;
				perf.pagesChanged = changedPages.length;
				perf.pagesReused = pagesReused;
			}
			checkCurrent();
			// A cold cursor began before its first prepared block existed.
			checkpoints[0] = firstCheckpoint(prepared);
			const history = { blocks: prepared, pages, checkpoints };
			const geometry = {
				blocks: prepared,
				profiles: new Map(prepared.map((block) => [block, profiles.get(block)!])),
				epoch,
				owner: Symbol('render-geometry'),
				history
			};
			let selectionDocument: import('../selection/model').SelectionDocument | undefined;
			if (request.includeSelectionDocument ?? this.view !== 'effective') {
				const selection = iterateSelectionDocument(
					request.generation,
					request.source.sourceIndex,
					prepared,
					pages
				);
				let selectionResult = selection.next();
				try {
					while (!selectionResult.done)
						await request.profiler.scheduler.run(
							priority,
							() => {
								checkCurrent();
								const started = performance.now();
								do {
									selectionResult = selection.next();
								} while (!selectionResult.done && performance.now() - started < 4);
							},
							request.abort.signal,
							undefined,
							'preparation',
							perf
						);
				} finally {
					selection.return(undefined as never);
				}
				selectionDocument = selectionResult.value!;
			}
			checkCurrent();
			const snapshot = Object.freeze({
				id: request.generation,
				view: this.view,
				selectionDocument,
				source: request.source,
				concessions: request.concessions,
				previewChanges: request.previewChanges,
				addresses: composer.addresses,
				layoutEpoch: epoch,
				changedPages: Object.freeze(changedPages),
				pages: Object.freeze(pages)
			});
			return { snapshot, geometry, resolvedBlocks };
		} finally {
			iterator.return(undefined);
			preparing?.return(undefined as never);
		}
	}
}
