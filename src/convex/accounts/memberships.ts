import { v } from 'convex/values';
import { mutation } from '../_generated/server';
import { requireMembership } from './lib/auth';
import { defaultUiPreferences, preferencesForProfile } from './lib/preferences';
import { role } from './lib/permissions';

export const setRole = mutation({
	args: { membershipId: v.id('memberships'), role },
	returns: v.null(),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx, args.membershipId);
		if (access.membership.role !== args.role)
			await ctx.db.patch('memberships', access.membershipId, { role: args.role });
		return null;
	}
});

/** The support widget's size is a personal choice that follows the member across devices. */
export const setSupportWidgetCollapsed = mutation({
	args: { membershipId: v.id('memberships'), collapsed: v.boolean() },
	returns: v.null(),
	handler: async (ctx, args) => {
		const { profile } = await requireMembership(ctx, args.membershipId);
		const preference = await preferencesForProfile(ctx, profile._id);
		if (preference) {
			if (preference.supportWidgetCollapsed !== args.collapsed)
				await ctx.db.patch('userPreferences', preference._id, {
					supportWidgetCollapsed: args.collapsed
				});
		} else if (args.collapsed) {
			await ctx.db.insert('userPreferences', {
				profileId: profile._id,
				...defaultUiPreferences,
				supportWidgetCollapsed: args.collapsed
			});
		}
		return null;
	}
});
