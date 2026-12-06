import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { accountDeletionKey } from '../../platform/lib/cleanupValidators';
import { assertPermission, type Permission } from './permissions';

export async function verifiedIdentity(ctx: Pick<QueryCtx, 'auth'>) {
	const identity = await ctx.auth.getUserIdentity();
	if (!identity || !identity.email || identity.emailVerified !== true)
		throw new ConvexError({
			code: 'unauthenticated',
			message: 'Log in with a verified email address.'
		});
	return { ...identity, email: identity.email };
}
/** Viewer/initialization may observe a missing profile; all paths reject deleted accounts. */
export async function readAccount(
	ctx: QueryCtx,
	knownIdentity?: Awaited<ReturnType<typeof verifiedIdentity>>
) {
	const identity = knownIdentity ?? (await verifiedIdentity(ctx));
	const profile = await ctx.db
		.query('profiles')
		.withIndex('by_identity', (q) => q.eq('identity', identity.tokenIdentifier))
		.unique();
	const deleted =
		!profile &&
		(await ctx.db
			.query('deletionTombstones')
			.withIndex('by_kind_and_key', (q) =>
				q.eq('kind', 'user').eq('key', accountDeletionKey(identity.issuer, identity.subject))
			)
			.unique());
	if (deleted || profile?.deletedAt !== undefined)
		throw new ConvexError({ code: 'account-deleted', message: 'This account has been deleted.' });
	return { identity, profile };
}
export async function requireAccount(ctx: QueryCtx) {
	const { identity, profile } = await readAccount(ctx);
	if (!profile)
		throw new ConvexError({
			code: 'account-initializing',
			message: 'Your account is still initializing.'
		});
	return { identity, profile };
}
export async function requireProfile(ctx: QueryCtx) {
	return (await requireAccount(ctx)).profile;
}
export function membershipForProfile(ctx: QueryCtx, profileId: Id<'profiles'>) {
	// The indexed unique read participates in the transaction: concurrent joins conflict.
	return ctx.db
		.query('memberships')
		.withIndex('by_profileId', (q) => q.eq('profileId', profileId))
		.unique();
}
/** Optional recognition on public links never initializes an account or a workspace. */
export async function memberForCompany(ctx: QueryCtx, companyId: Id<'companies'>) {
	const identity = await ctx.auth.getUserIdentity();
	if (!identity) return null;
	if (!identity.email || identity.emailVerified !== true) return null;
	const { profile } = await readAccount(ctx, { ...identity, email: identity.email });
	if (!profile) return null;
	const membership = await membershipForProfile(ctx, profile._id);
	return membership?.companyId === companyId ? { profile, membership } : null;
}
export async function requireMembership(ctx: QueryCtx, expectedMembershipId?: Id<'memberships'>) {
	const [{ identity, profile }, supplied] = await Promise.all([
		requireAccount(ctx),
		expectedMembershipId ? ctx.db.get('memberships', expectedMembershipId) : null
	]);
	const membership = expectedMembershipId ? supplied : await membershipForProfile(ctx, profile._id);
	if (!membership || membership.profileId !== profile._id)
		throw new ConvexError({
			code: 'membership-revoked',
			message: 'Your company access has changed. Reload to continue.'
		});
	const company = await requireCompany(ctx, membership.companyId);
	return {
		identity,
		profile,
		membership,
		company,
		companyId: company._id,
		membershipId: membership._id,
		isOwner: company.ownerProfileId === profile._id
	};
}
export async function availableCompany(ctx: QueryCtx, companyId: Id<'companies'>) {
	const company = await ctx.db.get('companies', companyId);
	return company?.deletion ? null : company;
}
export async function requireCompany(ctx: QueryCtx, companyId: Id<'companies'>) {
	const company = await ctx.db.get('companies', companyId);
	if (!company)
		throw new ConvexError({
			code: 'company-unavailable',
			message: 'This company is unavailable.'
		});
	if (company.deletion)
		throw new ConvexError({
			code: 'company-deleting',
			message: 'Company activity is paused while account deletion finishes.'
		});
	return company;
}
export type CompanyAccess = Awaited<ReturnType<typeof requireMembership>>;
export async function requirePermission(
	ctx: QueryCtx,
	permission: Permission,
	membershipId?: Id<'memberships'>
) {
	const access = await requireMembership(ctx, membershipId);
	assertPermission(access.membership.role, permission, access.isOwner);
	return access;
}
export async function liveProfile(ctx: QueryCtx, profileId?: Id<'profiles'>) {
	if (!profileId) return null;
	const profile = await ctx.db.get('profiles', profileId);
	return profile?.deletedAt !== undefined ? null : profile;
}
/** Callers deduplicate profile IDs within their transaction; never cache across requests. */
export async function liveCompanyMember(
	ctx: QueryCtx,
	companyId: Id<'companies'>,
	profileId: Id<'profiles'>
) {
	const [profile, membership] = await Promise.all([
		liveProfile(ctx, profileId),
		membershipForProfile(ctx, profileId)
	]);
	return membership?.companyId === companyId ? profile : null;
}
export function accessibleContract(contract: Doc<'contracts'> | null, access: CompanyAccess) {
	return contract?.companyId === access.companyId ? contract : null;
}
