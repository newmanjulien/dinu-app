import { MINUTE, RateLimiter } from '@convex-dev/rate-limiter';
import { components } from '../../_generated/api';
import type { ActionCtx, MutationCtx } from '../../_generated/server';
import { apiError } from './apiErrors';

const rateLimitDefinitions = {
	wordExportSeller: { kind: 'token bucket', rate: 20, period: MINUTE, capacity: 20 },
	wordExportBuyer: { kind: 'token bucket', rate: 20, period: MINUTE, capacity: 10 },
	invitationsSend: { kind: 'token bucket', rate: 20, period: MINUTE, capacity: 20 },
	templateUpload: { kind: 'token bucket', rate: 10, period: MINUTE, capacity: 10 },
	hubspotDealRead: { kind: 'token bucket', rate: 60, period: MINUTE, capacity: 60 },
	hubspotOAuthStart: { kind: 'token bucket', rate: 10, period: MINUTE, capacity: 10 }
} as const;

const rateLimits = new RateLimiter(components.rateLimiter, rateLimitDefinitions);

type RateLimitName = keyof typeof rateLimitDefinitions;

export async function consumeRateLimit(
	ctx: MutationCtx | ActionCtx,
	name: RateLimitName,
	key: string
): Promise<{ ok: true } | { ok: false; retryAfterSeconds: number }> {
	const result = await rateLimits.limit(ctx, name, { key });
	if (result.ok) return { ok: true };
	return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(result.retryAfter / 1000)) };
}

export async function requireRateLimit(
	ctx: MutationCtx | ActionCtx,
	name: RateLimitName,
	key: string,
	message: string
) {
	const result = await consumeRateLimit(ctx, name, key);
	if (!result.ok) throw apiError('RATE_LIMITED', message);
}
