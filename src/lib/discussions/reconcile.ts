import type { Id } from '../../convex/_generated/dataModel';
import type { DiscussionMessage, DiscussionThread } from './validators';

export type ConfirmedDiscussionWrite =
	| {
			kind: 'create';
			thread: DiscussionThread;
	  }
	| {
			kind: 'reply';
			threadId: Id<'discussionThreads'>;
			message: DiscussionMessage;
	  }
	| {
			kind: 'edit';
			threadId: Id<'discussionThreads'>;
			messageId: Id<'discussionMessages'>;
			text: string;
			revision: number;
	  }
	| {
			kind: 'delete';
			target: 'thread';
			threadId: Id<'discussionThreads'>;
	  }
	| {
			kind: 'delete';
			target: 'reply';
			threadId: Id<'discussionThreads'>;
			messageId: Id<'discussionMessages'>;
	  };

type ConfirmedCreatedThread = {
	readonly thread: DiscussionThread;
	readonly confirmedAt: number;
};

type ConfirmedCreatedReply = {
	readonly message: DiscussionMessage;
	readonly confirmedAt: number;
};

type ConfirmedEdit = {
	readonly threadId: Id<'discussionThreads'>;
	readonly text: string;
	readonly revision: number;
};

export type ConfirmedDiscussionState = {
	readonly createdThreads: ReadonlyMap<Id<'discussionThreads'>, ConfirmedCreatedThread>;
	readonly createdReplies: ReadonlyMap<Id<'discussionThreads'>, readonly ConfirmedCreatedReply[]>;
	readonly editedMessages: ReadonlyMap<Id<'discussionMessages'>, ConfirmedEdit>;
	readonly deletedThreads: ReadonlySet<Id<'discussionThreads'>>;
	readonly deletedMessages: ReadonlySet<Id<'discussionMessages'>>;
};

const EMPTY_STATE: ConfirmedDiscussionState = {
	createdThreads: new Map(),
	createdReplies: new Map(),
	editedMessages: new Map(),
	deletedThreads: new Set(),
	deletedMessages: new Set()
};

export function emptyConfirmedDiscussionState(): ConfirmedDiscussionState {
	return EMPTY_STATE;
}

export function hasConfirmedDiscussionState(state: ConfirmedDiscussionState): boolean {
	return (
		state.createdThreads.size > 0 ||
		state.createdReplies.size > 0 ||
		state.editedMessages.size > 0 ||
		state.deletedThreads.size > 0 ||
		state.deletedMessages.size > 0
	);
}

export function earliestPendingCreationAt(state: ConfirmedDiscussionState): number | null {
	let earliest: number | null = null;
	for (const entry of state.createdThreads.values()) {
		if (earliest === null || entry.confirmedAt < earliest) earliest = entry.confirmedAt;
	}
	for (const replies of state.createdReplies.values()) {
		for (const entry of replies) {
			if (earliest === null || entry.confirmedAt < earliest) earliest = entry.confirmedAt;
		}
	}
	return earliest;
}

export function recordConfirmedWrite(
	state: ConfirmedDiscussionState,
	write: ConfirmedDiscussionWrite,
	confirmedAt: number = Date.now()
): ConfirmedDiscussionState {
	switch (write.kind) {
		case 'create': {
			if (state.deletedThreads.has(write.thread.id)) return state;
			const createdThreads = new Map(state.createdThreads);
			createdThreads.set(write.thread.id, { thread: write.thread, confirmedAt });
			return { ...state, createdThreads };
		}
		case 'reply': {
			if (state.deletedThreads.has(write.threadId) || state.deletedMessages.has(write.message.id))
				return state;
			const existing = state.createdReplies.get(write.threadId);
			if (existing?.some((entry) => entry.message.id === write.message.id)) return state;
			const createdReplies = new Map(state.createdReplies);
			const nextEntry: ConfirmedCreatedReply = { message: write.message, confirmedAt };
			createdReplies.set(write.threadId, existing ? [...existing, nextEntry] : [nextEntry]);
			return { ...state, createdReplies };
		}
		case 'edit': {
			if (state.deletedThreads.has(write.threadId) || state.deletedMessages.has(write.messageId))
				return state;
			const existing = state.editedMessages.get(write.messageId);
			if (existing && existing.revision >= write.revision) return state;
			const editedMessages = new Map(state.editedMessages);
			editedMessages.set(write.messageId, {
				threadId: write.threadId,
				text: write.text,
				revision: write.revision
			});
			return { ...state, editedMessages };
		}
		case 'delete': {
			if (write.target === 'thread') {
				const deletedThreads = new Set(state.deletedThreads);
				deletedThreads.add(write.threadId);
				let createdThreads = state.createdThreads;
				if (createdThreads.has(write.threadId)) {
					const next = new Map(createdThreads);
					next.delete(write.threadId);
					createdThreads = next;
				}
				let createdReplies = state.createdReplies;
				if (createdReplies.has(write.threadId)) {
					const next = new Map(createdReplies);
					next.delete(write.threadId);
					createdReplies = next;
				}
				let editedMessages = state.editedMessages;
				for (const entry of editedMessages.values()) {
					if (entry.threadId !== write.threadId) continue;
					const next = new Map<Id<'discussionMessages'>, ConfirmedEdit>();
					for (const [id, edit] of editedMessages) {
						if (edit.threadId !== write.threadId) next.set(id, edit);
					}
					editedMessages = next;
					break;
				}
				return { ...state, createdThreads, createdReplies, editedMessages, deletedThreads };
			}
			const deletedMessages = new Set(state.deletedMessages);
			deletedMessages.add(write.messageId);
			let createdReplies = state.createdReplies;
			const pendingReplies = createdReplies.get(write.threadId);
			if (pendingReplies?.some((entry) => entry.message.id === write.messageId)) {
				const next = new Map(createdReplies);
				const remaining = pendingReplies.filter((entry) => entry.message.id !== write.messageId);
				if (remaining.length) next.set(write.threadId, remaining);
				else next.delete(write.threadId);
				createdReplies = next;
			}
			let editedMessages = state.editedMessages;
			if (editedMessages.has(write.messageId)) {
				const next = new Map(editedMessages);
				next.delete(write.messageId);
				editedMessages = next;
			}
			return { ...state, createdReplies, editedMessages, deletedMessages };
		}
	}
}

export function pruneConfirmedWrites(
	state: ConfirmedDiscussionState,
	baseThreads: readonly DiscussionThread[],
	expireCreatedBefore?: number
): ConfirmedDiscussionState {
	if (
		state.createdThreads.size === 0 &&
		state.createdReplies.size === 0 &&
		state.editedMessages.size === 0
	)
		return state;

	const baseThreadIds = new Set<Id<'discussionThreads'>>();
	const baseMessageRevisions = new Map<Id<'discussionMessages'>, number>();
	for (const thread of baseThreads) {
		baseThreadIds.add(thread.id);
		baseMessageRevisions.set(thread.root.id, thread.root.revision);
		for (const reply of thread.replies) {
			baseMessageRevisions.set(reply.id, reply.revision);
		}
	}

	let changed = false;

	let createdThreads = state.createdThreads;
	if (createdThreads.size > 0) {
		let next: Map<Id<'discussionThreads'>, ConfirmedCreatedThread> | undefined;
		for (const [threadId, entry] of createdThreads) {
			if (
				baseThreadIds.has(threadId) ||
				state.deletedThreads.has(threadId) ||
				(expireCreatedBefore !== undefined && entry.confirmedAt <= expireCreatedBefore)
			) {
				if (!next) {
					next = new Map(createdThreads);
					changed = true;
				}
				next.delete(threadId);
			}
		}
		if (next) createdThreads = next;
	}

	let createdReplies = state.createdReplies;
	if (createdReplies.size > 0) {
		let next: Map<Id<'discussionThreads'>, readonly ConfirmedCreatedReply[]> | undefined;
		for (const [threadId, replies] of createdReplies) {
			const parentExists =
				!state.deletedThreads.has(threadId) &&
				(baseThreadIds.has(threadId) || createdThreads.has(threadId));
			if (!parentExists) {
				if (!next) {
					next = new Map(createdReplies);
					changed = true;
				}
				next.delete(threadId);
				continue;
			}
			const remaining = replies.filter(
				(entry) =>
					!baseMessageRevisions.has(entry.message.id) &&
					!state.deletedMessages.has(entry.message.id) &&
					(expireCreatedBefore === undefined || entry.confirmedAt > expireCreatedBefore)
			);
			if (remaining.length !== replies.length) {
				if (!next) {
					next = new Map(createdReplies);
					changed = true;
				}
				if (remaining.length) next.set(threadId, remaining);
				else next.delete(threadId);
			}
		}
		if (next) createdReplies = next;
	}

	let editedMessages = state.editedMessages;
	if (editedMessages.size > 0) {
		let pendingMessageIds: Set<Id<'discussionMessages'>> | undefined;
		const hasPendingMessage = (messageId: Id<'discussionMessages'>) => {
			if (!pendingMessageIds) {
				pendingMessageIds = new Set();
				for (const entry of createdThreads.values()) pendingMessageIds.add(entry.thread.root.id);
				for (const replies of createdReplies.values()) {
					for (const entry of replies) pendingMessageIds.add(entry.message.id);
				}
			}
			return pendingMessageIds.has(messageId);
		};
		let next: Map<Id<'discussionMessages'>, ConfirmedEdit> | undefined;
		for (const [messageId, edit] of editedMessages) {
			const baseRevision = baseMessageRevisions.get(messageId);
			const keep =
				!state.deletedThreads.has(edit.threadId) &&
				!state.deletedMessages.has(messageId) &&
				(baseRevision !== undefined ? baseRevision < edit.revision : hasPendingMessage(messageId));
			if (!keep) {
				if (!next) {
					next = new Map(editedMessages);
					changed = true;
				}
				next.delete(messageId);
			}
		}
		if (next) editedMessages = next;
	}

	if (!changed) return state;
	const nextState: ConfirmedDiscussionState = {
		...state,
		createdThreads,
		createdReplies,
		editedMessages
	};
	return hasConfirmedDiscussionState(nextState) ? nextState : EMPTY_STATE;
}

export function reconcileDiscussionThreads(
	baseThreads: DiscussionThread[],
	state: ConfirmedDiscussionState
): DiscussionThread[] {
	if (!hasConfirmedDiscussionState(state)) return baseThreads;

	const applyEdit = (message: DiscussionMessage): DiscussionMessage => {
		const edit = state.editedMessages.get(message.id);
		return edit && message.revision < edit.revision
			? { ...message, text: edit.text, revision: edit.revision }
			: message;
	};

	const applyReplies = (
		threadId: Id<'discussionThreads'>,
		replies: DiscussionMessage[]
	): DiscussionMessage[] => {
		const pending = state.createdReplies.get(threadId);
		if (state.deletedMessages.size === 0 && state.editedMessages.size === 0 && !pending)
			return replies;
		let next: DiscussionMessage[] | undefined;
		let seen: Set<Id<'discussionMessages'>> | undefined;
		for (let i = 0; i < replies.length; i++) {
			const reply = replies[i];
			if (state.deletedMessages.has(reply.id)) {
				next ??= replies.slice(0, i);
				continue;
			}
			if (pending) {
				seen ??= new Set();
				seen.add(reply.id);
			}
			const updated = applyEdit(reply);
			if (updated !== reply) next ??= replies.slice(0, i);
			next?.push(updated);
		}
		if (pending) {
			for (const entry of pending) {
				if (state.deletedMessages.has(entry.message.id) || seen?.has(entry.message.id)) continue;
				next ??= replies.slice();
				next.push(applyEdit(entry.message));
			}
		}
		return next ?? replies;
	};

	let next: DiscussionThread[] | undefined;
	const seenThreads =
		state.createdThreads.size > 0 ? new Set<Id<'discussionThreads'>>() : undefined;
	for (let i = 0; i < baseThreads.length; i++) {
		const thread = baseThreads[i];
		if (state.deletedThreads.has(thread.id)) {
			next ??= baseThreads.slice(0, i);
			continue;
		}
		seenThreads?.add(thread.id);
		const root = applyEdit(thread.root);
		const replies = applyReplies(thread.id, thread.replies);
		if (root !== thread.root || replies !== thread.replies) {
			next ??= baseThreads.slice(0, i);
			next.push({ ...thread, root, replies });
		} else {
			next?.push(thread);
		}
	}

	if (state.createdThreads.size > 0) {
		for (const [threadId, entry] of state.createdThreads) {
			if (state.deletedThreads.has(threadId) || seenThreads?.has(threadId)) continue;
			next ??= baseThreads.slice();
			const root = applyEdit(entry.thread.root);
			const replies = applyReplies(threadId, entry.thread.replies);
			next.push(
				root === entry.thread.root && replies === entry.thread.replies
					? entry.thread
					: { ...entry.thread, root, replies }
			);
		}
	}

	return next ?? baseThreads;
}
