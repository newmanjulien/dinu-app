import { ConvexError, v, type Infer } from 'convex/values';
import { sourceBlock } from '../../lib/document/source/source-validators';
import { templateAudience } from '../../lib/playbook/validators';
import { query, env, type QueryCtx } from '../_generated/server';
import { contentRequestHints, omitContent } from '../platform/lib/contentOmission';
import {
	workspaceContentDatabase,
	WORKSPACE_CONTENT_SCHEMA
} from '../../lib/data/content-addresses';
import { requireMembership, requirePermission, type CompanyAccess } from '../accounts/lib/auth';
import { permissionsForRole } from '../accounts/lib/permissions';
import { readViewer } from '../accounts/accounts';
import { viewerResult } from '../accounts/lib/views';
import { readCurrentStructure, readTemplateObservation } from '../playbook/items';
import { currentStructureView } from '../playbook/lib/validators';
import { readTemplateSource, readTemplateSourceMetadata } from './lib/sourceStorage';
import { templateReadIdentity } from './lib/sourceValidators';
import {
	authoringSourceIdentity,
	authoringSourceView,
	readAuthoringSource
} from './lib/authoringSource';

const routeSourceView = v.object({
	templateSourceFingerprint: v.string(),
	blocks: v.array(sourceBlock)
});

async function readStartupIdentity(
	ctx: QueryCtx,
	access: CompanyAccess,
	audience: Infer<typeof templateAudience>,
	state: Awaited<ReturnType<typeof readTemplateObservation>>
): Promise<Infer<typeof templateReadIdentity> | null> {
	if (!state.ready || !state.version || !state.templateSource) return null;
	const source = await readTemplateSourceMetadata(
		ctx,
		state.templateSource._id,
		access.companyId,
		state.templateSource
	);
	if (access.company.templateSourceId !== source._id)
		throw new ConvexError('The template source changed. Try again.');
	return {
		profileId: access.profile._id,
		membershipId: access.membershipId,
		companyId: access.companyId,
		role: access.membership.role,
		isOwner: access.isOwner,
		audience,
		templateVersionId: state.version._id,
		versionMutability: state.version.mutability,
		...state.watermark,
		templateSourceId: source._id,
		blockCount: source.blockCount,
		chunkCount: source.chunkCount,
		blocksJsonBytes: source.blocksJsonBytes,
		chunkReadBytes: source.chunkReadBytes
	};
}

/** Small authorized structure/source facts; source chunks and rule bodies settle separately. */
export const routeBootstrap = query({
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
export const routeContent = query({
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

/** Source and fingerprint are accepted together, including reviewed template source repairs. */
export const authoringSource = query({
	args: {},
	returns: authoringSourceView,
	handler: async (ctx) => {
		return readAuthoringSource(ctx, await requireMembership(ctx));
	}
});

/** Compact response, with the full source query's validation and reactive dependencies. */
export const authoringObservation = query({
	args: {},
	returns: authoringSourceIdentity,
	handler: async (ctx) => {
		const { blocks, ...identity } = await readAuthoringSource(ctx, await requireMembership(ctx));
		return identity;
	}
});
