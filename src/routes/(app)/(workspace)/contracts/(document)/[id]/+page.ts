import type { WorkspaceLoadingFrame } from '$lib/workspace/loading';
import type { PageLoad } from './$types';
import Loading from './Loading.svelte';

/** Universal data supplies the route frame before private content is admitted. */
export const load: PageLoad = ({ route }) => ({
	workspaceLoading: { routeId: route.id, component: Loading } satisfies WorkspaceLoadingFrame
});
