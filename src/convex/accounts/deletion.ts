import { apiError } from '../platform/lib/apiErrors';
import { paginationResultValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { internalMutation, internalQuery, query } from '../_generated/server';
import { liveProfile, membershipForProfile, requireProfile } from './lib/auth';
import { confirmAccountDeletion } from './companyDeletion';
import {
	ACCOUNT_DELETION_BATCH_SIZE,
	DELETING_RECOVERY_DELAY,
	MEMBERSHIP_ELIGIBILITY_SCAN_LIMIT,
	RECONCILIATION_PAGE_SIZE
} from './lib/deletionPolicy';
import { deletionIdentity } from './lib/deletionValidators';
import { accountDeletionKey } from '../platform/lib/cleanupValidators';
import { ensureCleanupScheduled, scheduleCleanup } from '../platform/lib/cleanupJobs';
import { releaseRecoveryHold } from './lib/accountCleanup';

const deletionMode = v.union(
	v.literal('account'),
	v.literal('accountAndCompany'),
	v.literal('transferOwnership')
);
async function deletionOptions(ctx: QueryCtx) {
	const profile = await requireProfile(ctx);
	const membership = await membershipForProfile(ctx, profile._id);
	const company = membership ? await ctx.db.get('companies', membership.companyId) : null;
	if (!membership || !company)
		throw new ConvexError({
			code: 'membership-revoked',
			message: 'Your company access has changed. Reload to continue.'
		});
	const owned = await ctx.db
		.query('companies')
		.withIndex('by_ownerProfileId', (q) => q.eq('ownerProfileId', profile._id))
		.first();
	let mode: 'account' | 'accountAndCompany' | 'transferOwnership';
	if (owned && owned._id !== company._id) mode = 'transferOwnership';
	else {
		// The range read conflicts with a concurrent join or leave. Invitations are not members.
		const members = ctx.db
			.query('memberships')
			.withIndex('by_companyId', (q) => q.eq('companyId', company._id));
		let hasColleague = false;
		let scanned = 0;
		for await (const member of members) {
			if (++scanned > MEMBERSHIP_ELIGIBILITY_SCAN_LIMIT)
				throw apiError(
					'CONFLICT',
					'Company membership cleanup is still in progress. Try again shortly.'
				);
			if (member.profileId !== profile._id && (await liveProfile(ctx, member.profileId))) {
				hasColleague = true;
				break;
			}
		}
		mode = hasColleague ? (owned ? 'transferOwnership' : 'account') : 'accountAndCompany';
	}
	const marker = company.deletion;
	const hold: 'none' | 'inProgress' | 'deleting' | 'cleaning' = !marker
		? 'none'
		: marker.status === 'deleting' &&
			  marker.issuer === profile.issuer &&
			  marker.clerkId === profile.clerkId
			? marker.inFlight
				? 'inProgress'
				: 'deleting'
			: 'cleaning';
	return {
		profile,
		mode,
		companyId: company._id,
		companyName: company.name,
		marker,
		hold
	};
}
export const options = query({
	args: {},
	returns: v.object({
		mode: deletionMode,
		companyId: v.id('companies'),
		companyName: v.string(),
		hold: v.union(
			v.literal('none'),
			v.literal('inProgress'),
			v.literal('deleting'),
			v.literal('cleaning')
		)
	}),
	handler: async (ctx) => {
		const { profile: _profile, marker: _marker, ...options } = await deletionOptions(ctx);
		return options;
	}
});
const executionArgs = {
	mode: v.union(v.literal('account'), v.literal('accountAndCompany')),
	companyId: v.id('companies'),
	confirmation: v.string(),
	executionId: v.string(),
	retryHold: v.optional(v.boolean())
};
const executionHold = v.object({
	id: v.id('companies'),
	executionId: v.string()
});
export const beginExecution = internalMutation({
	args: executionArgs,
	returns: v.object({
		issuer: v.string(),
		clerkId: v.string(),
		hold: v.union(executionHold, v.null())
	}),
	handler: async (ctx, args) => {
		const options = await deletionOptions(ctx);
		if (options.mode === 'transferOwnership')
			throw apiError('FORBIDDEN', 'Transfer company ownership before deleting your account.');
		if (args.mode !== options.mode || args.companyId !== options.companyId)
			throw apiError(
				'CONFLICT',
				'Your company membership changed. Review the deletion confirmation again.'
			);
		const existing = options.marker;
		const ownsActiveHold =
			existing?.status === 'deleting' &&
			existing.issuer === options.profile.issuer &&
			existing.clerkId === options.profile.clerkId;
		if (args.retryHold) {
			if (!ownsActiveHold || options.mode !== 'accountAndCompany')
				throw apiError('VALIDATION', 'There is no pending deletion to retry.');
		} else {
			const phrase =
				options.mode === 'accountAndCompany'
					? 'delete my account and company'
					: 'delete my account';
			if (args.confirmation.trim() !== phrase)
				throw apiError('VALIDATION', `Type "${phrase}" to continue.`);
		}
		if (!args.executionId) throw apiError('VALIDATION', 'Invalid deletion request.');
		if (options.mode === 'accountAndCompany') {
			if (existing && !ownsActiveHold)
				throw apiError('CONFLICT', 'Company deletion is already in progress.');
			const requestedAt = Date.now();
			const id = options.companyId;
			await ctx.db.patch('companies', options.companyId, {
				deletion: {
					status: 'deleting',
					inFlight: true,
					executionId: args.executionId,
					requestedAt,
					issuer: options.profile.issuer,
					clerkId: options.profile.clerkId
				}
			});
			await ctx.scheduler.runAfter(
				DELETING_RECOVERY_DELAY,
				internal.accounts.clerk.resolveDeleting,
				{
					id,
					executionId: args.executionId
				}
			);
			return {
				issuer: options.profile.issuer,
				clerkId: options.profile.clerkId,
				hold: { id, executionId: args.executionId }
			};
		}
		return {
			issuer: options.profile.issuer,
			clerkId: options.profile.clerkId,
			hold: null
		};
	}
});
export const markExecutionUncertain = internalMutation({
	args: { id: v.id('companies'), executionId: v.string() },
	returns: v.null(),
	handler: async (ctx, args) => {
		const company = await ctx.db.get('companies', args.id);
		const hold = company?.deletion;
		if (hold?.status === 'deleting' && hold.executionId === args.executionId)
			await ctx.db.patch('companies', args.id, { deletion: { ...hold, inFlight: false } });
		return null;
	}
});
export const abortExecution = internalMutation({
	args: { id: v.id('companies'), executionId: v.string() },
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const company = await ctx.db.get('companies', args.id);
		const hold = company?.deletion;
		if (hold?.status !== 'deleting' || hold.executionId !== args.executionId) return false;
		await ctx.db.patch('companies', args.id, { deletion: undefined });
		return true;
	}
});
export const readOwnedHold = internalQuery({
	args: {},
	returns: v.union(
		v.null(),
		v.object({
			id: v.id('companies'),
			executionId: v.string(),
			requestedAt: v.number(),
			inFlight: v.boolean(),
			issuer: v.string(),
			clerkId: v.string(),
			status: v.literal('deleting')
		})
	),
	handler: async (ctx) => {
		const profile = await requireProfile(ctx);
		const company = await ctx.db
			.query('companies')
			.withIndex('by_deletion_issuer_and_deletion_clerkId', (q) =>
				q.eq('deletion.issuer', profile.issuer).eq('deletion.clerkId', profile.clerkId)
			)
			.unique();
		const hold = company?.deletion;
		return company && hold?.status === 'deleting' ? { id: company._id, ...hold } : null;
	}
});
async function markDeleted(ctx: MutationCtx, issuer: string, clerkId: string) {
	const key = accountDeletionKey(issuer, clerkId);
	const tombstone = await ctx.db
		.query('deletionTombstones')
		.withIndex('by_kind_and_key', (q) => q.eq('kind', 'user').eq('key', key))
		.unique();
	if (!tombstone) {
		const profile = await ctx.db
			.query('profiles')
			.withIndex('by_issuer_and_clerkId', (q) => q.eq('issuer', issuer).eq('clerkId', clerkId))
			.unique();
		const deletedAt = Date.now();
		if (profile) await ctx.db.patch('profiles', profile._id, { deletedAt });
		const id = await ctx.db.insert('deletionTombstones', { kind: 'user', key, deletedAt });
		if (profile) {
			const jobId = await ctx.db.insert('cleanupJobs', {
				kind: 'account',
				tombstoneId: id,
				profileId: profile._id,
				generation: 0,
				successorCursor: null
			});
			await scheduleCleanup(ctx, { _id: jobId, generation: 0 });
		}
	} else {
		const job = await ctx.db
			.query('cleanupJobs')
			.withIndex('by_tombstoneId', (q) => q.eq('tombstoneId', tombstone._id))
			.unique();
		if (job?.kind === 'account' && (await releaseRecoveryHold(ctx, job)))
			await ensureCleanupScheduled(ctx, job);
	}
	await confirmAccountDeletion(ctx, issuer, clerkId);
	return null;
}
export const mark = internalMutation({
	args: deletionIdentity.fields,
	returns: v.null(),
	handler: (ctx, { issuer, clerkId }) => markDeleted(ctx, issuer, clerkId)
});
export const markMany = internalMutation({
	args: { identities: v.array(deletionIdentity) },
	returns: v.null(),
	handler: async (ctx, { identities }) => {
		if (identities.length > ACCOUNT_DELETION_BATCH_SIZE)
			throw apiError('PAYLOAD_TOO_LARGE', 'Account reconciliation batch is too large.');
		for (const identity of identities) {
			try {
				await ctx.runMutation(internal.accounts.deletion.mark, identity);
			} catch (error) {
				console.error('Unable to record reconciled account deletion', identity.clerkId, error);
			}
		}
		return null;
	}
});
/** Release operator recovery holds in bounded batches; the queue owns profile erasure. */
export const resumeRecoveredCompany = internalMutation({
	args: { companyId: v.id('companies') },
	returns: v.null(),
	handler: async (ctx, { companyId }) => {
		const company = await ctx.db.get('companies', companyId);
		if (!company || company.deletion || !(await liveProfile(ctx, company.ownerProfileId)))
			return null;
		const tombstones = await ctx.db
			.query('deletionTombstones')
			.withIndex('by_recoveryCompanyId', (q) => q.eq('recoveryCompanyId', companyId))
			.take(ACCOUNT_DELETION_BATCH_SIZE);
		for (const tombstone of tombstones) {
			await ctx.db.patch('deletionTombstones', tombstone._id, { recoveryCompanyId: undefined });
			const job = await ctx.db
				.query('cleanupJobs')
				.withIndex('by_tombstoneId', (q) => q.eq('tombstoneId', tombstone._id))
				.unique();
			if (job?.kind === 'account') {
				await ctx.db.patch('cleanupJobs', job._id, { successorCursor: null });
				await ensureCleanupScheduled(ctx, job);
			}
		}
		if (tombstones.length === ACCOUNT_DELETION_BATCH_SIZE)
			await ctx.scheduler.runAfter(0, internal.accounts.deletion.resumeRecoveredCompany, {
				companyId
			});
		return null;
	}
});
export const registered = internalQuery({
	args: { cursor: v.union(v.string(), v.null()) },
	returns: paginationResultValidator(deletionIdentity),
	handler: async (ctx, { cursor }) => {
		const result = await ctx.db
			.query('profiles')
			.withIndex('by_creation_time')
			.paginate({
				cursor,
				numItems: RECONCILIATION_PAGE_SIZE,
				maximumRowsRead: RECONCILIATION_PAGE_SIZE,
				maximumBytesRead: 2 * 1024 * 1024
			});
		return {
			...result,
			page: result.page.map(({ issuer, clerkId }) => ({ issuer, clerkId }))
		};
	}
});
