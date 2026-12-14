import { paginationResultValidator } from 'convex/server';
import { v } from 'convex/values';
import {
	WORKSPACE_CONTENT_SCHEMA,
	workspaceContentDatabase
} from '../../lib/data/content-addresses';
import { sourceBlock } from '../../lib/document/source/source-validators';
import { templateAudience } from '../../lib/playbook/validators';
import { env, query } from '../_generated/server';
import {
	readSetupProgress,
	readUiPreferences,
	readViewer,
	setupProgress,
	viewerAccount
} from '../accounts/accounts';
import {
	accessibleContract,
	requireMembership,
	requirePermission,
	type CompanyAccess
} from '../accounts/lib/auth';
import { permissionsForRole } from '../accounts/lib/permissions';
import { uiPreferencesView, viewerResult } from '../accounts/lib/views';
import { readLiveContract, startupIdentity } from '../contracts/contracts';
import { readDirectory } from '../contracts/lib/directory';
import { contractCard, liveContractMetadata } from '../contracts/lib/savedValidators';
import { savedReadIdentity } from '../contracts/lib/startupValidators';
import { installation } from '../hubspot/lib/installation';
import { readCurrentStructure, readTemplateObservation } from '../playbook/items';
import { currentStructureView } from '../playbook/lib/validators';
import { readTemplateSource } from '../templates/lib/sourceStorage';
import { templateReadIdentity } from '../templates/lib/sourceValidators';
import { readSavedContentWire, versionReader } from '../templates/lib/versionReads';
import { readStartupIdentity } from '../templates/sources';
import { contentRequestHints, omitContent, savedContentWire } from './lib/contentOmission';

const homeView = v.object({
	scope: v.object({
		profileId: v.id('profiles'),
		membershipId: v.id('memberships'),
		companyId: v.id('companies')
	}),
	search: v.literal(''),
	cursor: v.null(),
	numItems: v.literal(24),
	contracts: paginationResultValidator(contractCard)
});

const routeSourceView = v.object({
	templateSourceFingerprint: v.string(),
	blocks: v.array(sourceBlock)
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

/** One authorized snapshot of viewer, preferences, state and small captured-source facts. */
export const savedBootstrap = query({
	args: { contractId: v.string() },
	returns: v.union(
		v.object({
			status: v.literal('current'),
			buyerName: v.union(v.string(), v.null()),
			templateVersionId: v.id('templateVersions'),
			state: liveContractMetadata,
			viewer: viewerResult,
			uiPreferences: uiPreferencesView,
			identity: savedReadIdentity
		}),
		v.object({ status: v.literal('unavailable') })
	),
	handler: async (ctx, { contractId }) => {
		const access = await requireMembership(ctx);
		const [state, viewer, uiPreferences] = await Promise.all([
			installation(ctx, access.companyId).then((connection) =>
				readLiveContract(ctx, access, contractId, connection)
			),
			readViewer(ctx, access),
			readUiPreferences(ctx, access)
		]);
		if (!state) return { status: 'unavailable' as const };
		const reader = await versionReader(ctx, state.templateVersionId, access.companyId, true);
		return {
			status: 'current' as const,
			buyerName: state.buyerName,
			templateVersionId: state.templateVersionId,
			state,
			viewer,
			uiPreferences,
			identity: startupIdentity(access, state, await reader.readIdentity())
		};
	}
});

/** Independently authorize current contract access; a prior bootstrap never grants this read. */
export const savedContent = query({
	args: { contractId: v.string(), hints: contentRequestHints },
	returns: v.union(v.object({ identity: savedReadIdentity, content: savedContentWire }), v.null()),
	handler: async (ctx, { contractId: rawContractId, hints }) => {
		const access = await requireMembership(ctx);
		const contractId = ctx.db.normalizeId('contracts', rawContractId);
		const contract = contractId
			? accessibleContract(await ctx.db.get('contracts', contractId), access)
			: null;
		if (!contract) return null;
		const reader = await versionReader(ctx, contract.templateVersionId, access.companyId, true);
		const version = await reader.readIdentity();
		return {
			identity: startupIdentity(
				access,
				{
					id: contract._id,
					stateRevision: contract.stateRevision,
					metadataRevision: contract.metadataRevision
				},
				version
			),
			content: await readSavedContentWire(reader, access, hints)
		};
	}
});

/** Small authorized structure/source facts; source chunks and rule bodies settle separately. */
export const templateBootstrap = query({
	args: { audience: templateAudience },
	returns: v.object({
		viewer: viewerResult,
		structure: currentStructureView,
		identity: v.union(templateReadIdentity, v.null())
	}),
	handler: async (ctx, { audience }) => {
		const access =
			audience === 'buyer'
				? await requirePermission(ctx, 'manageTemplate')
				: await requireMembership(ctx);
		const viewer = readViewer(ctx, access);
		const metadata = (async () => {
			const state = await readTemplateObservation(ctx, access.company);
			const [structure, identity] = await Promise.all([
				readCurrentStructure(ctx, access, audience, state),
				readStartupIdentity(ctx, access, audience, state)
			]);
			return { structure, identity };
		})();
		const [currentViewer, current] = await Promise.all([viewer, metadata]);
		return { viewer: currentViewer, ...current };
	}
});

/** Fresh audience authorization and current observation, never supplied identity as authority. */
export const templateContent = query({
	args: { audience: templateAudience, hints: contentRequestHints },
	returns: v.union(
		v.object({
			identity: templateReadIdentity,
			content: routeSourceView
				.omit('blocks')
				.extend({ blocks: v.union(v.array(sourceBlock), v.null()) })
		}),
		v.null()
	),
	handler: async (ctx, { audience, hints }) => {
		const access =
			audience === 'buyer'
				? await requirePermission(ctx, 'manageTemplate')
				: await requireMembership(ctx);
		// UI-mode work-avoidance guard: rep-mode visits redirect off /template and skip unnecessary prose reads.
		if (!permissionsForRole(access.membership.role, access.isOwner).manageTemplate) return null;
		const state = await readTemplateObservation(ctx, access.company);
		const identity = await readStartupIdentity(ctx, access, audience, state);
		if (!identity) return null;
		if (
			omitContent(
				hints,
				workspaceContentDatabase(
					env.CONVEX_CLOUD_URL,
					access.profile._id,
					access.membershipId,
					access.companyId
				),
				WORKSPACE_CONTENT_SCHEMA,
				'templateSources',
				identity.templateSourceFingerprint
			)
		)
			return {
				identity,
				content: { templateSourceFingerprint: identity.templateSourceFingerprint, blocks: null }
			};
		const source = await readTemplateSource(
			ctx,
			identity.templateSourceId,
			access.companyId,
			state.templateSource!
		);
		return {
			identity,
			content: {
				templateSourceFingerprint: source.templateSource.fingerprint,
				blocks: source.blocks
			}
		};
	}
});
