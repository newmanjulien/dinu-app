import { Workpool } from '@convex-dev/workpool';
import { components } from '../../_generated/api';

// INVARIANT: Only contract mail is queued; ambiguous provider sends are never replayed by the pool.
export const emailPool = new Workpool(components.emailPool, {
	maxParallelism: 4,
	retryActionsByDefault: false
});
