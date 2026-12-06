import { v } from 'convex/values';
import { isBuyerCode } from './token';
import {
	MAX_CLAUSE_BATCH,
	validTrackingId,
	type BuyerClauseBatchRequest,
	type BuyerOpenOrActiveRequest
} from './tracking';

/** Shared backend validation for Convex and SvelteKit, independent of HTTP decoding. */
export const openOrActiveRequest = v.union(
	v.object({
		kind: v.literal('active'),
		token: v.string(),
		openingId: v.string()
	}),
	v.object({
		kind: v.literal('open'),
		token: v.string(),
		openingId: v.string()
	})
);
export const clauseBatchRequest = v.object({
	kind: v.literal('clauses'),
	token: v.string(),
	openingId: v.string(),
	events: v.array(v.object({ eventId: v.string(), sequence: v.number(), itemId: v.string() }))
});
export const activityRequest = v.union(...openOrActiveRequest.members, clauseBatchRequest);

/** Shape validation is shared with Convex; access remains authoritative at intake. */
export function validOpenOrActive(request: BuyerOpenOrActiveRequest) {
	return isBuyerCode(request.token) && validTrackingId(request.openingId);
}

export function validClauseBatch(request: BuyerClauseBatchRequest) {
	return (
		isBuyerCode(request.token) &&
		validTrackingId(request.openingId) &&
		request.events.length > 0 &&
		request.events.length <= MAX_CLAUSE_BATCH &&
		request.events.every(
			(event) =>
				validTrackingId(event.eventId) &&
				Number.isSafeInteger(event.sequence) &&
				event.sequence > 0 &&
				event.itemId.length > 0 &&
				event.itemId.length <= 128
		) &&
		request.events.every((event, index) =>
			index === 0 ? true : event.sequence > request.events[index - 1].sequence
		)
	);
}
