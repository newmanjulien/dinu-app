import { Workpool } from '@convex-dev/workpool';
import { components } from '../../_generated/api';

// INVARIANT: Background delivery/removal cannot consume interactive quote/recipient capacity.
export const interactivePool = new Workpool(components.hubspotInteractivePool, {
	maxParallelism: 3,
	retryActionsByDefault: false
});
export const backgroundPool = new Workpool(components.hubspotBackgroundPool, {
	maxParallelism: 3,
	retryActionsByDefault: false
});
