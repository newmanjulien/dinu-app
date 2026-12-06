'use node';
import { requestClerk } from './lib/clerkRequest';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { ActionCtx } from '../_generated/server';
import { env, internalAction } from '../_generated/server';
import {
	ACCOUNT_DELETION_BATCH_SIZE,
	CLERK_USER_BATCH_SIZE,
	DELETING_RECOVERY_DELAY
} from './lib/deletionPolicy';

async function existingUsers(userIds: string[]) {
	try {
		const filter = new URLSearchParams();
		for (const id of userIds) filter.append('user_id', id);
		const query = new URLSearchParams(filter);
		query.set('limit', String(userIds.length));
		// Clerk's SDK assembles getUserList from these two HTTP endpoints.
		const [response, count] = await Promise.all([
			requestClerk('GET', 'users', query),
			requestClerk('GET', 'users/count', filter)
		]);
		if (
			!Array.isArray(response) ||
			typeof count !== 'object' ||
			count === null ||
			!('total_count' in count) ||
			typeof count.total_count !== 'number' ||
			!Number.isSafeInteger(count.total_count) ||
			count.total_count < 0
		)
			return null;
		const users: string[] = [];
		for (const user of response) {
			if (
				typeof user !== 'object' ||
				user === null ||
				!('id' in user) ||
				typeof user.id !== 'string'
			)
				return null;
			users.push(user.id);
		}
		const existing = new Set(users);
		const requested = new Set(userIds);
		// Missing IDs are evidence only when the entire requested subset is returned.
		if (
			users.length === count.total_count &&
			existing.size === users.length &&
			users.every((id) => requested.has(id))
		)
			return existing;
	} catch {
		// API failures and incomplete responses never establish deletion.
	}
	return null;
}
async function reconcileAccountsPage(ctx: ActionCtx, cursor: string | null) {
	const issuer = env.CLERK_JWT_ISSUER_DOMAIN;
	if (!env.CLERK_SECRET_KEY || !issuer) return;
	const result = await ctx.runQuery(internal.accounts.deletion.registered, { cursor });
	const identities = result.page.filter((identity) => identity.issuer === issuer);
	const userIds = [...new Set(identities.map(({ clerkId }) => clerkId))];
	// Native pagination targets are not provider limits. Bound every request independently.
	for (let i = 0; i < userIds.length; i += CLERK_USER_BATCH_SIZE) {
		const batch = userIds.slice(i, i + CLERK_USER_BATCH_SIZE);
		const existing = await existingUsers(batch);
		if (!existing) continue;
		const missing = batch
			.filter((clerkId) => !existing.has(clerkId))
			.map((clerkId) => ({ issuer, clerkId }));
		// Keep each canonical marker transaction at its existing smaller write bound.
		for (let j = 0; j < missing.length; j += ACCOUNT_DELETION_BATCH_SIZE) {
			try {
				await ctx.runMutation(internal.accounts.deletion.markMany, {
					identities: missing.slice(j, j + ACCOUNT_DELETION_BATCH_SIZE)
				});
			} catch (error) {
				console.error('Unable to record reconciled account deletions', error);
			}
		}
	}
	// A failed batch must not starve later pages; the next daily reconciliation retries it.
	if (!result.isDone)
		await ctx.scheduler.runAfter(0, internal.accounts.clerk.reconcile, {
			cursor: result.continueCursor
		});
}
async function reconcileCompaniesPage(ctx: ActionCtx, cursor: string | null) {
	const issuer = env.CLERK_JWT_ISSUER_DOMAIN;
	if (!env.CLERK_SECRET_KEY || !issuer) return;
	const result = await ctx.runQuery(internal.accounts.companyDeletion.pending, { cursor });
	const records = result.page.filter((record) => record.issuer === issuer);
	const userIds = [...new Set(records.map(({ clerkId }) => clerkId))];
	const cutoff = Date.now() - DELETING_RECOVERY_DELAY;
	for (let i = 0; i < userIds.length; i += CLERK_USER_BATCH_SIZE) {
		const batch = userIds.slice(i, i + CLERK_USER_BATCH_SIZE);
		const existing = await existingUsers(batch);
		if (!existing) continue;
		const missing = batch
			.filter((clerkId) => !existing.has(clerkId))
			.map((clerkId) => ({ issuer, clerkId }));
		for (let j = 0; j < missing.length; j += ACCOUNT_DELETION_BATCH_SIZE) {
			try {
				await ctx.runMutation(internal.accounts.deletion.markMany, {
					identities: missing.slice(j, j + ACCOUNT_DELETION_BATCH_SIZE)
				});
			} catch (error) {
				console.error('Unable to record reconciled company deletions', error);
			}
		}
		const batchSet = new Set(batch);
		for (const record of records) {
			if (!batchSet.has(record.clerkId) || !existing.has(record.clerkId)) continue;
			if (record.requestedAt > cutoff) continue;
			try {
				await ctx.runMutation(internal.accounts.companyDeletion.releaseStaleDeleting, {
					id: record.id,
					executionId: record.executionId
				});
			} catch (error) {
				console.error('Unable to release stale company deletion hold', record.id, error);
			}
		}
	}
	if (!result.isDone)
		await ctx.scheduler.runAfter(0, internal.accounts.clerk.reconcileCompanies, {
			cursor: result.continueCursor
		});
}
export const resolveDeleting = internalAction({
	args: { id: v.id('companies'), executionId: v.string() },
	returns: v.null(),
	handler: async (ctx, args) => {
		const issuer = env.CLERK_JWT_ISSUER_DOMAIN;
		if (!env.CLERK_SECRET_KEY || !issuer) return null;
		const record = await ctx.runQuery(internal.accounts.companyDeletion.getDeleting, {
			id: args.id
		});
		if (!record || record.executionId !== args.executionId || record.issuer !== issuer) return null;
		const existing = await existingUsers([record.clerkId]);
		if (!existing) return null;
		if (!existing.has(record.clerkId)) {
			await ctx.runMutation(internal.accounts.deletion.mark, {
				issuer: record.issuer,
				clerkId: record.clerkId
			});
		} else {
			await ctx.runMutation(internal.accounts.companyDeletion.releaseStaleDeleting, {
				id: record.id,
				executionId: record.executionId
			});
		}
		return null;
	}
});
export const reconcile = internalAction({
	args: { cursor: v.optional(v.union(v.string(), v.null())) },
	returns: v.null(),
	handler: async (ctx, { cursor }) => {
		if (cursor === undefined || cursor === null)
			await ctx.scheduler.runAfter(0, internal.accounts.clerk.reconcileCompanies, {});
		await reconcileAccountsPage(ctx, cursor ?? null);
		return null;
	}
});
export const reconcileCompanies = internalAction({
	args: { cursor: v.optional(v.union(v.string(), v.null())) },
	returns: v.null(),
	handler: async (ctx, { cursor }) => {
		// Ambiguous company deletion holds remain discoverable for both confirmation and release.
		await reconcileCompaniesPage(ctx, cursor ?? null);
		return null;
	}
});
