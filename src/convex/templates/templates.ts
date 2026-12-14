import { frozenVersionIdentity } from './lib/validators';
import { v } from 'convex/values';
import { query } from '../_generated/server';
import { requireMembership } from '../accounts/lib/auth';
import { contentRequestHints, savedContentWire } from '../platform/lib/contentOmission';
import { readObservedContentWire, versionReader } from './lib/versionReads';

export const frozenContent = query({
	args: { templateVersionId: v.id('templateVersions'), hints: contentRequestHints },
	returns: savedContentWire,
	handler: async (ctx, { templateVersionId, hints }) => {
		const access = await requireMembership(ctx);
		const reader = await versionReader(ctx, templateVersionId, access.companyId, true);
		return readObservedContentWire(reader, access, hints);
	}
});

/** Project after the complete unhinted read: compact transfer preserves body-dependent rejection. */
export const frozenObservation = query({
	args: { templateVersionId: v.id('templateVersions') },
	returns: frozenVersionIdentity,
	handler: async (ctx, { templateVersionId }) => {
		const access = await requireMembership(ctx);
		const reader = await versionReader(ctx, templateVersionId, access.companyId, true);
		return (await readObservedContentWire(reader, access)).identity;
	}
});
