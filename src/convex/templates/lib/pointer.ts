import type { Id } from '../../_generated/dataModel';
import { type QueryCtx } from '../../_generated/server';

export function currentPointer(ctx: QueryCtx, companyId: Id<'companies'>) {
	return ctx.db
		.query('currentTemplate')
		.withIndex('by_companyId', (q) => q.eq('companyId', companyId))
		.unique();
}
