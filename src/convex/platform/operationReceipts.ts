import { apiError } from './lib/apiErrors';
import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { internalMutation, type MutationCtx, type QueryCtx } from '../_generated/server';
import type { CompanyAccess } from '../accounts/lib/auth';
import { cleanupBudget } from './lib/cleanup';

const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;

export function validateOperationId(id: string) {
	const value = id.trim();
	if (!value || value !== id || value.length > 200)
		throw new ConvexError({ code: 'OPERATION_INVALID', message: 'Invalid operation identity.' });
	return value;
}

export function scopedKey(scope: string, kind: string, id: string) {
	validateOperationId(id);
	return JSON.stringify([scope, kind, id]);
}

export function actionKey(access: CompanyAccess, kind: string, id: string) {
	return scopedKey(access.membershipId, kind, id);
}

export function actorOf(profile: Pick<Doc<'profiles'>, 'name' | 'email'>) {
	return { name: profile.name, email: profile.email };
}

export async function sha256(value: string) {
	return Array.from(
		new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
		(b) => b.toString(16).padStart(2, '0')
	).join('');
}

export async function receipt(ctx: QueryCtx, key: string, inputs: string) {
	const row = await ctx.db
		.query('operationReceipts')
		.withIndex('by_key', (q) => q.eq('key', key))
		.unique();
	if (row && row.inputs !== inputs)
		throw apiError('OPERATION_INVALID', 'This operation was already used with different inputs.');
	return row;
}

export async function remember(
	ctx: MutationCtx,
	companyId: Id<'companies'>,
	key: string,
	inputs: string,
	result: string,
	contractId?: Id<'contracts'>
) {
	return ctx.db.insert('operationReceipts', {
		companyId,
		...(contractId ? { contractId } : {}),
		key,
		inputs,
		result,
		expiresAt: Date.now() + RECEIPT_TTL_MS
	});
}

/**
 * Called only by company erasure; individual contract deletion leaves 24h receipts in place so
 * `contracts.create`, `hubspot.deals`, and `hubspot.quotes` (which read receipts before contract
 * existence) keep their replay fences until TTL expiry.
 */
export async function cleanupCompanyOperations(
	ctx: MutationCtx,
	companyId: Id<'companies'>,
	{ drain } = cleanupBudget(ctx)
) {
	return drain(
		'operationReceipts',
		ctx.db.query('operationReceipts').withIndex('by_companyId', (q) => q.eq('companyId', companyId))
	);
}

/** Daily TTL maintenance excludes company-lifetime template creation fences. */
export const pruneExpired = internalMutation({
	args: { until: v.optional(v.number()) },
	returns: v.null(),
	handler: async (ctx, { until = Date.now() }) => {
		const { drain } = cleanupBudget(ctx);
		const done = await drain(
			'operationReceipts',
			ctx.db
				.query('operationReceipts')
				.withIndex('by_expiresAt', (q) => q.gte('expiresAt', 0).lt('expiresAt', until))
		);
		if (!done)
			await ctx.scheduler.runAfter(0, internal.platform.operationReceipts.pruneExpired, {
				until
			});
		return null;
	}
});
