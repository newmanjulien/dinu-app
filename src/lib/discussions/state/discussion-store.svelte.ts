import { untrack } from 'svelte';
import type { ConvexClient } from 'convex/browser';
import { ConvexError } from 'convex/values';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { ReadAttempt, waitForRead } from '../../data/attempt';
import { apiErrorMessage } from '$lib/data/convex-error';
import { LiveQuery } from '$lib/data/state/live-query.svelte';
import { validDiscussionText } from '../limits';
import {
	earliestPendingCreationAt,
	emptyConfirmedDiscussionState,
	pruneConfirmedWrites,
	reconcileDiscussionThreads,
	recordConfirmedWrite,
	type ConfirmedDiscussionWrite
} from '../reconcile';
import {
	isDefiniteDiscussionError,
	postBuyerDiscussion,
	sendDiscussionWrite,
	type ScopedDiscussionAccess
} from '../transport';
import {
	DiscussionComposer,
	type ActiveComposer,
	type CreateComposerState,
	type EditComposerState,
	type ReplyComposerState
} from './composer.svelte';
import { DiscussionReads } from './reads.svelte';
import type {
	DiscussionAccess,
	DiscussionAnchor,
	DiscussionCommand,
	DiscussionList,
	DiscussionMessage,
	DiscussionThread,
	DiscussionWriteResult,
	PublicAuthor
} from '../validators';

export type {
	ActiveComposer,
	CreateComposerState,
	EditComposerState,
	ReplyComposerState
} from './composer.svelte';
export type { DiscussionAccess, DiscussionMessage, DiscussionThread } from '../validators';
export type DiscussionAuthor = PublicAuthor;

export type DiscussionStoreOptions = {
	policy?: () => { readOnly: boolean; generation?: number };
	buyerName?: () => string | null;
	missingSellerName?: () => boolean;
	sessionToken?: (signal: AbortSignal) => Promise<string | null>;
	seed?: () => DiscussionList | undefined;
};

export type DeleteMessageResult =
	| { status: 'ignored' }
	| { status: 'deleted' }
	| { status: 'error'; message: string; definite: boolean };

const CONFIRMED_CREATE_TTL_MS = 10_000;

/**
 * Single-audience discussion store combining LiveQuery (with D01 immediate withdrawal),
 * DiscussionComposer, DiscussionReads, and audience-scoped transport.
 */
export class DiscussionStore {
	readonly reads = new DiscussionReads();
	readonly composerState = new DiscussionComposer();
	deletingMessageId = $state<Id<'discussionMessages'> | null>(null);

	private snapshot = $state.raw<DiscussionList>();
	authorized = $state(false);
	loading = $state(false);
	private feedRetrying = $state(false);
	private feedError = $state<string | null>(null);

	readonly policy: () => { readOnly: boolean; generation?: number };
	readonly buyerName: () => string | null;
	readonly missingSellerName: () => boolean;
	private readonly seed?: () => DiscussionList | undefined;
	private seedRetired = $state(false);
	private readonly sessionToken?: (signal: AbortSignal) => Promise<string | null>;
	private readonly live: LiveQuery<typeof api.discussions.discussions.list>;
	private readonly readAccess: DiscussionAccess;
	private releaseEffects: () => void;

	private viewerIdentity = $state.raw<DiscussionAuthor>();
	private viewerError = $state<string | null>(null);
	private confirmed = $state.raw(emptyConfirmedDiscussionState());
	private confirmedExpireTimer?: ReturnType<typeof setTimeout>;
	private readonly reconciledThreads = $derived(
		this.authorized ? reconcileDiscussionThreads(this.baseThreads, this.confirmed) : this.baseThreads
	);
	private viewerBootstrapped = false;
	private viewerLoad?: {
		generation: number;
		attempt: ReadAttempt;
		promise: Promise<DiscussionAuthor>;
	};
	private attempt?: ReadAttempt;

	active = $state(false);
	private selectedThread = $state<string | null>(null);
	private activityGeneration = 0;
	private alive = true;

	constructor(
		readonly client: ConvexClient,
		readonly access: ScopedDiscussionAccess,
		readonly contentRevision: () => number,
		options: DiscussionStoreOptions = {}
	) {
		this.policy = options.policy ?? (() => ({ readOnly: false }));
		this.buyerName = options.buyerName ?? (() => null);
		this.missingSellerName = options.missingSellerName ?? (() => false);
		this.seed = options.seed;
		this.sessionToken = options.sessionToken;
		this.readAccess = access.kind === 'seller' ? { kind: 'seller', id: access.id } : access;
		this.live = new LiveQuery(client, api.discussions.discussions.list, {
			withdrawOnTimeout: true,
			isCurrent: () => this.alive && this.active,
			onValue: (snapshot) => {
				this.seedRetired = true;
				this.snapshot = snapshot;
				this.loading = false;
				this.feedRetrying = false;
				this.feedError = null;
				this.authorized = true;
				if (snapshot.threads.length > 0) this.bootstrapViewer();
				this.pruneConfirmedWrites();
			},
			onFailure: () => {
				// D01: Withdraw thread visibility, composer, and pending writes immediately before the 350 ms hold.
				this.seedRetired = true;
				this.snapshot = undefined;
				this.authorized = false;
				this.resetAfterDeauthorize();
			},
			onErrorCommitted: (cause, rejected) => {
				this.loading = false;
				this.feedRetrying = false;
				this.feedError = rejected
					? apiErrorMessage(cause, 'Comments are unavailable.')
					: 'Comments are unavailable. Please try again.';
			}
		});
		this.releaseEffects = $effect.root(() => {
			let lastReadOnly: boolean | undefined;
			$effect(() => {
				const active = this.active;
				const authorized = this.authorized;
				const readOnly = this.readOnly;
				void this.policyVersion;
				untrack(() => {
					if (!active) {
						lastReadOnly = undefined;
						return;
					}
					if (readOnly) {
						if (lastReadOnly === false) {
							this.attempt?.abort();
							this.attempt = undefined;
							this.composerState.reset();
							this.deletingMessageId = null;
							if (this.selectedThread === 'composer') this.selectedThread = null;
						}
					} else if (authorized && this.baseThreads.length > 0) {
						this.bootstrapViewer();
					}
					lastReadOnly = readOnly;
				});
			});
		});
	}

	get activeComposer(): ActiveComposer | null {
		return this.composerState.active;
	}
	get isSeller() {
		return this.access.kind === 'seller';
	}
	perspective(): 'buyer' | 'seller' {
		return this.access.kind;
	}
	get policyVersion() {
		return this.policy().generation ?? 0;
	}

	private bootstrapViewer() {
		if (this.active && !this.readOnly && !this.viewerBootstrapped) {
			this.viewerBootstrapped = true;
			void this.loadViewer();
		}
	}

	private get activeSeed() {
		return this.active && !this.authorized && !this.seedRetired && !this.feedError
			? this.seed?.()
			: undefined;
	}
	get seeded() {
		return this.activeSeed !== undefined;
	}
	private get baseThreads() {
		return this.authorized
			? (this.snapshot?.threads ?? [])
			: (this.activeSeed?.threads ?? []);
	}
	private get feedViewer() {
		return this.authorized ? (this.snapshot?.viewer ?? null) : null;
	}
	get threads() {
		return this.reconciledThreads;
	}
	get viewer() {
		const viewer = this.isSeller ? (this.feedViewer ?? undefined) : this.viewerIdentity;
		return viewer?.buyer ? { ...viewer, name: this.buyerName() || 'Buyer' } : viewer;
	}
	get readOnly() {
		return this.policy().readOnly;
	}
	get viewerKey() {
		return this.readOnly ? undefined : this.viewer?.key;
	}
	get composer(): CreateComposerState | null {
		return this.composerState.create(this.readOnly, this.authorized);
	}
	get replyingTo(): Id<'discussionThreads'> | null {
		return this.composerState.replyingTo(this.readOnly);
	}
	get editingMessage(): Id<'discussionMessages'> | null {
		return this.composerState.editingMessage(this.readOnly);
	}
	get hasVisibleRail() {
		return Boolean(this.threads.length || this.composer);
	}
	get error() {
		return (!this.readOnly && this.viewerError) || this.feedError || null;
	}
	get selected() {
		return this.readOnly && this.selectedThread === 'composer' ? null : this.selectedThread;
	}
	set selected(id: string | null) {
		if (this.readOnly && id === 'composer') return;
		if (this.selectedThread !== id) this.composerState.onSelectionChange(id);
		this.selectedThread = id;
	}

	replyComposer(id: Id<'discussionThreads'>): ReplyComposerState | undefined {
		return this.composerState.replyFor(id);
	}

	editComposer(id: Id<'discussionMessages'>): EditComposerState | undefined {
		return this.composerState.editFor(id);
	}

	isDeleting(id: Id<'discussionMessages'>) {
		return this.deletingMessageId === id;
	}

	private clearConfirmedExpireTimer() {
		clearTimeout(this.confirmedExpireTimer);
		this.confirmedExpireTimer = undefined;
	}

	private clearConfirmed() {
		this.clearConfirmedExpireTimer();
		this.confirmed = emptyConfirmedDiscussionState();
	}

	private syncConfirmedExpireTimer(minDelay = 0) {
		this.clearConfirmedExpireTimer();
		if (!this.alive || !this.active) return;
		const earliest = earliestPendingCreationAt(this.confirmed);
		if (earliest === null) return;
		const delay = Math.max(minDelay, earliest + CONFIRMED_CREATE_TTL_MS - Date.now());
		this.confirmedExpireTimer = setTimeout(() => {
			this.confirmedExpireTimer = undefined;
			if (!this.alive || !this.active || !this.authorized) return;
			const connected =
				typeof this.client.connectionState === 'function'
					? this.client.connectionState().isWebSocketConnected
					: true;
			if (connected) {
				this.confirmed = pruneConfirmedWrites(
					this.confirmed,
					this.baseThreads,
					Date.now() - CONFIRMED_CREATE_TTL_MS
				);
				this.syncConfirmedExpireTimer();
			} else {
				this.syncConfirmedExpireTimer(CONFIRMED_CREATE_TTL_MS);
			}
		}, delay);
	}

	private recordConfirmed(write: ConfirmedDiscussionWrite) {
		this.confirmed = pruneConfirmedWrites(
			recordConfirmedWrite(this.confirmed, write),
			this.baseThreads
		);
		this.syncConfirmedExpireTimer();
	}

	private pruneConfirmedWrites() {
		this.confirmed = pruneConfirmedWrites(
			this.confirmed,
			this.baseThreads,
			Date.now() - CONFIRMED_CREATE_TTL_MS
		);
		this.syncConfirmedExpireTimer();
	}

	private startFeed(isRetry = false) {
		if (isRetry) this.seedRetired = true;
		this.snapshot = undefined;
		this.authorized = false;
		this.loading = true;
		this.feedRetrying = isRetry;
		this.feedError = null;
		this.live.start({ access: this.readAccess }, isRetry);
	}

	private stopFeed() {
		this.live.stop();
		this.snapshot = undefined;
		this.authorized = false;
		this.loading = false;
		this.feedRetrying = false;
	}

	setActive(active: boolean) {
		if (!this.alive || this.active === active) return;
		this.active = active;
		this.activityGeneration++;
		if (!active) {
			this.stopFeed();
			this.attempt?.abort();
			this.attempt = undefined;
			this.viewerLoad?.attempt.abort();
			this.viewerLoad = undefined;
			this.reads.configure();
			this.composerState.reset();
			this.deletingMessageId = null;
			this.selectedThread = null;
			this.viewerBootstrapped = false;
			this.clearConfirmed();
			return;
		}
		this.startFeed(false);
		if (this.authorized && this.baseThreads.length > 0) this.bootstrapViewer();
	}

	private resetAfterDeauthorize() {
		this.activityGeneration++;
		this.reads.configure();
		this.attempt?.abort();
		this.attempt = undefined;
		this.viewerLoad?.attempt.abort();
		this.viewerLoad = undefined;
		this.viewerIdentity = undefined;
		this.viewerError = null;
		this.viewerBootstrapped = false;
		this.composerState.reset();
		this.selectedThread = null;
		this.deletingMessageId = null;
		this.clearConfirmed();
	}

	retry() {
		if (!this.active) return;
		if (!this.readOnly && this.viewerError) void this.loadViewer();
		if (!this.feedRetrying && (this.feedError || !this.authorized)) this.startFeed(true);
	}

	captureWriteAccess() {
		const activityGeneration = this.activityGeneration;
		const policyGeneration = this.policy().generation;
		return () =>
			this.alive &&
			this.active &&
			this.authorized &&
			!this.readOnly &&
			activityGeneration === this.activityGeneration &&
			policyGeneration === this.policy().generation;
	}

	closeEditors() {
		this.composerState.closeEditors();
	}
	collapseReply(threadId: Id<'discussionThreads'>) {
		this.composerState.collapseReply(threadId);
	}
	collapseEdit(messageId: Id<'discussionMessages'>) {
		this.composerState.collapseEdit(messageId);
	}
	collapseCreate() {
		if (this.composerState.collapseCreate() && this.selectedThread === 'composer')
			this.selectedThread = null;
	}

	openReply(threadId: Id<'discussionThreads'>) {
		if (!this.composerState.openReply(threadId, this.readOnly)) return;
		this.selectedThread = threadId;
		if (!this.viewer) void this.loadViewer();
	}

	openEdit(message: DiscussionMessage, threadId: Id<'discussionThreads'>) {
		if (!this.composerState.openEdit(message, threadId, this.readOnly)) return;
		this.selectedThread = threadId;
	}

	begin(anchor: DiscussionAnchor) {
		if (!this.composerState.beginCreate(anchor, this.contentRevision(), this.readOnly)) return;
		this.selectedThread = 'composer';
		if (!this.viewer) void this.loadViewer();
	}

	updateComposerText(text: string) {
		this.composerState.updateText(text, this.readOnly);
	}

	async loadViewer() {
		const current = this.captureWriteAccess();
		if (!current()) return;
		const generation = this.activityGeneration;
		this.attempt?.abort();
		const attempt = (this.attempt = new ReadAttempt(15_000));
		try {
			let promise: Promise<DiscussionAuthor>;
			if (this.access.kind === 'buyer') {
				const token = this.access.token;
				let load = this.viewerLoad;
				if (!load || load.generation !== generation) {
					const loadAttempt = new ReadAttempt(15_000);
					promise = (
						postBuyerDiscussion(
							'/api/buyer/discussions/viewer',
							{ token },
							loadAttempt.signal,
							current,
							this.sessionToken
						) as Promise<DiscussionAuthor>
					).finally(() => loadAttempt.complete());
					load = this.viewerLoad = { generation, attempt: loadAttempt, promise };
					const owned = load;
					const release = () => {
						if (this.viewerLoad === owned) this.viewerLoad = undefined;
					};
					void promise.then(release, release);
				}
				promise = load.promise;
			} else {
				const viewer = this.feedViewer;
				if (!viewer) throw new Error('Comments are unavailable. Please try again.');
				promise = Promise.resolve(viewer);
			}
			const viewer = await waitForRead(promise, attempt.signal);
			if (this.attempt !== attempt || !current()) return;
			this.viewerIdentity = viewer;
			this.viewerBootstrapped = true;
			this.viewerError = null;
		} catch (error) {
			if (this.attempt !== attempt || !current()) return;
			this.viewerIdentity = undefined;
			this.viewerError =
				error instanceof Error ? error.message : 'Comments are unavailable. Try again.';
		} finally {
			attempt.complete();
		}
	}

	private async write(
		command: DiscussionCommand,
		operationId: string
	): Promise<DiscussionWriteResult> {
		const current = this.captureWriteAccess();
		const result = await sendDiscussionWrite({
			access: this.access,
			command,
			operationId,
			canDispatch: current,
			writeSeller: (args) => this.client.mutation(api.discussions.discussions.write, args),
			sessionToken: this.sessionToken
		});
		if (this.access.kind === 'buyer' && current() && typeof result.authorKey === 'string') {
			const authorKey = result.authorKey;
			this.viewerIdentity = this.viewerIdentity
				? { ...this.viewerIdentity, key: authorKey }
				: {
						key: authorKey,
						name: this.buyerName() || 'Buyer',
						avatarUrl: null,
						buyer: true
					};
			this.viewerBootstrapped = true;
			this.viewerError = null;
		}
		return result;
	}

	async submit() {
		const composer = this.composer;
		if (!composer || composer.busy || !validDiscussionText(composer.text)) return;
		const current = this.captureWriteAccess();
		const text = composer.text;
		const anchor = $state.snapshot(composer.anchor);
		const contentRevision = composer.contentRevision;
		const operationId = composer.operationId;
		composer.busy = true;
		composer.awaitingConfirmation = true;
		composer.error = null;
		try {
			const result = await this.write(
				{ kind: 'create', anchor, contentRevision, text },
				operationId
			);
			if (current()) {
				const author = this.viewer;
				if (author) {
					this.recordConfirmed({
						kind: 'create',
						thread: {
							id: result.threadId,
							contentRevision,
							anchor,
							root: {
								id: result.messageId,
								text,
								revision: 1,
								author,
								createdAt: Date.now(),
								operationId
							},
							replies: []
						}
					});
				}
				if (this.composerState.active === composer) {
					this.composerState.clearIfCurrent(composer);
					if (this.selectedThread === 'composer') this.selectedThread = result.threadId;
				}
			}
		} catch (error) {
			if (current() && this.composerState.active === composer) {
				this.composerState.setSubmissionError(
					composer,
					error,
					'We couldn’t post this message. Try again.'
				);
			}
		} finally {
			composer.busy = false;
		}
	}

	async submitReply(id: Id<'discussionThreads'>) {
		const composer = this.replyComposer(id);
		if (this.readOnly || !composer || composer.busy || !validDiscussionText(composer.text)) return;
		const current = this.captureWriteAccess();
		const text = composer.text;
		const operationId = composer.operationId;
		composer.busy = true;
		composer.awaitingConfirmation = true;
		composer.error = null;
		try {
			const result = await this.write({ kind: 'reply', threadId: id, text }, operationId);
			if (current()) {
				const author = this.viewer;
				if (author) {
					this.recordConfirmed({
						kind: 'reply',
						threadId: result.threadId,
						message: {
							id: result.messageId,
							text,
							revision: 1,
							author,
							createdAt: Date.now(),
							operationId
						}
					});
				}
				this.composerState.clearIfCurrent(composer);
			}
		} catch (error) {
			if (current() && this.composerState.active === composer) {
				this.composerState.setSubmissionError(composer, error, 'We couldn’t reply. Try again.');
			}
		} finally {
			composer.busy = false;
		}
	}

	async submitEdit(id: Id<'discussionMessages'>) {
		const composer = this.editComposer(id);
		if (this.readOnly || !composer || composer.busy) return;
		const current = this.captureWriteAccess();
		const { expected, text, operationId } = composer;
		composer.busy = true;
		composer.awaitingConfirmation = true;
		composer.error = null;
		try {
			const result = await this.write(
				{ kind: 'edit', messageId: id, expectedRevision: expected, text },
				operationId
			);
			if (current()) {
				this.recordConfirmed({
					kind: 'edit',
					threadId: result.threadId,
					messageId: result.messageId,
					text,
					revision: expected + 1
				});
				this.composerState.clearIfCurrent(composer);
			}
		} catch (error) {
			if (current() && this.composerState.active === composer) {
				this.composerState.setSubmissionError(
					composer,
					error,
					'We couldn’t save this message. Try again.'
				);
			}
		} finally {
			composer.busy = false;
		}
	}

	async deleteMessage(
		message: DiscussionMessage,
		threadId: Id<'discussionThreads'>,
		reply: boolean,
		operationId: string = crypto.randomUUID()
	): Promise<DeleteMessageResult> {
		if (this.readOnly || this.deletingMessageId || this.composerState.busy)
			return { status: 'ignored' };
		const current = this.captureWriteAccess();
		this.deletingMessageId = message.id;
		try {
			const result = await this.write(
				{
					kind: 'delete',
					messageId: message.id,
					expectedRevision: message.revision,
					target: reply ? 'reply' : 'thread'
				},
				operationId
			);
			if (!current()) return { status: 'ignored' };
			this.recordConfirmed(
				reply
					? {
							kind: 'delete',
							target: 'reply',
							threadId: result.threadId,
							messageId: result.messageId
						}
					: { kind: 'delete', target: 'thread', threadId: result.threadId }
			);
			if (!reply && this.selectedThread === result.threadId) this.selectedThread = null;
			this.composerState.clearIfDeleted(message.id, result.threadId, reply);
			return { status: 'deleted' };
		} catch (error) {
			if (!current()) return { status: 'ignored' };
			return {
				status: 'error',
				message:
					error instanceof Error && !(error instanceof ConvexError)
						? error.message
						: apiErrorMessage(error, 'We couldn’t delete this message. Try again.'),
				definite: isDefiniteDiscussionError(error)
			};
		} finally {
			if (current() && this.deletingMessageId === message.id) this.deletingMessageId = null;
		}
	}

	destroy() {
		this.setActive(false);
		this.alive = false;
		this.releaseEffects();
		this.live.dispose();
		this.feedError = null;
		this.composerState.reset();
		this.deletingMessageId = null;
		this.clearConfirmed();
	}
}
