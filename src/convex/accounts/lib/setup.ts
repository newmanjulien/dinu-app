import { v, type Infer } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { storedSetupIntake } from '../../templates/lib/setupValidators';

export const companySetup = v.object({
	pendingTemplateSourceId: v.optional(v.id('templateSources')),
	colleaguesInvitedAt: v.optional(v.number()),
	setupIntake: v.optional(storedSetupIntake)
});

/** Shallow DB patches cannot merge setup fields; preserve the current owner's other answers. */
export async function patchCompanySetup(
	ctx: MutationCtx,
	companyId: Id<'companies'>,
	patch: Partial<Infer<typeof companySetup>>
) {
	const company = await ctx.db.get('companies', companyId);
	if (!company) throw new Error('The company setup is unavailable.');
	await ctx.db.patch('companies', companyId, { setup: { ...company.setup, ...patch } });
}
