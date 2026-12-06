import { ConvexError, type Infer } from 'convex/values';
import type { MutationCtx } from '../../_generated/server';
import { env } from '../../_generated/server';
import { requirePermission } from '../../accounts/lib/auth';
import { requireRateLimit } from '../../platform/lib/rateLimits';
import { credentialsFor } from './credentials';
import { requireInstallAllowed } from './installation';
import { oauthPurpose } from './quoteValidators';

export async function reserveOAuthState(
	ctx: MutationCtx,
	hash: string,
	purpose: Infer<typeof oauthPurpose> = 'base'
) {
	const access = await requirePermission(ctx, 'manageIntegrations');
	await requireRateLimit(
		ctx,
		'hubspotOAuthStart',
		access.companyId,
		'Too many HubSpot connection attempts. Wait a moment and try again.'
	);
	const state = await requireInstallAllowed(ctx, access.companyId);
	const connection = await ctx.db
		.query('hubspotConnections')
		.withIndex('by_companyId', (q) => q.eq('companyId', access.companyId))
		.unique();
	const quotes = connection?.quotes;
	if (
		purpose === 'quotes' &&
		(!connection || connection.status !== 'connected' || env.HUBSPOT_QUOTES_ENABLED !== 'true')
	)
		throw new ConvexError(
			'Connect the normal HubSpot integration before installing HubSpot Quotes.'
		);
	await ctx.db.insert('hubspotOAuthStates', {
		hash,
		purpose,
		...(purpose === 'quotes' && connection
			? {
					quoteEpoch: quotes?.epoch ?? 0,
					expectedConnectionId: connection._id,
					expectedAccountId: connection.accountId
				}
			: {}),
		companyId: access.companyId,
		membershipId: access.membershipId,
		profileId: access.profile._id,
		generation: connection ? ((await credentialsFor(ctx, connection._id))?.generation ?? 0) : 0,
		lifecycleVersion: state?.version ?? 0,
		expiresAt: Date.now() + 10 * 60_000,
		claimed: false
	});
}
