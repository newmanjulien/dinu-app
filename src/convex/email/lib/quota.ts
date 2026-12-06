import { RateLimiter } from '@convex-dev/rate-limiter';
import { components } from '../../_generated/api';

// Shared provider headroom for inline invitations and contract-only pool workers.
export const emailQuota = new RateLimiter(components.rateLimiter, {
	loops: { kind: 'token bucket', rate: 8, period: 1000, capacity: 1, maxReserved: 480 }
});
