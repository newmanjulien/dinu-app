import type { AuthObject } from '@clerk/backend';

declare global {
	namespace App {
		interface Locals {
			contentHints?: readonly import('$lib/data/content-hint-codec').ContentHintScope[];
			auth?: () => AuthObject;
			workspaceRequest?: import('$lib/server/workspace/request').WorkspaceRequest | null;
			initialRouteData?: import('$lib/server/workspace/initial-route').InitialRouteData | null;
			buyerPageCredential?: () => Promise<import('$lib/server/buyer/token').BuyerCredential>;
		}
		interface PageData {
			workspaceLoading?: import('$lib/workspace/loading').WorkspaceLoadingFrame;
			initialRouteData?: import('$lib/server/workspace/initial-route').InitialRouteData | null;
			layoutHints?: import('$lib/workspace/layout-hint-cookie').LayoutHint | null;
			buyerOpening?: Promise<import('$lib/buyer/startup').BuyerOpening | null> | null;
			buyerDiscussions?: Promise<import('$lib/discussions/validators').DiscussionList | null> | null;
		}
	}
}

export {};
