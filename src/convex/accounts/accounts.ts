import { paginationResultValidator } from 'convex/server';
import { v } from 'convex/values';
import { mutation, query, type QueryCtx } from '../_generated/server';
import { uiPreferencesView, viewerResult } from './lib/views';
import {
	membershipForProfile,
	readAccount,
	requireMembership,
	type CompanyAccess
} from './lib/auth';
import { hasActiveLinkForCreator } from '../buyer/links';
import { readDirectory } from '../contracts/lib/directory';
import { setupBooking, setupCallFor } from '../csm/lib/bookings';
import { installation, lifecycle } from '../hubspot/lib/installation';
import { permissionsForRole } from './lib/permissions';
import {
	defaultUiPreferences,
	preferencesForProfile,
	storedHelpPreferences
} from './lib/preferences';
import { contractCard } from '../contracts/lib/savedValidators';

async function viewerAccount(ctx: QueryCtx) {
	const { identity, profile } = await readAccount(ctx);
	const membership = profile ? await membershipForProfile(ctx, profile._id) : null;
	const company = membership ? await ctx.db.get('companies', membership.companyId) : null;
	return { identity, profile, membership, company };
}
export async function readViewer(
	ctx: QueryCtx,
	account?: Awaited<ReturnType<typeof viewerAccount>>
) {
	const { identity, profile, membership, company } = account ?? (await viewerAccount(ctx));
	if (!profile) return null;
	const isOwner = company?.ownerProfileId === profile._id;
	const memberRole = membership && company ? membership.role : 'rep';
	const viewerPermissions = permissionsForRole(memberRole, isOwner);
	const deletion = company?.deletion;
	const [profileAvatar, companyAvatar, companySetupBooking, templateSource] = await Promise.all([
		profile.avatarId ? ctx.storage.getUrl(profile.avatarId) : null,
		company?.avatarId ? ctx.storage.getUrl(company.avatarId) : null,
		company && viewerPermissions.manageTemplate && !company.templateSourceId
			? setupBooking(ctx, company._id)
			: null,
		company?.templateSourceId ? ctx.db.get('templateSources', company.templateSourceId) : null
	]);
	return {
		profile: {
			id: profile._id,
			name: profile.name,
			email: identity.email,
			avatarUrl: profileAvatar
		},
		membership:
			membership && company
				? {
						id: membership._id,
						companyId: company._id,
						role: membership.role,
						isOwner
					}
				: null,
		company: company
			? {
					id: company._id,
					name: company.name,
					avatarUrl: companyAvatar,
					approvalEmail: company.approvalEmail ?? null,
					setupCall: setupCallFor(companySetupBooking),
					templateSource:
						templateSource?.companyId === company._id && templateSource.state === 'active'
							? { id: templateSource._id, fingerprint: templateSource.fingerprint }
							: null,
					deletion: deletion
						? {
								status:
									deletion.status === 'deleting'
										? deletion.inFlight
											? ('inProgress' as const)
											: ('deleting' as const)
										: ('cleaning' as const),
								ownedByViewer:
									deletion.issuer === profile.issuer && deletion.clerkId === profile.clerkId
							}
						: null
				}
			: null,
		permissions: viewerPermissions,
		needsInitialization: profile.email !== identity.email.trim().toLowerCase(),
		templateReady: Boolean(company?.templateSourceId),
		instructionsReady: Boolean(company?.hasRepInstructions)
	};
}

export const viewer = query({
	args: {},
	returns: viewerResult,
	handler: (ctx) => readViewer(ctx)
});

export const uiPreferences = query({
	args: {},
	returns: uiPreferencesView,
	handler: async (ctx) => readUiPreferences(ctx, await requireMembership(ctx))
});

export async function readUiPreferences(
	ctx: QueryCtx,
	{ profile }: Pick<CompanyAccess, 'profile'>
) {
	const preferences = await preferencesForProfile(ctx, profile._id);
	return preferences
		? {
				helpPreferences: storedHelpPreferences(preferences.helpPreferences),
				supportWidgetCollapsed: preferences.supportWidgetCollapsed
			}
		: defaultUiPreferences;
}

const scope = v.object({
	profileId: v.id('profiles'),
	membershipId: v.id('memberships'),
	companyId: v.id('companies')
});
const homeView = v.object({
	scope,
	search: v.literal(''),
	cursor: v.null(),
	numItems: v.literal(24),
	contracts: paginationResultValidator(contractCard)
});
const setupStep = v.union(
	v.literal('template'),
	v.literal('instructions'),
	v.literal('contract'),
	v.literal('buyer-link'),
	v.literal('integrations'),
	v.literal('team'),
	v.null()
);
const setupProgress = v.object({
	complete: v.boolean(),
	nextStep: setupStep,
	contractId: v.union(v.id('contracts'), v.null())
});

/** One authoritative checklist for the workspace prompt and support experience. */
async function readSetupProgress(ctx: QueryCtx, access: CompanyAccess) {
	const { setupCompletedAt } = access.membership;
	const result = (
		nextStep: typeof setupStep.type,
		contractId: import('../_generated/dataModel').Id<'contracts'> | null = null
	) => ({
		complete: setupCompletedAt !== undefined,
		nextStep,
		contractId
	});
	if (setupCompletedAt !== undefined) return result(null);
	if (!access.company.templateSourceId) return result('template');
	if (!access.company.hasRepInstructions) return result('instructions');
	const contract = await ctx.db
		.query('contractDirectory')
		.withIndex('by_companyId_and_creatorId_and_createdAt', (q) =>
			q.eq('companyId', access.companyId).eq('creatorId', access.profile._id)
		)
		.order('desc')
		.first();
	if (!contract) return result('contract');
	if (
		!contract.buyerLinkToken &&
		!(await hasActiveLinkForCreator(ctx, access.companyId, access.profile._id))
	)
		return result('buyer-link', contract.contractId);
	if (access.membership.role === 'rep') return result(null, contract.contractId);
	// The catalog counts both connected and reconnect installations as installed.
	const [connection, state] = await Promise.all([
		installation(ctx, access.companyId),
		lifecycle(ctx, access.companyId)
	]);
	const removal = state?.removalId ? await ctx.db.get('hubspotRemovals', state.removalId) : null;
	if (!connection || (removal && !removal.done)) return result('integrations');
	if (access.company.setup?.colleaguesInvitedAt === undefined) return result('team');
	return result(null);
}

export const setupHints = query({
	args: {},
	returns: setupProgress,
	handler: async (ctx) => readSetupProgress(ctx, await requireMembership(ctx))
});

/** One auth pass; advisory workspace reads never become account admission inputs. */
export const homeBootstrap = query({
	args: {},
	returns: v.object({
		viewer: viewerResult,
		home: v.union(homeView, v.null()),
		setup: v.union(
			v.object({ membershipId: v.id('memberships'), progress: setupProgress }),
			v.null()
		)
	}),
	handler: async (ctx) => {
		const account = await viewerAccount(ctx);
		const { profile, membership, company } = account;
		if (!profile || !membership || !company || company.deletion)
			return { viewer: await readViewer(ctx, account), home: null, setup: null };
		const access: CompanyAccess = {
			identity: account.identity,
			profile,
			membership,
			company,
			companyId: company._id,
			membershipId: membership._id,
			isOwner: company.ownerProfileId === profile._id
		};
		const [viewer, contracts, progress] = await Promise.all([
			readViewer(ctx, account),
			readDirectory(ctx, company, '', { cursor: null, numItems: 24 }),
			readSetupProgress(ctx, access)
		]);
		return {
			viewer,
			home: {
				scope: { profileId: profile._id, membershipId: membership._id, companyId: company._id },
				search: '' as const,
				cursor: null,
				numItems: 24 as const,
				contracts
			},
			setup: { membershipId: membership._id, progress }
		};
	}
});

/** The client requests detection; only current, authenticated database facts can complete setup. */
export const completeSetup = mutation({
	args: { membershipId: v.id('memberships') },
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx, args.membershipId);
		if (access.membership.setupCompletedAt !== undefined) return true;
		if ((await readSetupProgress(ctx, access)).nextStep !== null) return false;
		await ctx.db.patch('memberships', access.membershipId, { setupCompletedAt: Date.now() });
		return true;
	}
});
