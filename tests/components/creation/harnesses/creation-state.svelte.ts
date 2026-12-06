import type { WorkspaceRuntime } from '../../../../src/lib/workspace/state/context.svelte';
import type { HubSpotDeals } from '../../../../src/lib/integrations/state/hubspot-deals.svelte';
export function creationState() {
	const runtime = $state({
		hostReady: false as boolean,
		paused: false as boolean,
		error: '',
		retrying: false as boolean,
		reloadRecommended: false as boolean,
		navigationIntent: 0,
		retry() {}
	} satisfies WorkspaceRuntime);
	const factory = $state({ ready: false as boolean });
	const connection = $state({ data: undefined, isLoading: true, error: undefined } as {
		data: HubSpotDeals['connection']['data'];
		isLoading: boolean;
		error: Error | undefined;
	});
	return { runtime, factory, connection };
}
