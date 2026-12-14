import type { Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';

export const defaultUiPreferences = {
	helpPreferences: { contract: false, contractComments: false },
	supportWidgetCollapsed: false
};

export function preferencesForProfile(ctx: QueryCtx, profileId: Id<'profiles'>) {
	return ctx.db
		.query('userPreferences')
		.withIndex('by_profileId', (q) => q.eq('profileId', profileId))
		.unique();
}

export async function deleteUserPreferences(ctx: MutationCtx, profileId: Id<'profiles'>) {
	const preference = await preferencesForProfile(ctx, profileId);
	if (preference) await ctx.db.delete('userPreferences', preference._id);
}
