import { getContext, setContext } from 'svelte';
import { api } from '../../../convex/_generated/api.js';
import { useReadPaginatedQuery } from '../../data/state/read-paginated-query.svelte';
import { useReadQuery } from '../../data/state/read-query.svelte';
import { useViewer, useViewerSession } from './viewer-session.svelte';

/** The workspace owns live lists; routes never copy rows into a display cache. */
export function createWorkspaceLists() {
	const viewer = useViewer();
	const session = useViewerSession();
	let teamOpened = $state(false);
	const available = () =>
		session.workspaceAdmitted && !session.blocked && !session.closing && !viewer().company.deletion;
	const home = useReadQuery(
		api.contracts.contracts.home,
		() => (available() ? {} : 'skip'),
		() => session.transportGeneration
	);
	const colleagues = useReadPaginatedQuery(
		api.accounts.profiles.colleagues,
		() => (available() && teamOpened ? {} : 'skip'),
		{ initialNumItems: 50 },
		() => session.transportGeneration
	);
	const invitations = useReadPaginatedQuery(
		api.accounts.invitations.list,
		() => (available() && teamOpened && viewer().permissions.manageMembers ? {} : 'skip'),
		{ initialNumItems: 50 },
		() => session.transportGeneration
	);
	return {
		home,
		colleagues,
		invitations,
		openTeam: () => {
			teamOpened = true;
		}
	};
}
export type WorkspaceLists = ReturnType<typeof createWorkspaceLists>;
const key = Symbol('workspace-lists');
export const setWorkspaceLists = (lists: WorkspaceLists) => setContext(key, lists);
export const useWorkspaceLists = () => getContext<WorkspaceLists>(key);
