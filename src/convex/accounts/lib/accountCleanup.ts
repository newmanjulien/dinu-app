import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { liveProfile, membershipForProfile } from './auth';
import { deleteUserPreferences } from './preferences';
import { ACCOUNT_DELETION_BATCH_SIZE } from './deletionPolicy';
import { cleanupBudget } from '../../platform/lib/cleanup';
import { drainPendingUploads } from '../../platform/lib/storage';
import type { AccountCleanupJob } from '../../platform/lib/cleanupJobs';

async function holdForCompany(
	ctx: MutationCtx,
	job: AccountCleanupJob,
	companyId: Id<'companies'>
) {
	await ctx.db.patch('deletionTombstones', job.tombstoneId, { recoveryCompanyId: companyId });
}
/** Reversible pauses retain setup; permanent cleanup or a live successor releases the hold. */
export async function releaseRecoveryHold(ctx: MutationCtx, job: AccountCleanupJob) {
	const tombstone = await ctx.db.get('deletionTombstones', job.tombstoneId);
	if (!tombstone) throw new Error('Account cleanup is missing its permanent identity fence.');
	if (!tombstone.recoveryCompanyId) return 'ready' as const;
	const company = await ctx.db.get('companies', tombstone.recoveryCompanyId);
	if (
		company &&
		company.deletion?.status !== 'cleaning' &&
		!(await liveProfile(ctx, company.ownerProfileId))
	)
		return false;
	await ctx.db.patch('deletionTombstones', tombstone._id, { recoveryCompanyId: undefined });
	await ctx.db.patch('cleanupJobs', job._id, { successorCursor: null });
	return 'released' as const;
}

export async function drainAccount(
	ctx: MutationCtx,
	job: AccountCleanupJob
): Promise<{ done: boolean; held?: boolean }> {
	const profileId = job.profileId;
	const budget = cleanupBudget(ctx);
	if (!(await drainPendingUploads(ctx, { kind: 'profile', profileId }, budget)))
		return { done: false };
	// Remove current identity-linked visits and their receipts before the profile.
	const activityDone = await budget.drain(
		'buyerActivityOpenings',
		ctx.db
			.query('buyerActivityOpenings')
			.withIndex('by_profileId', (q) => q.eq('profileId', profileId)),
		{
			beforeDelete: (opening) =>
				budget.drain(
					'buyerActivityReceipts',
					ctx.db
						.query('buyerActivityReceipts')
						.withIndex('by_openingId_and_itemId', (q) => q.eq('openingId', opening._id))
				)
		}
	);
	if (!activityDone) {
		return { done: false };
	}
	const recovery = await releaseRecoveryHold(ctx, job);
	if (!recovery) return { done: false, held: true };
	const successorCursor = recovery === 'released' ? null : job.successorCursor;
	const membership = await membershipForProfile(ctx, profileId);
	const owned = await ctx.db
		.query('companies')
		.withIndex('by_ownerProfileId', (q) => q.eq('ownerProfileId', profileId))
		.first();
	if (owned?.deletion?.status === 'deleting') {
		await holdForCompany(ctx, job, owned._id);
		return { done: false, held: true };
	}
	if (owned && !owned.deletion) {
		const candidates = await ctx.db
			.query('memberships')
			.withIndex('by_companyId', (q) => q.eq('companyId', owned._id))
			.paginate({
				cursor: successorCursor,
				numItems: ACCOUNT_DELETION_BATCH_SIZE,
				maximumRowsRead: ACCOUNT_DELETION_BATCH_SIZE,
				maximumBytesRead: 1024 * 1024
			});
		let successor;
		for (const candidate of candidates.page) {
			if (candidate.profileId !== profileId && (await liveProfile(ctx, candidate.profileId))) {
				successor = candidate;
				break;
			}
		}
		if (!successor && !candidates.isDone) {
			await ctx.db.patch('cleanupJobs', job._id, {
				successorCursor: candidates.continueCursor
			});
			return { done: false };
		}
		if (!successor) {
			// Do not convert a company into an inaccessible, ownerless record. The
			// deleted account is retained only until an operator assigns a live owner.
			await holdForCompany(ctx, job, owned._id);
			return { done: false, held: true };
		}
		await ctx.db.patch('memberships', successor._id, { role: 'admin' });
		await ctx.db.patch('companies', owned._id, { ownerProfileId: successor.profileId });
		await ctx.db.patch('cleanupJobs', job._id, { successorCursor: null });
		// Resolve every surviving owned company before erasing profile-owned resources.
		return { done: false };
	}
	const bookings = await ctx.db
		.query('csmBookings')
		.withIndex('by_profileId', (q) => q.eq('profileId', profileId))
		.take(ACCOUNT_DELETION_BATCH_SIZE);
	for (const booking of bookings) {
		const company =
			booking.mode === 'setup' ? await ctx.db.get('companies', booking.companyId) : null;
		// Setup belongs to the surviving company. Transfer its opaque ownership reference,
		// including ambiguous sends, instead of deleting the block and permitting a duplicate POST.
		if (company && company.deletion?.status !== 'cleaning') {
			if (company.ownerProfileId && company.ownerProfileId !== profileId)
				await ctx.db.patch('csmBookings', booking._id, { profileId: company.ownerProfileId });
			else {
				await holdForCompany(ctx, job, company._id);
				return { done: false, held: true };
			}
		} else await ctx.db.delete('csmBookings', booking._id);
	}
	if (bookings.length === ACCOUNT_DELETION_BATCH_SIZE) {
		return { done: false };
	}
	if (membership) {
		await ctx.db.delete('memberships', membership._id);
	}
	const profile = await ctx.db.get('profiles', profileId);
	await deleteUserPreferences(ctx, profileId);
	if (profile) {
		await ctx.db.delete('profiles', profile._id);
	}
	if (profile?.avatarId) await ctx.storage.delete(profile.avatarId);
	return { done: true };
}
