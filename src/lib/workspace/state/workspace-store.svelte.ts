import { getContext, setContext } from 'svelte';
import type { ContractsSearchSession } from '$lib/contracts/state/search.svelte';
import type { TenantWorkspace } from './tenant-workspace.svelte';

/**
 * Tiny Frame-0 workspace shell state owned by `WorkspaceProvider.svelte`.
 * Never statically imports `tenant-workspace.svelte.ts` or any heavy tenant store/IDB module.
 */
export class WorkspaceStore {
	search = $state.raw<ContractsSearchSession | undefined>(undefined);
	scopeKey = $state<string | null>(null);
	tenant = $state.raw<TenantWorkspace | null>(null);
}

const key = Symbol('workspace-store');
export const setWorkspaceStore = (store: WorkspaceStore) => setContext(key, store);
export const useWorkspaceStore = () => getContext<WorkspaceStore | undefined>(key);
