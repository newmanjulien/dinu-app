import { untrack } from 'svelte';
import type { ConvexClient } from 'convex/browser';
import { ConvexError, type Infer } from 'convex/values';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { ReadAttempt, waitForRead } from '../../data/attempt';
import { convexErrorMessage } from '$lib/data/convex-error';
import { validDiscussionText } from '../limits';
import {
	earliestPendingCreationAt,
	emptyConfirmedDiscussionState,
	pruneConfirmedWrites,
	reconcileDiscussionThreads,
	recordConfirmedWrite,
	type ConfirmedDiscussionWrite
} from '../reconcile';
import { DiscussionReads } from './reads.svelte';
import { DiscussionReadState } from './read-state.svelte';
import type {
	DiscussionAccess,
	DiscussionAnchor,
	DiscussionCommand,
	DiscussionMessage,
	DiscussionThread,
	DiscussionWriteResult,
	PublicAuthor
} from '../validators';

export type { DiscussionAccess, DiscussionMessage, DiscussionThread } from '../validators';
export type DiscussionAuthor = PublicAuthor;

export type DiscussionSessionOptions = {
	policy?: () => { readOnly: boolean; generation?: number };
	buyerName?: () => string | null;
	missingSellerName?: () => boolean;
	sessionToken?: (signal: AbortSignal) => Promise<string | null>;
};

export type CreateComposerState = {
	kind: 'create';
	anchor: DiscussionAnchor;
	contentRevision: number;
	operationId: string;
	text: string;
	busy: boolean;
	awaitingConfirmation: boolean;
	error: string | null;
};

export type ReplyComposerState = {
	kind: 'reply';
	threadId: Id<'discussionThreads'>;
	operationId: string;
	text: string;
	busy: boolean;
	awaitingConfirmation: boolean;
	error: string | null;
};

export type EditComposerState = {
	kind: 'edit';
	messageId: Id<'discussionMessages'>;
	threadId: Id<'discussionThreads'>;
	expected: number;
	operationId: string;
	text: string;
	busy: boolean;
	awaitingConfirmation: boolean;
	error: string | null;
};

export type ActiveComposer = CreateComposerState | ReplyComposerState | EditComposerState;

export type DeleteMessageResult =
	| { status: 'ignored' }
	| { status: 'deleted' }
	| { status: 'error'; message: string; definite: boolean };

class DiscussionRequestError extends Error {
	constructor(
		message: string,
		readonly status?: number
	) {
		super(message);
	}
}

function isDefiniteDiscussionError(error: unknown) {
	if (error instanceof ConvexError) return true;
	if (error instanceof DiscussionRequestError && error.status !== undefined) {
		return (
			error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429
		);
	}
	return false;
}

const UNCERTAIN_WRITE_MESSAGE =
	'Couldn’t confirm this message. Retry to check whether it was saved before editing.';
const CONFIRMED_CREATE_TTL_MS = 10_000;

/** Single-audience discussion session: buyer sessions use HTTP ingress; seller sessions use Convex directly. */
export class DiscussionSession {
	readonly reads = new DiscussionReads();
	activeComposer = $state<ActiveComposer | null>(null);
	deletingMessageId = $state<Id<'discussionMessages'> | null>(null);

	readonly feed: DiscussionReadState;
	readonly policy: () => { readOnly: boolean; generation?: number };
	readonly buyerName: () => string | null;
	readonly missingSellerName: () => boolean;
	private readonly sessionToken?: (signal: AbortSignal) => Promise<string | null>;
	private stopAccess: () => void;
	private releaseEffects: () => void;

	private viewerIdentity = $state.raw<DiscussionAuthor>();
	private viewerError = $state<string | null>(null);
	private confirmed = $state.raw(emptyConfirmedDiscussionState());
	private confirmedExpireTimer?: ReturnType<typeof setTimeout>;
	private readonly reconciledThreads = $derived(
		this.authorized ? reconcileDiscussionThreads(this.baseThreads, this.confirmed) : []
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
		readonly access:
			| Extract<DiscussionAccess, { kind: 'buyer' }>
			| (Extract<DiscussionAccess, { kind: 'seller' }> & { membershipId: Id<'memberships'> }),
		readonly contentRevision: () => number,
		options: DiscussionSessionOptions = {}
	) {
		this.policy = options.policy ?? (() => ({ readOnly: false }));
		this.buyerName = options.buyerName ?? (() => null);
		this.missingSellerName = options.missingSellerName ?? (() => false);
		this.sessionToken = options.sessionToken;
		this.feed = new DiscussionReadState(
			client,
			access.kind === 'seller' ? { kind: 'seller', id: access.id } : access
		);
		this.stopAccess = this.feed.onAccess(
			() => {
				this.bootstrapViewer();
				this.pruneConfirmedWrites();
			},
			() => this.resetAfterDeauthorize()
		);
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
							this.activeComposer = null;
							this.deletingMessageId = null;
							if (this.selectedThread === 'composer') this.selectedThread = null;
						}
					} else if (authorized) {
						this.bootstrapViewer();
					}
					lastReadOnly = readOnly;
				});
			});
		});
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

	private get baseThreads() {
		return this.feed.threads;
	}
	get threads() {
		return this.reconciledThreads;
	}
	get authorized() {
		return this.feed.authorized;
	}
	get loading() {
		return this.feed.loading;
	}
	get viewer() {
		const viewer = this.isSeller ? (this.feed.viewer ?? undefined) : this.viewerIdentity;
		return viewer?.buyer ? { ...viewer, name: this.buyerName() || 'Buyer' } : viewer;
	}
	get readOnly() {
		return this.policy().readOnly;
	}
	get viewerKey() {
		return this.readOnly ? undefined : this.viewer?.key;
	}
	get composer(): CreateComposerState | null {
		return !this.readOnly && this.authorized && this.activeComposer?.kind === 'create'
			? this.activeComposer
			: null;
	}
	get replyingTo(): Id<'discussionThreads'> | null {
		return !this.readOnly && this.activeComposer?.kind === 'reply'
			? this.activeComposer.threadId
			: null;
	}
	get editingMessage(): Id<'discussionMessages'> | null {
		return !this.readOnly && this.activeComposer?.kind === 'edit'
			? this.activeComposer.messageId
			: null;
	}
	get hasVisibleRail() {
		return Boolean(this.feed.pendingFirstPage || this.threads.length || this.composer);
	}
	get error() {
		return (!this.readOnly && this.viewerError) || this.feed.error || null;
	}
	get selected() {
		return this.readOnly && this.selectedThread === 'composer' ? null : this.selectedThread;
	}
	set selected(id: string | null) {
		if (this.readOnly && id === 'composer') return;
		if (
			this.selectedThread !== id &&
			!this.activeComposer?.busy &&
			!this.activeComposer?.awaitingConfirmation
		) {
			if (this.activeComposer?.kind === 'create' && id !== 'composer') this.activeComposer = null;
			else if (this.activeComposer?.kind === 'reply' && this.activeComposer.threadId !== id)
				this.activeComposer = null;
			else if (this.activeComposer?.kind === 'edit' && this.activeComposer.threadId !== id)
				this.activeComposer = null;
		}
		this.selectedThread = id;
	}

	replyComposer(id: Id<'discussionThreads'>): ReplyComposerState | undefined {
		return this.activeComposer?.kind === 'reply' && this.activeComposer.threadId === id
			? this.activeComposer
			: undefined;
	}

	editComposer(id: Id<'discussionMessages'>): EditComposerState | undefined {
		return this.activeComposer?.kind === 'edit' && this.activeComposer.messageId === id
			? this.activeComposer
			: undefined;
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
					this.feed.threads,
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
			this.feed.threads
		);
		this.syncConfirmedExpireTimer();
	}

	private pruneConfirmedWrites() {
		this.confirmed = pruneConfirmedWrites(
			this.confirmed,
			this.feed.threads,
			Date.now() - CONFIRMED_CREATE_TTL_MS
		);
		this.syncConfirmedExpireTimer();
	}

	setActive(active: boolean) {
		if (!this.alive || this.active === active) return;
		this.active = active;
		this.activityGeneration++;
		if (!active) {
			this.feed.setActive(false);
			this.attempt?.abort();
			this.attempt = undefined;
			this.viewerLoad?.attempt.abort();
			this.viewerLoad = undefined;
			this.reads.configure();
			this.activeComposer = null;
			this.deletingMessageId = null;
			this.selectedThread = null;
			this.viewerBootstrapped = false;
			this.clearConfirmed();
			return;
		}
		this.feed.setActive(true);
		if (this.authorized) this.bootstrapViewer();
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
		this.activeComposer = null;
		this.selectedThread = null;
		this.deletingMessageId = null;
		this.clearConfirmed();
	}

	retry() {
		if (!this.active) return;
		if (!this.readOnly && this.viewerError) void this.loadViewer();
		this.feed.retry();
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

	private requireWriteAccess(current: () => boolean) {
		if (!current()) throw new Error('The discussion view changed. Reopen it and try again.');
	}

	closeEditors() {
		if (
			this.activeComposer &&
			this.activeComposer.kind !== 'create' &&
			!this.activeComposer.busy &&
			!this.activeComposer.awaitingConfirmation
		)
			this.activeComposer = null;
	}

	collapseReply(threadId: Id<'discussionThreads'>) {
		if (
			this.activeComposer?.kind === 'reply' &&
			this.activeComposer.threadId === threadId &&
			!this.activeComposer.busy &&
			!this.activeComposer.awaitingConfirmation
		)
			this.activeComposer = null;
	}

	collapseEdit(messageId: Id<'discussionMessages'>) {
		if (
			this.activeComposer?.kind === 'edit' &&
			this.activeComposer.messageId === messageId &&
			!this.activeComposer.busy &&
			!this.activeComposer.awaitingConfirmation
		)
			this.activeComposer = null;
	}

	collapseCreate() {
		if (
			this.activeComposer?.kind === 'create' &&
			!this.activeComposer.busy &&
			!this.activeComposer.awaitingConfirmation
		) {
			this.activeComposer = null;
			if (this.selectedThread === 'composer') this.selectedThread = null;
		}
	}

	openReply(threadId: Id<'discussionThreads'>) {
		if (this.readOnly || this.activeComposer?.busy || this.activeComposer?.awaitingConfirmation)
			return;
		this.selectedThread = threadId;
		if (this.activeComposer?.kind === 'reply' && this.activeComposer.threadId === threadId) return;
		this.activeComposer = {
			kind: 'reply',
			threadId,
			operationId: crypto.randomUUID(),
			text: '',
			busy: false,
			awaitingConfirmation: false,
			error: null
		};
		if (!this.viewer) void this.loadViewer();
	}

	openEdit(message: DiscussionMessage, threadId: Id<'discussionThreads'>) {
		if (this.readOnly || this.activeComposer?.busy || this.activeComposer?.awaitingConfirmation)
			return;
		this.selectedThread = threadId;
		if (this.activeComposer?.kind === 'edit' && this.activeComposer.messageId === message.id)
			return;
		this.activeComposer = {
			kind: 'edit',
			messageId: message.id,
			threadId,
			expected: message.revision,
			operationId: crypto.randomUUID(),
			text: message.text,
			busy: false,
			awaitingConfirmation: false,
			error: null
		};
	}

	begin(anchor: DiscussionAnchor) {
		if (this.readOnly || this.activeComposer?.busy || this.activeComposer?.awaitingConfirmation)
			return;
		if (this.activeComposer?.kind === 'create') {
			const sameTarget =
				this.activeComposer.contentRevision === this.contentRevision() &&
				JSON.stringify(this.activeComposer.anchor) === JSON.stringify(anchor);
			if (sameTarget) {
				this.selectedThread = 'composer';
				if (!this.viewer) void this.loadViewer();
				return;
			}
		}
		this.activeComposer = {
			kind: 'create',
			anchor,
			contentRevision: this.contentRevision(),
			operationId: crypto.randomUUID(),
			text: '',
			busy: false,
			awaitingConfirmation: false,
			error: null
		};
		this.selectedThread = 'composer';
		if (!this.viewer) void this.loadViewer();
	}

	updateComposerText(text: string) {
		const composer = this.activeComposer;
		if (this.readOnly || !composer || composer.busy || composer.awaitingConfirmation) return;
		if (composer.text !== text) {
			composer.text = text;
			composer.operationId = crypto.randomUUID();
		}
		composer.error = null;
	}

	private async buyerRequest(
		path: '/api/buyer/discussions' | '/api/buyer/discussions/viewer',
		body: unknown,
		signal: AbortSignal,
		canDispatch: () => boolean
	) {
		try {
			this.requireWriteAccess(canDispatch);
			let token: string | null = null;
			if (this.sessionToken) {
				try {
					token = await this.sessionToken(signal);
				} catch {
					token = null;
				}
			}
			signal.throwIfAborted();
			this.requireWriteAccess(canDispatch);
			const response = await fetch(path, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					...(token ? { Authorization: `Bearer ${token}` } : {})
				},
				credentials: 'same-origin',
				cache: 'no-store',
				body: JSON.stringify(body),
				signal
			});
			const result: unknown = await response.json().catch(() => null);
			if (!response.ok)
				throw Object.assign(
					new Error(
						result &&
							typeof result === 'object' &&
							'message' in result &&
							typeof result.message === 'string'
							? result.message
							: 'We couldn’t save this message. Try again.'
					),
					{ status: response.status }
				);
			if (!result || typeof result !== 'object')
				throw new Error('We couldn’t save this message. Try again.');
			return result;
		} catch (error) {
			throw new DiscussionRequestError(
				error instanceof Error ? error.message : 'We couldn’t save this message. Try again.',
				error instanceof Error && 'status' in error && typeof error.status === 'number'
					? error.status
					: undefined
			);
		}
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
						this.buyerRequest(
							'/api/buyer/discussions/viewer',
							{ token },
							loadAttempt.signal,
							current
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
				this.requireWriteAccess(current);
				const viewer = this.feed.viewer;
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
		this.requireWriteAccess(current);
		if (command.kind !== 'delete' && !validDiscussionText(command.text))
			throw new Error('Enter a message of 20,000 characters or fewer.');
		if (this.access.kind === 'seller') {
			return await waitForRead(
				this.client.mutation(api.discussions.discussions.write, {
					membershipId: this.access.membershipId,
					id: this.access.id,
					operationId,
					command
				}),
				AbortSignal.timeout(15_000)
			);
		}
		const result = (await this.buyerRequest(
			'/api/buyer/discussions',
			{
				kind: 'write',
				token: this.access.token,
				operationId,
				command
			},
			AbortSignal.timeout(15_000),
			current
		)) as DiscussionWriteResult & { authorKey?: string };
		if (current() && typeof result.authorKey === 'string') {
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

	private setSubmissionError(composer: ActiveComposer, error: unknown, fallback: string) {
		if (isDefiniteDiscussionError(error)) {
			composer.awaitingConfirmation = false;
			composer.operationId = crypto.randomUUID();
			composer.error =
				error instanceof Error && !(error instanceof ConvexError)
					? error.message
					: convexErrorMessage(error, fallback);
		} else {
			composer.error = UNCERTAIN_WRITE_MESSAGE;
		}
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
				if (this.activeComposer === composer) {
					this.activeComposer = null;
					if (this.selectedThread === 'composer') this.selectedThread = result.threadId;
				}
			}
		} catch (error) {
			if (current() && this.activeComposer === composer) {
				this.setSubmissionError(composer, error, 'We couldn’t post this message. Try again.');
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
				if (this.activeComposer === composer) this.activeComposer = null;
			}
		} catch (error) {
			if (current() && this.activeComposer === composer) {
				this.setSubmissionError(composer, error, 'We couldn’t reply. Try again.');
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
				if (this.activeComposer === composer) this.activeComposer = null;
			}
		} catch (error) {
			if (current() && this.activeComposer === composer) {
				this.setSubmissionError(composer, error, 'We couldn’t save this message. Try again.');
			}
		} finally {
			composer.busy = false;
		}
	}

	async deleteMessage(
		message: Infer<typeof import('../validators').discussionMessage>,
		threadId: Id<'discussionThreads'>,
		reply: boolean,
		operationId: string = crypto.randomUUID()
	): Promise<DeleteMessageResult> {
		if (this.readOnly || this.deletingMessageId || this.activeComposer?.busy)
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
			if (
				(this.activeComposer?.kind === 'edit' && this.activeComposer.messageId === message.id) ||
				(!reply &&
					(this.activeComposer?.kind === 'reply' || this.activeComposer?.kind === 'edit') &&
					this.activeComposer.threadId === result.threadId)
			) {
				this.activeComposer = null;
			}
			return { status: 'deleted' };
		} catch (error) {
			if (!current()) return { status: 'ignored' };
			return {
				status: 'error',
				message:
					error instanceof Error && !(error instanceof ConvexError)
						? error.message
						: convexErrorMessage(error, 'We couldn’t delete this message. Try again.'),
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
		this.stopAccess();
		this.feed.destroy();
		this.activeComposer = null;
		this.deletingMessageId = null;
		this.clearConfirmed();
	}
}
