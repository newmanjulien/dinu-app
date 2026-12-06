import { v, type Infer } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { helpPreferences } from './views';

export const defaultUiPreferences = {
	helpPreferences: { contract: false, contractComments: false },
	supportWidgetCollapsed: false
};

// TEMPORARY(help-preferences-rename): delete with accounts/migrations.ts once every row is migrated.
export const legacyHelpPreferences = v.object({ contract: v.boolean(), buyerLink: v.boolean() });
export function storedHelpPreferences(
	stored: Infer<typeof helpPreferences> | Infer<typeof legacyHelpPreferences>
): Infer<typeof helpPreferences> {
	return 'buyerLink' in stored
		? { contract: stored.contract, contractComments: stored.buyerLink }
		: stored;
}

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
