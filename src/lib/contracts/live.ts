import type { Snippet } from 'svelte';
import type { Action } from 'svelte/action';
import type { api } from '../../convex/_generated/api';
import type { useReadPaginatedQuery } from '$lib/data/state/read-paginated-query.svelte';
import type { SavedContractCard } from '$lib/contracts/card';
import type { BuyerLinkActions } from '$lib/buyer/card-actions';
import type { SaveStatus } from '$lib/contracts/state/editors.svelte';

/** Route-owned live contributions; no document resources belong to the card renderer. */
export interface ContractsLive {
	readonly browsing: boolean;
	readonly query: string | undefined;
	readonly browse: ReturnType<typeof useReadPaginatedQuery<typeof api.contracts.contracts.browse>>;
	readonly creationButton: Snippet;
	readonly cardActions: BuyerLinkActions;
	readonly setupBusy: string | null;
	readonly canCreateSetupLink: boolean;
	createSetupLink(): void;
	readonly observe: Action<HTMLElement, SavedContractCard>;
	statusFor(id: string): SaveStatus | undefined;
	isDeleted(id: string): boolean;
	showMore(limit: number): void;
	present(limit: number | undefined, pending: boolean): void;
	warm(id: string): void;
	cool(id: string): void;
}
