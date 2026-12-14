import { getContext, setContext, type Snippet } from 'svelte';
import type { ConvexClient } from 'convex/browser';
import type { StartupIdentity } from '../../data/startup/data';
import type { Viewer } from './viewer-session.svelte';
import type { WorkspaceLists } from './lists.svelte';
import type { setCompanySetup } from '$lib/workspace/state/company-setup/company-setup.svelte';
import type { ContractStore } from '$lib/contracts/state/contract-store.svelte';
import type { ContractsLive } from '$lib/contracts/live';

export type WorkspaceLiveIdentity = StartupIdentity & {
	generation: number;
	profileId: string;
	membershipId: string;
	companyId: string;
};
export type WorkspaceChrome = { notice?: Snippet; status?: Snippet };
export type WorkspaceActions = { client: ConvexClient; editors: ContractStore };

/** Disposable scoped services; the persistent layout never owns document resources. */
export class WorkspaceLiveServices {
	chrome = $state.raw<WorkspaceChrome>();
	home = $state.raw<ContractsLive>();
	warm = $state.raw<(path: string) => void>();
}

/** One publication per transport generation, backed by the existing admitted owners. */
export interface WorkspaceLive {
	readonly identity: WorkspaceLiveIdentity;
	readonly viewer: Viewer;
	readonly admitted: boolean;
	readonly blocked: boolean;
	readonly closing: boolean;
	readonly error: string;
	readonly capabilities: {
		navigate: boolean;
		manageAccount: boolean;
		createContract: boolean;
		manageTemplate: boolean;
	};
	readonly lists: WorkspaceLists;
	readonly home: ContractsLive | undefined;
	readonly setup: ReturnType<typeof setCompanySetup>;
	readonly chrome: WorkspaceChrome | undefined;
	/** Check the handle at invocation; operation-specific readiness remains the service's job. */
	withActions<T>(operation: (actions: WorkspaceActions) => T): T | undefined;
	warm(path: string): void;
	signOut(): Promise<void>;
}

const servicesKey = Symbol('workspace-live-services');
export const setWorkspaceLiveServices = () => setContext(servicesKey, new WorkspaceLiveServices());
export const useWorkspaceLiveServices = () => getContext<WorkspaceLiveServices>(servicesKey);
