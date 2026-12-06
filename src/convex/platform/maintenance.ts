import { getFunctionName, type FunctionReference } from 'convex/server';
import { internal } from '../_generated/api';
import { internalMutation, type MutationCtx } from '../_generated/server';
import { v } from 'convex/values';

type MaintenanceTask = FunctionReference<'mutation', 'internal', Record<string, unknown>, null>;

/** Each family owns its bounded continuations in separate transactions. */
async function enqueueMaintenance(ctx: MutationCtx, tasks: MaintenanceTask[]) {
	for (const task of tasks) {
		try {
			await ctx.scheduler.runAfter(0, task, {});
		} catch (error) {
			console.error('Unable to schedule maintenance', getFunctionName(task), error);
		}
	}
}
export const expireEphemeral = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		await enqueueMaintenance(ctx, [
			internal.accounts.invitations.expire,
			internal.exports.contracts.expire,
			internal.hubspot.quotes.expire,
			internal.hubspot.cleanup.expireStates,
			internal.templates.setup.expirePending,
			internal.platform.storageOwnership.expire
		]);
		return null;
	}
});
export const expireDaily = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		await enqueueMaintenance(ctx, [
			internal.platform.operationReceipts.pruneExpired,
			internal.buyer.activity.expire
		]);
		return null;
	}
});
