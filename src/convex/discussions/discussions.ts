import { v } from 'convex/values';
import { internalMutation, internalQuery, mutation, query } from '../_generated/server';
import {
	discussionAccess,
	discussionCommand,
	discussionList,
	markSeenResult,
	publicAuthor,
	seenMessages,
	writeResult
} from '../../lib/discussions/validators';
import { markDiscussionSeen, writeDiscussion } from './lib/commands';
import { DISCUSSION_THREAD_LIMIT, DISCUSSION_MESSAGE_LIMIT } from '../../lib/discussions/limits';
import { buyerDiscussionContext, ownsDiscussion, sellerDiscussionContext } from './lib/context';
import {
	authorView,
	buyerDiscussionActor,
	messageProjector,
	sellerDiscussionActor
} from './lib/service';

export { discussionContext } from './lib/context';

const sellerContextArgs = {
	membershipId: v.id('memberships'),
	id: v.id('contracts')
};

/** One bounded live snapshot, including replies and the authenticated seller author. */
export const list = query({
	args: { access: discussionAccess },
	returns: discussionList,
	handler: async (ctx, { access }) => {
		const resolved =
			access.kind === 'seller'
				? await sellerDiscussionContext(ctx, undefined, access.id)
				: { context: await buyerDiscussionContext(ctx, access.token), access: null };
		const { context } = resolved;
		const [threads, messages] = await Promise.all([
			ctx.db
				.query('discussionThreads')
				.withIndex('by_contractId', (q) => q.eq('contractId', context.root._id))
				.order('desc')
				.take(DISCUSSION_THREAD_LIMIT),
			ctx.db
				.query('discussionMessages')
				.withIndex('by_contractId', (q) => q.eq('contractId', context.root._id))
				.order('desc')
				.take(DISCUSSION_MESSAGE_LIMIT)
		]);
		const project = messageProjector(ctx, context.root);
		// Seed the shared author cache before projecting messages by that same seller.
		const viewer = resolved.access
			? await project.author(sellerDiscussionActor(context.root, resolved.access))
			: null;
		const grouped = new Map<
			string,
			{ root?: (typeof messages)[number]; replies: typeof messages }
		>();
		for (const message of messages.reverse()) {
			if (!ownsDiscussion(context, message)) continue;
			const group = grouped.get(message.threadId) ?? { replies: [] };
			if (message.reply) group.replies.push(message);
			else group.root = message;
			grouped.set(message.threadId, group);
		}
		const projected = await Promise.all(
			threads.reverse().map(async (thread) => {
				const group = grouped.get(thread._id);
				if (!ownsDiscussion(context, thread) || !group?.root) return null;
				const [root, replies] = await Promise.all([
					project.message(group.root),
					Promise.all(group.replies.map(project.message))
				]);
				return {
					id: thread._id,
					contentRevision: thread.contentRevision,
					anchor: thread.anchor,
					root,
					replies
				};
			})
		);
		return {
			viewer,
			threads: projected.filter((thread): thread is NonNullable<typeof thread> => thread !== null)
		};
	}
});

export const markSeen = mutation({
	args: { ...sellerContextArgs, operationId: v.string(), messages: seenMessages },
	returns: markSeenResult,
	handler: async (ctx, args) => {
		const { access, context } = await sellerDiscussionContext(ctx, args.membershipId, args.id);
		return markDiscussionSeen(ctx, context, sellerDiscussionActor(context.root, access), {
			operationId: args.operationId,
			messages: args.messages
		});
	}
});

export const write = mutation({
	args: { ...sellerContextArgs, operationId: v.string(), command: discussionCommand },
	returns: writeResult,
	handler: async (ctx, args) => {
		const { access, context } = await sellerDiscussionContext(ctx, args.membershipId, args.id);
		return writeDiscussion(ctx, context, sellerDiscussionActor(context.root, access), {
			operationId: args.operationId,
			command: args.command
		});
	}
});

const buyerWriteResult = writeResult.extend({ authorKey: v.string() });

/** Only the private secret-authenticated HTTP ingress supplies the HttpOnly buyer cookie. */
export const buyerWrite = internalMutation({
	args: {
		token: v.string(),
		browserToken: v.string(),
		operationId: v.string(),
		command: discussionCommand
	},
	returns: buyerWriteResult,
	handler: async (ctx, args) => {
		const context = await buyerDiscussionContext(ctx, args.token);
		const actor = await buyerDiscussionActor(ctx, context.root, args.browserToken);
		const result = await writeDiscussion(ctx, context, actor, {
			operationId: args.operationId,
			command: args.command
		});
		return { ...result, authorKey: actor.key };
	}
});

export const buyerViewer = internalQuery({
	args: { token: v.string(), browserToken: v.string() },
	returns: publicAuthor,
	handler: async (ctx, args) => {
		const context = await buyerDiscussionContext(ctx, args.token);
		return authorView(
			ctx,
			context.root,
			await buyerDiscussionActor(ctx, context.root, args.browserToken)
		);
	}
});
