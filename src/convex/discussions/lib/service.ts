import { apiError } from '../../platform/lib/apiErrors';
import { type Infer } from 'convex/values';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { validBuyerToken } from '../../../lib/buyer/tracking';
import type { publicAuthor } from '../../../lib/discussions/validators';
import { liveProfile, memberForCompany, type CompanyAccess } from '../../accounts/lib/auth';
import { sellerAuthorName } from '../../accounts/lib/authorPresentation';
import { buyerName } from '../../contracts/lib/buyer';

export const fingerprint = (value: string) => bytesToHex(sha256(new TextEncoder().encode(value)));

export type DiscussionActor = {
	key: string;
	profileId?: Doc<'profiles'>['_id'];
	access?: CompanyAccess;
};

export function sellerDiscussionActor(
	root: Doc<'contracts'>,
	access: CompanyAccess
): DiscussionActor {
	if (access.companyId !== root.companyId)
		throw new Error('Discussion access does not belong to this contract company.');
	return {
		key: fingerprint(JSON.stringify([root._id, 'account', access.profile._id])),
		profileId: access.profile._id,
		access
	};
}

export async function buyerDiscussionActor(
	ctx: QueryCtx,
	root: Doc<'contracts'>,
	browserToken: string
): Promise<DiscussionActor> {
	if (await memberForCompany(ctx, root.companyId))
		throw apiError('VALIDATION', 'Comment on this contract from your dashboard.');
	if (!validBuyerToken(browserToken))
		throw apiError('VALIDATION', 'Enable cookies to comment, then refresh and try again.');
	const key = fingerprint(JSON.stringify(['discussion', root._id, browserToken]));
	return { key };
}

export async function authorView(
	ctx: QueryCtx,
	contract: Doc<'contracts'>,
	actor: Pick<DiscussionActor, 'profileId' | 'key' | 'access'>
): Promise<Infer<typeof publicAuthor>> {
	const profile =
		actor.access && actor.access.profile._id === actor.profileId
			? actor.access.profile
			: actor.profileId
				? await liveProfile(ctx, actor.profileId)
				: null;
	return {
		key: actor.key,
		name: actor.profileId
			? await sellerAuthorName(ctx, contract.companyId, profile)
			: buyerName(contract) || 'Buyer',
		avatarUrl: profile?.avatarId ? await ctx.storage.getUrl(profile.avatarId) : null,
		buyer: !actor.profileId
	};
}

export function messageProjector(ctx: QueryCtx, contract: Doc<'contracts'>) {
	const authors = new Map<string, Promise<Infer<typeof publicAuthor>>>();
	const author = async (actor: DiscussionActor) => {
		const cacheKey = actor.profileId ?? 'buyer';
		let presentation = authors.get(cacheKey);
		if (!presentation) {
			presentation = authorView(ctx, contract, actor);
			authors.set(cacheKey, presentation);
		}
		return { ...(await presentation), key: actor.key };
	};
	return {
		author,
		message: async (message: Doc<'discussionMessages'>) => {
			if (message.contractId !== contract._id || message.companyId !== contract.companyId)
				throw new Error('Discussion ownership is invalid.');
			return {
				id: message._id,
				text: message.text,
				revision: message.revision,
				createdAt: message._creationTime,
				operationId: message.operationId ?? null,
				author: await author({ key: message.authorKey, profileId: message.profileId })
			};
		}
	};
}
