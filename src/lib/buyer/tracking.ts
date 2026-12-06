export const MAX_CLAUSE_BATCH = 8;

export const validTrackingId = (value: string) =>
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);

export const validBuyerToken = (value: string) => /^[A-Za-z0-9_-]{32,64}$/u.test(value);

type ActivityIdentity = { token: string; openingId: string };
export type ClauseEvent = { eventId: string; sequence: number; itemId: string };

/** Browser wire types stay independent of backend validators and HTTP decoding. */
export type BuyerOpenOrActiveRequest = ActivityIdentity & ({ kind: 'open' } | { kind: 'active' });
export type BuyerClauseBatchRequest = ActivityIdentity & {
	kind: 'clauses';
	events: ClauseEvent[];
};
export type BuyerActivityRequest = BuyerOpenOrActiveRequest | BuyerClauseBatchRequest;
