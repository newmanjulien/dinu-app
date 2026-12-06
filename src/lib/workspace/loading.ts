import type { Component, Snippet } from 'svelte';
import type { Role } from '../../convex/accounts/lib/permissions';

export type WorkspacePresentation = {
	name?: string;
	avatarUrl?: string | null;
	companyName?: string;
	companyAvatarUrl?: string | null;
	instructionsReady?: boolean;
};

/** Presentation only; a quiet frame never admits account or workspace operations. */
export type WorkspaceLoadingProps = {
	state: {
		role?: Role;
		presentation?: WorkspacePresentation;
		canManageMembers: boolean;
		setupScheduled: boolean;
	};
	children?: Snippet;
};

/** Selected by universal route data, never returned from a server load. */
export type WorkspaceLoadingFrame = {
	routeId: string | null;
	component: Component<WorkspaceLoadingProps>;
};
