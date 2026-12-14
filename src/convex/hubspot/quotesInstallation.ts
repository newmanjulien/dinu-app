import { apiError } from '../platform/lib/apiErrors';
import { v } from 'convex/values';
import { mutation } from '../_generated/server';
import { requirePermission } from '../accounts/lib/auth';
import { disableQuotes } from './lib/quoteSettings';

export const uninstall = mutation({
	args: {
		membershipId: v.id('memberships'),
		connectionId: v.id('hubspotConnections'),
		epoch: v.number()
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const access = await requirePermission(ctx, 'manageIntegrations', args.membershipId);
		const row = await ctx.db.get('hubspotConnections', args.connectionId);
		if (!row || row.companyId !== access.companyId || !row.quotes)
			throw apiError('CONFLICT', 'HubSpot Quotes changed. Reload to see its status.');
		if (row.quotes.epoch !== args.epoch) {
			if (!row.quotes.enabled) return null;
			throw apiError('CONFLICT', 'HubSpot Quotes changed. Reload to see its status.');
		}
		await disableQuotes(ctx, row);
		return null;
	}
});
