import { v } from 'convex/values';

const operation = {
	companyId: v.id('companies'),
	contractId: v.optional(v.id('contracts')),
	key: v.string(),
	inputs: v.string(),
	result: v.string()
};

/** Template creation fences survive item deletion; other operation receipts expire after 24h. */
export const operationReceipt = v.union(
	v.object({ ...operation, expiresAt: v.number() }),
	v.object({ ...operation, templateItem: v.object({ renderKey: v.string() }) })
);
