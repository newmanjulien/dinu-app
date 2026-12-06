import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation } from '../_generated/server';
import { storedHelpPreferences } from './lib/preferences';

// TEMPORARY(help-preferences-rename): run `npx convex run accounts/migrations:renameHelpPreferences`,
// then delete this file, `legacyHelpPreferences`, and `storedHelpPreferences`, and narrow the schema.
export const renameHelpPreferences = internalMutation({
	args: { cursor: v.optional(v.union(v.string(), v.null())) },
	returns: v.null(),
	handler: async (ctx, { cursor }) => {
		const page = await ctx.db
			.query('userPreferences')
			.paginate({ numItems: 100, cursor: cursor ?? null });
		for (const preference of page.page) {
			if (!('buyerLink' in preference.helpPreferences)) continue;
			await ctx.db.patch('userPreferences', preference._id, {
				helpPreferences: storedHelpPreferences(preference.helpPreferences)
			});
		}
		if (!page.isDone)
			await ctx.scheduler.runAfter(0, internal.accounts.migrations.renameHelpPreferences, {
				cursor: page.continueCursor
			});
		return null;
	}
});
