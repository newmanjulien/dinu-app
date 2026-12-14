import { apiError } from './apiErrors';
import { v, type Infer } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import type { ActionCtx, MutationCtx } from '../../_generated/server';
import { internal } from '../../_generated/api';
import { cleanupBudget } from './cleanup';

export const pendingUploadOwner = v.union(
	v.object({ kind: v.literal('company'), companyId: v.id('companies') }),
	v.object({ kind: v.literal('profile'), profileId: v.id('profiles') })
);
type UploadOwner = Infer<typeof pendingUploadOwner>;
export const PENDING_UPLOAD_TTL_MS = 5 * 60_000;

function sameOwner(a: UploadOwner, b: UploadOwner) {
	return a.kind === 'company'
		? b.kind === 'company' && a.companyId === b.companyId
		: b.kind === 'profile' && a.profileId === b.profileId;
}
function pendingFile(ctx: MutationCtx, fileId: Id<'_storage'>) {
	return ctx.db
		.query('pendingUploads')
		.withIndex('by_fileId', (q) => q.eq('fileId', fileId))
		.unique();
}

/** Every adopted blob has exactly one owner. Consume its pending claim in the owner's transaction. */
export async function adoptPendingFile(
	ctx: MutationCtx,
	fileId: Id<'_storage'>,
	owner: UploadOwner
) {
	const pending = await pendingFile(ctx, fileId);
	if (!pending || pending.expiresAt <= Date.now() || !sameOwner(pending.owner, owner))
		throw apiError('CONFLICT', 'The uploaded file expired or is unavailable. Upload it again.');
	await ctx.db.delete('pendingUploads', pending._id);
}

/** A missing claim may mean the commit succeeded despite an action error. Never delete adopted bytes. */
export async function discardPendingFile(
	ctx: MutationCtx,
	fileId: Id<'_storage'>,
	owner?: UploadOwner
) {
	const pending = await pendingFile(ctx, fileId);
	if (!pending) return;
	if (owner && !sameOwner(pending.owner, owner))
		throw apiError('UNAVAILABLE', 'This uploaded file is unavailable.');
	await ctx.db.delete('pendingUploads', pending._id);
	await ctx.storage.delete(fileId);
}

/** Register immediately after storing, before passing the file to any adopting mutation. */
export async function storePendingFile(ctx: ActionCtx, blob: Blob, owner: UploadOwner) {
	const fileId = await ctx.storage.store(blob);
	try {
		await ctx.runMutation(internal.platform.storageOwnership.register, { fileId, owner });
	} catch (error) {
		// No adopter has received this ID yet, including when registration's response was lost.
		try {
			await ctx.storage.delete(fileId);
		} catch {
			console.error('Unable to delete an upload after registration failed.');
		}
		throw error;
	}
	return fileId;
}

/** Cleanup failure must not replace the original generation/commit failure. TTL recovery remains. */
export async function discardUpload(ctx: ActionCtx, fileId: Id<'_storage'>) {
	try {
		await ctx.runMutation(internal.platform.storageOwnership.discardFile, { fileId });
	} catch {
		console.error('Unable to discard a pending upload.');
	}
}

export function drainPendingUploads(
	ctx: MutationCtx,
	owner: UploadOwner,
	budget = cleanupBudget(ctx)
) {
	const rows =
		owner.kind === 'company'
			? ctx.db
					.query('pendingUploads')
					.withIndex('by_owner_companyId', (q) => q.eq('owner.companyId', owner.companyId))
			: ctx.db
					.query('pendingUploads')
					.withIndex('by_owner_profileId', (q) => q.eq('owner.profileId', owner.profileId));
	return budget.drain('pendingUploads', rows, {
		afterDelete: (row) => ctx.storage.delete(row.fileId)
	});
}
