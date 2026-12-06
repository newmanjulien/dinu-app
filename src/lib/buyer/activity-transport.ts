import { parse } from 'convex-helpers/validators';
import { readTextBody } from '../utils/http-body';
import { activityRequest, validClauseBatch, validOpenOrActive } from './activity-validators';
import type { BuyerActivityRequest } from './tracking';

/** Bounded HTTP intake shared by SvelteKit and Convex; never imported by browser code. */
export async function readActivity(request: Request): Promise<BuyerActivityRequest | null> {
	if (!request.headers.get('content-type')?.startsWith('application/json')) return null;
	const reader = request.body?.getReader();
	if (!reader) return null;
	try {
		const text = await readTextBody(reader, 4096);
		if (text === null) return null;
		const value = parse(activityRequest, JSON.parse(text));
		return value.kind === 'clauses'
			? validClauseBatch(value)
				? value
				: null
			: validOpenOrActive(value)
				? value
				: null;
	} catch {
		return null;
	}
}
