import { ConvexError } from 'convex/values';
import type { Id } from '../../../convex/_generated/dataModel';
import { apiErrorMessage } from '$lib/data/convex-error';
import { isDefiniteDiscussionError } from '../transport';
import type { DiscussionAnchor, DiscussionMessage } from '../validators';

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

const UNCERTAIN_WRITE_MESSAGE =
	'Couldn’t confirm this message. Retry to check whether it was saved before editing.';

/** Owns the single active create/reply/edit draft and its idempotent submission state. */
export class DiscussionComposer {
	active = $state<ActiveComposer | null>(null);

	get busy() {
		return Boolean(this.active?.busy);
	}
	get locked() {
		return Boolean(this.active?.busy || this.active?.awaitingConfirmation);
	}

	create(readOnly: boolean, authorized: boolean): CreateComposerState | null {
		return !readOnly && authorized && this.active?.kind === 'create' ? this.active : null;
	}

	replyingTo(readOnly: boolean): Id<'discussionThreads'> | null {
		return !readOnly && this.active?.kind === 'reply' ? this.active.threadId : null;
	}

	editingMessage(readOnly: boolean): Id<'discussionMessages'> | null {
		return !readOnly && this.active?.kind === 'edit' ? this.active.messageId : null;
	}

	replyFor(id: Id<'discussionThreads'>): ReplyComposerState | undefined {
		return this.active?.kind === 'reply' && this.active.threadId === id ? this.active : undefined;
	}

	editFor(id: Id<'discussionMessages'>): EditComposerState | undefined {
		return this.active?.kind === 'edit' && this.active.messageId === id ? this.active : undefined;
	}

	onSelectionChange(nextId: string | null) {
		if (this.locked || !this.active) return;
		if (this.active.kind === 'create' && nextId !== 'composer') this.active = null;
		else if (this.active.kind === 'reply' && this.active.threadId !== nextId) this.active = null;
		else if (this.active.kind === 'edit' && this.active.threadId !== nextId) this.active = null;
	}

	closeEditors() {
		if (this.active && this.active.kind !== 'create' && !this.locked) this.active = null;
	}

	collapseReply(threadId: Id<'discussionThreads'>) {
		if (this.active?.kind === 'reply' && this.active.threadId === threadId && !this.locked)
			this.active = null;
	}

	collapseEdit(messageId: Id<'discussionMessages'>) {
		if (this.active?.kind === 'edit' && this.active.messageId === messageId && !this.locked)
			this.active = null;
	}

	collapseCreate(): boolean {
		if (this.active?.kind === 'create' && !this.locked) {
			this.active = null;
			return true;
		}
		return false;
	}

	openReply(threadId: Id<'discussionThreads'>, readOnly: boolean): boolean {
		if (readOnly || this.locked) return false;
		if (this.active?.kind === 'reply' && this.active.threadId === threadId) return true;
		this.active = {
			kind: 'reply',
			threadId,
			operationId: crypto.randomUUID(),
			text: '',
			busy: false,
			awaitingConfirmation: false,
			error: null
		};
		return true;
	}

	openEdit(
		message: DiscussionMessage,
		threadId: Id<'discussionThreads'>,
		readOnly: boolean
	): boolean {
		if (readOnly || this.locked) return false;
		if (this.active?.kind === 'edit' && this.active.messageId === message.id) return true;
		this.active = {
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
		return true;
	}

	beginCreate(anchor: DiscussionAnchor, contentRevision: number, readOnly: boolean): boolean {
		if (readOnly || this.locked) return false;
		if (this.active?.kind === 'create') {
			const sameTarget =
				this.active.contentRevision === contentRevision &&
				JSON.stringify(this.active.anchor) === JSON.stringify(anchor);
			if (sameTarget) return true;
		}
		this.active = {
			kind: 'create',
			anchor,
			contentRevision,
			operationId: crypto.randomUUID(),
			text: '',
			busy: false,
			awaitingConfirmation: false,
			error: null
		};
		return true;
	}

	updateText(text: string, readOnly: boolean) {
		const composer = this.active;
		if (readOnly || !composer || this.locked) return;
		if (composer.text !== text) {
			composer.text = text;
			composer.operationId = crypto.randomUUID();
		}
		composer.error = null;
	}

	setSubmissionError(composer: ActiveComposer, error: unknown, fallback: string) {
		if (isDefiniteDiscussionError(error)) {
			composer.awaitingConfirmation = false;
			composer.operationId = crypto.randomUUID();
			composer.error =
				error instanceof Error && !(error instanceof ConvexError)
					? error.message
					: apiErrorMessage(error, fallback);
		} else {
			composer.error = UNCERTAIN_WRITE_MESSAGE;
		}
	}

	clearIfDeleted(
		messageId: Id<'discussionMessages'>,
		threadId: Id<'discussionThreads'>,
		reply: boolean
	) {
		if (
			(this.active?.kind === 'edit' && this.active.messageId === messageId) ||
			(!reply &&
				(this.active?.kind === 'reply' || this.active?.kind === 'edit') &&
				this.active.threadId === threadId)
		) {
			this.active = null;
		}
	}

	clearIfCurrent(composer: ActiveComposer) {
		if (this.active === composer) this.active = null;
	}

	reset() {
		this.active = null;
	}
}
