import { apiError } from '../../platform/lib/apiErrors';
import { RateLimiter } from '@convex-dev/rate-limiter';
import { components } from '../../_generated/api';
import type { MutationCtx } from '../../_generated/server';
import type { Doc } from '../../_generated/dataModel';

const REFILL_MS = 60_000;
const bucket = (capacity: number, shards = 1) => ({
	kind: 'token bucket' as const,
	rate: capacity,
	period: REFILL_MS,
	capacity,
	shards
});
const limiter = new RateLimiter(components.rateLimiter, {
	activityVisitor: bucket(60),
	activityLink: bucket(600, 4),
	activityCompany: bucket(3000, 8),
	discussionActor: bucket(60),
	discussionCompany: bucket(3000, 8)
});
type Link = Pick<Doc<'buyerLinks'>, 'companyId' | 'contractId'> & {
	_id?: Doc<'buyerLinks'>['_id'];
};

/** Visitor, link and company budgets bound best-effort activity intake. */
export async function consumeActivityQuota(
	ctx: MutationCtx,
	link: Link,
	quotaSubject: string,
	count = 1
) {
	// INVARIANT: No shared app owner row serializes the company's eight limiter shards.
	// Component refill state must not acquire app-level cleanup/reset bookkeeping.
	const budgets = [
		{ name: 'activityVisitor', key: `${link.contractId}:${quotaSubject}` },
		{ name: 'activityLink', key: link._id ?? link.contractId },
		{ name: 'activityCompany', key: link.companyId }
	] as const;
	const checks = await Promise.all(
		budgets.map(({ name, key }) => limiter.check(ctx, name, { key, count }))
	);
	const denied = checks.find((result) => !result.ok);
	if (denied && !denied.ok) return Math.max(1, Math.ceil(denied.retryAfter / 1000));
	await Promise.all(
		budgets.map(async ({ name, key }) => {
			if (!(await limiter.limit(ctx, name, { key, count })).ok)
				throw new Error('Activity quota changed inside its transaction.');
		})
	);
	return null;
}

/** Essential discussion state has separate component names and actor/company budgets. */
export async function prepareDiscussionQuota(ctx: MutationCtx, link: Link, actorKey: string) {
	const budgets = [
		{ name: 'discussionActor', key: `${link.contractId}:${actorKey}` },
		{ name: 'discussionCompany', key: link.companyId }
	] as const;
	const checks = await Promise.all(
		budgets.map(({ name, key }) => limiter.check(ctx, name, { key }))
	);
	if (checks.some((result) => !result.ok))
		throw apiError('RATE_LIMITED', 'Too many messages. Try again shortly.');
	return {
		commit: async () => {
			await Promise.all(
				budgets.map(async ({ name, key }) => {
					if (!(await limiter.limit(ctx, name, { key })).ok)
						throw new Error('Discussion quota changed inside its transaction.');
				})
			);
		}
	};
}
