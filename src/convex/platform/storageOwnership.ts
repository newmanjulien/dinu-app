import { apiError } from './lib/apiErrors';
import { v } from 'convex/values';
import { internalMutation } from '../_generated/server';
import { internal } from '../_generated/api';
import { availableCompany, liveProfile } from '../accounts/lib/auth';
import { discardPendingFile, pendingUploadOwner, PENDING_UPLOAD_TTL_MS } from './lib/storage';

export const register = internalMutation({
	args: { fileId: v.id('_storage'), owner: pendingUploadOwner },
	returns: v.null(),
	handler: async (ctx, { fileId, owner }) => {
		const live =
			owner.kind === 'company'
				? await availableCompany(ctx, owner.companyId)
				: await liveProfile(ctx, owner.profileId);
		if (!live || !(await ctx.db.system.get('_storage', fileId)))
			throw apiError('UNAVAILABLE', 'This upload is unavailable.');
		const existing = await ctx.db
			.query('pendingUploads')
			.withIndex('by_fileId', (q) => q.eq('fileId', fileId))
			.unique();
		if (existing) throw new Error('Upload already registered.');
		await ctx.db.insert('pendingUploads', {
			fileId,
			owner,
			expiresAt: Date.now() + PENDING_UPLOAD_TTL_MS
		});
		return null;
	}
});

export const discardFile = internalMutation({
	args: { fileId: v.id('_storage') },
	returns: v.null(),
	handler: async (ctx, { fileId }) => {
		await discardPendingFile(ctx, fileId);
		return null;
	}
});

/** Fixed-cutoff pages contain only unadopted uploads; adopted files follow their owner's lifecycle. */
export const expire = internalMutation({
	args: { cutoff: v.optional(v.number()), cursor: v.optional(v.string()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		const cutoff = args.cutoff ?? Date.now();
		const page = await ctx.db
			.query('pendingUploads')
			.withIndex('by_expiresAt', (q) => q.lte('expiresAt', cutoff))
			.paginate({
				cursor: args.cursor ?? null,
				numItems: 25,
				maximumRowsRead: 25,
				maximumBytesRead: 1024 * 1024
			});
		for (const upload of page.page) {
			await ctx.db.delete('pendingUploads', upload._id);
			await ctx.storage.delete(upload.fileId);
		}
		if (!page.isDone)
			await ctx.scheduler.runAfter(0, internal.platform.storageOwnership.expire, {
				cutoff,
				cursor: page.continueCursor
			});
		return null;
	}
});
