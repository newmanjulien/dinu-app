import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { Contract } from '../../contracts/lib/state';
import { activity } from './records';

export const EXPORT_TTL_MS = 60 * 60_000;
export const EXPORT_READ_GRACE_MS = 15 * 60_000;
export const EXPORT_ATTACHMENT_RETENTION_MS = 30 * 24 * 60 * 60_000;

export function retainedUntil(attempt: Doc<'wordExports'>, event: Doc<'hubspotEvents'> | null) {
	return Math.max(attempt.createdAt + EXPORT_TTL_MS, event?.attachmentUntil ?? 0);
}

/** Download activity owns its provider upload and local attachment hold. */
export async function exportEvent(ctx: QueryCtx, attempt: Doc<'wordExports'>) {
	const row = await ctx.db
		.query('hubspotEvents')
		.withIndex('by_attemptId', (q) => q.eq('attemptId', attempt._id))
		.unique();
	if (row && row.companyId !== attempt.companyId)
		throw new Error('Export delivery ownership is invalid.');
	return row;
}

/** Record download activity and attachment retention in the export commit transaction. */
export async function recordDownload(
	ctx: MutationCtx,
	attempt: Doc<'wordExports'>,
	contract: Contract,
	now: number
) {
	const baseExpiry = attempt.createdAt + EXPORT_TTL_MS + EXPORT_READ_GRACE_MS;
	if (!contract.hubspot) return baseExpiry;
	const active = await activity(
		ctx,
		{
			root: { _id: attempt.contractId, companyId: attempt.companyId, title: attempt.title },
			hubspot: contract.hubspot
		},
		attempt.actor,
		attempt.key,
		'downloaded',
		JSON.stringify({
			filename: attempt.filename,
			sha256: attempt.sha256,
			attachmentAvailable: Boolean(attempt.fileId)
		}),
		now,
		attempt._id
	);
	if (!active) return baseExpiry;
	const event = await exportEvent(ctx, attempt);
	if (!event) throw new Error('Export activity is missing.');
	const attachmentUntil = attempt.fileId ? now + EXPORT_ATTACHMENT_RETENTION_MS : undefined;
	await ctx.db.patch('hubspotEvents', event._id, { attachmentUntil });
	return Math.max(attempt.createdAt + EXPORT_TTL_MS, attachmentUntil ?? 0) + EXPORT_READ_GRACE_MS;
}

/** Upload confirmation/uninstall releases the hold while preserving the local download window. */
export async function releaseAttachment(ctx: MutationCtx, event: Doc<'hubspotEvents'>) {
	if (event.attachmentUntil === undefined) return;
	await ctx.db.patch('hubspotEvents', event._id, { attachmentUntil: undefined });
	const attempt = event.attemptId ? await ctx.db.get('wordExports', event.attemptId) : null;
	if (attempt?.fileId !== undefined)
		await ctx.db.patch('wordExports', attempt._id, {
			expiresAt: Math.max(attempt.createdAt + EXPORT_TTL_MS, Date.now()) + EXPORT_READ_GRACE_MS
		});
}
