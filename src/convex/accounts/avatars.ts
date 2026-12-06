import { ConvexError, v, type Infer } from 'convex/values';
import { httpAction, internalMutation, internalQuery, type QueryCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { requirePermission, requireMembership } from './lib/auth';
import {
	adoptPendingFile,
	discardUpload,
	pendingUploadOwner,
	storePendingFile
} from '../platform/lib/storage';
import { AVATAR_ERROR, AVATAR_MAX_BYTES, avatarContentType } from './lib/avatar';
import {
	readUploadBody,
	resolveUploadCors,
	uploadResponse,
	uploadPreflightResponse,
	uploadErrorMessage
} from '../platform/lib/uploadHttp';

const uploadArgs = { company: v.boolean(), membershipId: v.id('memberships') };
async function requireAvatarTarget(
	ctx: QueryCtx,
	company: boolean,
	membershipId: Id<'memberships'>
) {
	const access = company
		? await requirePermission(ctx, 'editCompanyProfile', membershipId)
		: await requireMembership(ctx, membershipId);
	return company
		? {
				table: 'companies' as const,
				record: access.company,
				owner: { kind: 'company' as const, companyId: access.companyId }
			}
		: {
				table: 'profiles' as const,
				record: access.profile,
				owner: { kind: 'profile' as const, profileId: access.profile._id }
			};
}
export const authorize = internalQuery({
	args: uploadArgs,
	returns: pendingUploadOwner,
	handler: async (ctx, args): Promise<Infer<typeof pendingUploadOwner>> =>
		(await requireAvatarTarget(ctx, args.company, args.membershipId)).owner
});
export const commit = internalMutation({
	args: { ...uploadArgs, fileId: v.id('_storage') },
	returns: v.null(),
	handler: async (ctx, args) => {
		const target = await requireAvatarTarget(ctx, args.company, args.membershipId);
		if (target.record.avatarId === args.fileId) return null;
		await adoptPendingFile(ctx, args.fileId, target.owner);
		// Keep the discriminated table/ID pair intact. Each old avatar has this single owner.
		if (target.table === 'companies')
			await ctx.db.patch('companies', target.record._id, { avatarId: args.fileId });
		else await ctx.db.patch('profiles', target.record._id, { avatarId: args.fileId });
		if (target.record.avatarId) await ctx.storage.delete(target.record.avatarId);
		return null;
	}
});

export const upload = httpAction(async (ctx, request) => {
	const cors = resolveUploadCors(request);
	if (!cors.ok) return cors.response;
	const reply = (body: unknown, status = 200, extraHeaders?: Record<string, string>) =>
		uploadResponse(cors.headers, body, status, extraHeaders);
	let fileId: Id<'_storage'> | undefined;
	try {
		if (
			!request.headers.get('authorization')?.match(/^Bearer\s+\S+$/i) ||
			!(await ctx.auth.getUserIdentity())
		)
			return reply({ error: 'Log in required.' }, 401);
		const params = new URL(request.url).searchParams;
		const membershipId = params.get('membershipId') as Id<'memberships'> | null;
		const company = params.get('company');
		if (!membershipId || (company !== 'true' && company !== 'false'))
			return reply({ error: 'Company access is required.' }, 400);
		const args = { membershipId, company: company === 'true' };
		let owner: Infer<typeof pendingUploadOwner>;
		try {
			owner = await ctx.runQuery(internal.accounts.avatars.authorize, args);
		} catch (error) {
			return reply(
				{
					error: uploadErrorMessage(error, 'Your company access has changed. Reload to continue.')
				},
				403
			);
		}
		if (Number(request.headers.get('content-length')) > AVATAR_MAX_BYTES)
			return reply({ error: AVATAR_ERROR }, 413);
		const reader = request.body?.getReader();
		if (!reader) return reply({ error: AVATAR_ERROR }, 400);
		const body = await readUploadBody(reader, AVATAR_MAX_BYTES);
		if (!body) return reply({ error: AVATAR_ERROR }, 413);
		const bytes = new Uint8Array(body.size);
		let offset = 0;
		for (const chunk of body.chunks) {
			bytes.set(chunk, offset);
			offset += chunk.length;
		}
		const type = avatarContentType(bytes);
		if (!type) return reply({ error: AVATAR_ERROR }, 400);
		fileId = await storePendingFile(ctx, new Blob([bytes], { type }), owner);
		await ctx.runMutation(internal.accounts.avatars.commit, { ...args, fileId });
		return reply({});
	} catch (error) {
		if (fileId) await discardUpload(ctx, fileId);
		return reply(
			{ error: uploadErrorMessage(error, 'Unable to upload your avatar. Try again.') },
			error instanceof ConvexError ? 409 : 500
		);
	}
});
export const preflight = httpAction(async (_ctx, request) => uploadPreflightResponse(request));
