import { getContext, setContext } from 'svelte';
import type { BuyerActivity } from './activity.svelte';
import type { BuyerDocumentStore } from './document-store.svelte';
import type { BuyerSeller } from './seller.svelte';

export type BuyerHostComponent = typeof import('../components/BuyerDocument.svelte').default;

let hostCodePromise: Promise<BuyerHostComponent> | undefined;

/** Warm the lazy buyer document host module without coupling data stores to Svelte UI. */
export function loadBuyerDocumentHost(): Promise<BuyerHostComponent> {
	return (hostCodePromise ??= import('../components/BuyerDocument.svelte')
		.then((module) => module.default)
		.catch((error) => {
			hostCodePromise = undefined;
			throw error;
		}));
}

/** Unified buyer-route context replacing separate activity/contract/seller contexts. */
export interface BuyerSession {
	readonly activity?: BuyerActivity;
	readonly document: BuyerDocumentStore;
	readonly seller?: BuyerSeller;
}

const key = Symbol('buyer-session');

export function setBuyerSession(session: BuyerSession): BuyerSession {
	return setContext(key, session);
}

export function getBuyerSession(): BuyerSession {
	return getContext<BuyerSession>(key);
}
