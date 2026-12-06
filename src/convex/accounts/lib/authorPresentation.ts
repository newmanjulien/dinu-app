import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';

/** Seller author labels use their profile, then the caller's company snapshot or a read. */
export async function sellerAuthorName(
	ctx: QueryCtx,
	companyId: Id<'companies'>,
	profile: Pick<Doc<'profiles'>, 'name' | 'email'> | null,
	companyName?: string
): Promise<string> {
	const name = profile?.name.trim();
	if (name) return name;
	const email = profile?.email.trim();
	if (email) return email;
	const fallback = (companyName ?? (await ctx.db.get('companies', companyId))?.name)?.trim();
	if (!fallback) throw new Error('The seller company is unavailable.');
	return fallback;
}
