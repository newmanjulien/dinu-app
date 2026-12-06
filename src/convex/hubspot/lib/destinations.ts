import type { Infer } from 'convex/values';
import type { hubspotDestination } from './validators';

export const sameDestination = (
	a: Infer<typeof hubspotDestination> | undefined,
	b: Infer<typeof hubspotDestination> | undefined
) =>
	a === undefined || b === undefined
		? a === b
		: a.connectionId === b.connectionId &&
			a.accountId === b.accountId &&
			a.dealId === b.dealId &&
			a.generation === b.generation;
