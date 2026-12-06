import type { Snippet } from 'svelte';
import type { CloseReason } from '$lib/ui/interactions';
import type { Id } from '../../convex/_generated/dataModel';
import type { BuyerLinkController } from './state/links.svelte';

/** A captured operation witness; availability alone is not settlement authority. */
export interface BuyerLinkAuthority {
	current(): boolean;
	copied(created: boolean): void;
	showError(message: string): void;
}

export interface BuyerActivityPanelProps {
	id: Id<'contracts'>;
	trigger: HTMLButtonElement;
	panelId: string;
	authority: BuyerLinkAuthority;
	onClose(reason: CloseReason): void;
}

/** Scoped services attach to persistent triggers without owning their DOM. */
export interface BuyerLinkActions {
	capture(): BuyerLinkAuthority | undefined;
	createController(
		id: Id<'contracts'>,
		token: () => string | null | undefined,
		authority: BuyerLinkAuthority,
		current: () => boolean
	): BuyerLinkController | undefined;
	readonly activityPanel: Snippet<[BuyerActivityPanelProps]>;
}
