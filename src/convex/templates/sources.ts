import { v, type Infer } from 'convex/values';
import { templateAudience } from '../../lib/playbook/validators';
import { query, type QueryCtx } from '../_generated/server';
import { requireMembership, type CompanyAccess } from '../accounts/lib/auth';
import { apiError } from '../platform/lib/apiErrors';
import { readTemplateObservation } from '../playbook/items';
import { readTemplateSourceMetadata } from './lib/sourceStorage';
import { templateReadIdentity } from './lib/sourceValidators';
import {
	authoringSourceIdentity,
	authoringSourceView,
	readAuthoringSource
} from './lib/authoringSource';

export async function readStartupIdentity(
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
		throw apiError('CONFLICT', 'The template source changed. Try again.');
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
