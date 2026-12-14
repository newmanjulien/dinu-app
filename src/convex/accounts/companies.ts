import { apiError } from '../platform/lib/apiErrors';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import { internalMutation, mutation, type MutationCtx } from '../_generated/server';
import {
	liveProfile,
	membershipForProfile,
	requireAccount,
	requireCompany,
	requireMembership,
	requirePermission
} from './lib/auth';
import { revokeInvitation } from './invitations';
import { emailAddress } from '../email/lib/validators';
import { normalizedName } from '../platform/lib/names';
import { setupBooking } from '../csm/lib/bookings';
export const create = mutation({
	args: { name: v.string() },
	returns: v.id('companies'),
	handler: async (ctx, args) => {
		const { identity, profile } = await requireAccount(ctx);
		if (await membershipForProfile(ctx, profile._id))
			throw apiError('PRECONDITION', 'Leave your current company before creating another.');
		const name = args.name.trim();
		if (!name || name.length > 120)
			throw apiError('PAYLOAD_TOO_LARGE', 'Enter a company name of 120 characters or fewer.');
		const companyId = await ctx.db.insert('companies', {
			name,
			hasRepInstructions: false,
			ownerProfileId: profile._id,
			approvalEmail: identity.email.trim().toLowerCase()
		});
		await ctx.db.insert('memberships', {
			companyId,
			profileId: profile._id,
			role: 'admin'
		});
		return companyId;
	}
});
async function targetMember(
	ctx: MutationCtx,
	access: Awaited<ReturnType<typeof requireMembership>>,
	id: Doc<'memberships'>['_id']
) {
	const target = await ctx.db.get('memberships', id);
	if (!target || target.companyId !== access.companyId)
		throw apiError('UNAVAILABLE', 'This colleague is unavailable.');
	return target;
}
export const removeMember = mutation({
	args: { membershipId: v.id('memberships'), targetMembershipId: v.id('memberships') },
	returns: v.null(),
	handler: async (ctx, args) => {
		const access = await requirePermission(ctx, 'manageMembers', args.membershipId);
		const target = await targetMember(ctx, access, args.targetMembershipId);
		if (target.profileId === access.company.ownerProfileId)
			throw apiError('FORBIDDEN', 'The owner must transfer ownership first.');
		if (target._id === access.membershipId)
			throw apiError('VALIDATION', 'Use Leave company to leave.');
		const profile = await ctx.db.get('profiles', target.profileId);
		if (profile) {
			const invitation = await ctx.db
				.query('invitations')
				.withIndex('by_companyId_and_normalizedEmail_and_status', (q) =>
					q
						.eq('companyId', access.companyId)
						.eq('normalizedEmail', profile.email.trim().toLowerCase())
						.eq('status', 'pending')
				)
				.unique();
			if (invitation) await revokeInvitation(ctx, invitation);
		}
		await ctx.db.delete('memberships', target._id);
		return null;
	}
});
export const transferOwnership = mutation({
	args: { membershipId: v.id('memberships'), targetMembershipId: v.id('memberships') },
	returns: v.null(),
	handler: async (ctx, args) => {
		const access = await requirePermission(ctx, 'manageOwnership', args.membershipId);
		const target = await targetMember(ctx, access, args.targetMembershipId);
		if (!(await liveProfile(ctx, target.profileId)))
			throw apiError('UNAVAILABLE', 'This colleague is unavailable.');
		await ctx.db.patch('memberships', target._id, { role: 'admin' });
		await ctx.db.patch('companies', access.companyId, { ownerProfileId: target.profileId });
		return null;
	}
});
export const leave = mutation({
	args: { membershipId: v.id('memberships') },
	returns: v.null(),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx, args.membershipId);
		if (access.isOwner)
			throw apiError('FORBIDDEN', 'Transfer ownership to a colleague before leaving.');
		await ctx.db.delete('memberships', access.membershipId);
		return null;
	}
});

export const recoverOwner = internalMutation({
	args: { companyId: v.id('companies'), profileId: v.id('profiles') },
	returns: v.null(),
	handler: async (ctx, args) => {
		const company = await requireCompany(ctx, args.companyId);
		const replacement = await liveProfile(ctx, args.profileId);
		if (!replacement) throw apiError('FORBIDDEN', 'Recovery requires a live replacement owner.');
		const priorOwnerId = company.ownerProfileId;
		if (priorOwnerId && (await liveProfile(ctx, priorOwnerId)))
			throw apiError('NOT_FOUND', 'Recovery requires a deleted or missing company owner.');
		const replacementMembership = await membershipForProfile(ctx, replacement._id);
		if (replacementMembership && replacementMembership.companyId !== company._id)
			throw apiError('FORBIDDEN', 'The replacement owner already belongs to another company.');
		if (replacementMembership) {
			await ctx.db.patch('memberships', replacementMembership._id, { role: 'admin' });
		} else {
			await ctx.db.insert('memberships', {
				companyId: company._id,
				profileId: replacement._id,
				role: 'admin'
			});
		}
		await ctx.db.patch('companies', company._id, { ownerProfileId: replacement._id });
		const setup = await setupBooking(ctx, company._id);
		if (setup && !(await liveProfile(ctx, setup.profileId)))
			await ctx.db.patch('csmBookings', setup._id, { profileId: replacement._id });
		// Resume every held cleanup, including a departed setup creator whose owner was also missing.
		await ctx.runMutation(internal.accounts.deletion.resumeRecoveredCompany, {
			companyId: company._id
		});

		return null;
	}
});

export const setName = mutation({
	args: { membershipId: v.id('memberships'), name: v.string() },
	returns: v.null(),
	handler: async (ctx, args) => {
		const access = await requirePermission(ctx, 'editCompanyProfile', args.membershipId);
		const value = normalizedName(args.name, 120);
		if (access.company.name !== value)
			await ctx.db.patch('companies', access.companyId, { name: value });
		return null;
	}
});

export const setApprovalEmail = mutation({
	args: { membershipId: v.id('memberships'), email: v.string() },
	returns: v.null(),
	handler: async (ctx, args) => {
		const access = await requirePermission(ctx, 'editCompanyProfile', args.membershipId);
		const email = emailAddress(args.email);
		if (access.company.approvalEmail !== email)
			await ctx.db.patch('companies', access.companyId, { approvalEmail: email });
		return null;
	}
});
