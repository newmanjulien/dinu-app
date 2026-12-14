import { mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '../../../src/convex/_generated/dataModel';
import type { ContractBuyerLink } from '../../../src/lib/contracts/saved';
import type { ContractSession } from '../../../src/lib/contracts/state/contract-session.svelte';
import type { DocumentAnnotation } from '../../../src/lib/playbook/document-overlay';
import type {
	setViewerSession,
	Viewer
} from '../../../src/lib/workspace/state/viewer-session.svelte';
import { block } from '../../support/contract-data';
import { settle } from '../../support/svelte';
import { controlledClient } from '../../support/transport';
import CommentsViewHarness from './harnesses/CommentsViewHarness.svelte';

type Summary = { itemId: string; annotations: readonly DocumentAnnotation[] };
const state = vi.hoisted(() => ({
	client: undefined as unknown,
	viewerStub: {
		annotationItems: [] as readonly Summary[],
		select: undefined as ((itemId: string, annotationId: string) => boolean) | undefined
	}
}));

vi.mock('convex-svelte', () => ({
	useConvexClient: () => state.client
}));

vi.mock(
	'$lib/document/components/viewer/DocumentViewer.svelte',
	() => import('./harnesses/CommentsViewerStub.svelte')
);

let component: ReturnType<typeof mount> | undefined;
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	delete (globalThis as Record<string, unknown>).__commentsViewerStub;
	document.body.replaceChildren();
});

describe('ContractCommentsView buyer explanation guarantee', () => {
	it('renders a buyer explanation directly from the frozen contract snapshot', async () => {
		const transport = controlledClient();
		state.client = Object.assign(transport.client, {
			connectionState: () => ({ isWebSocketConnected: true }),
			subscribeToConnectionState: () => () => {}
		});
		(globalThis as Record<string, unknown>).__commentsViewerStub = state.viewerStub;

		const buyerItemId = 'buyer-item-1' as Id<'playbookItems'>;
		const explanation = 'Plain-English buyer explanation from the frozen contract snapshot.';
		const editor = {
			id: 'contract-1' as Id<'contracts'>,
			buyerName: 'Acme Corp',
			snapshot: {
				blockCount: 1,
				itemCount: 1,
				blocks: [block],
				items: [
					{
						audience: 'buyer' as const,
						id: buyerItemId,
						createdAt: 1,
						companyId: 'company-1' as Id<'companies'>,
						contentRevision: 1,
						trigger: {
							id: 'buyer-trigger',
							target: {
								kind: 'text' as const,
								range: {
									start: { sourceKey: 'text-1', offset: 0 },
									end: { sourceKey: 'text-1', offset: 9 }
								}
							}
						},
						explanation
					}
				]
			}
		} as unknown as ContractSession;

		const buyerLink: ContractBuyerLink = {
			id: 'link-1' as Id<'buyerLinks'>,
			token: 'Ab3Cd4Ef5Gh6I',
			createdAt: 1,
			contentRevision: 1,
			concessions: {}
		};
		const viewer = {
			profile: {
				id: 'profile-1' as Id<'profiles'>,
				name: 'Rep User',
				email: 'rep@example.com',
				avatarUrl: null
			},
			membership: {
				id: 'membership-1' as Id<'memberships'>,
				role: 'rep' as const,
				isOwner: false
			},
			company: {
				id: 'company-1' as Id<'companies'>,
				name: 'Dinu',
				avatarUrl: null,
				approvalEmail: null,
				deletion: null
			},
			permissions: {
				editCompanyProfile: false,
				manageMembers: false,
				manageTemplate: false,
				manageIntegrations: false,
				manageOwnership: false
			},
			needsInitialization: false
		} as unknown as Viewer;
		const session = {
			blocked: false,
			preparedSessionId: 'session-1',
			transportGeneration: 1
		} as unknown as Parameters<typeof setViewerSession>[0];

		component = mount(CommentsViewHarness, {
			target: document.body,
			props: { editor, buyerLink, viewer, session }
		});
		await settle();

		expect(state.viewerStub.annotationItems).toHaveLength(1);
		expect(state.viewerStub.annotationItems[0].itemId).toBe(buyerItemId);
		const annotationId = state.viewerStub.annotationItems[0].annotations[0].id;
		expect(state.viewerStub.select?.(buyerItemId, annotationId)).toBe(true);
		await settle();

		expect(
			document.body.querySelector('[aria-label="Clause explanation"]')?.textContent
		).toContain(explanation);
	});
});
