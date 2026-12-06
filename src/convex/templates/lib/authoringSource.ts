import { v } from 'convex/values';
import { sourceBlock } from '../../../lib/document/source/source-validators';
import type { QueryCtx } from '../../_generated/server';
import type { CompanyAccess } from '../../accounts/lib/auth';
import { readTemplateSource } from './sourceStorage';

export const authoringSourceIdentity = v.object({
	templateSourceId: v.union(v.id('templateSources'), v.null()),
	templateSourceFingerprint: v.string()
});
export const authoringSourceView = authoringSourceIdentity.extend({ blocks: v.array(sourceBlock) });

/** Full and compact subscriptions preserve the same source reads and rejection dependencies. */
export async function readAuthoringSource(ctx: QueryCtx, access: CompanyAccess) {
	const { companyId, company } = access;
	if (!company.templateSourceId)
		return { templateSourceId: null, templateSourceFingerprint: '', blocks: [] };
	const source = await readTemplateSource(ctx, company.templateSourceId, companyId);
	return {
		templateSourceId: source.templateSource._id,
		templateSourceFingerprint: source.templateSource.fingerprint,
		blocks: source.blocks
	};
}
