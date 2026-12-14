import { mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '../../../src/convex/_generated/dataModel';
import { BuyerDocumentStore } from '../../../src/lib/buyer/state/document-store.svelte';
import type { BuyerHostComponent } from '../../../src/lib/buyer/state/buyer-session.svelte';
import {
	DiscussionStore,
	type DiscussionThread
} from '../../../src/lib/discussions/state/discussion-store.svelte';
import DiscussionRootCard from '../../../src/lib/discussions/components/DiscussionRootCard.svelte';
import { settle } from '../../support/svelte';
import { controlledClient } from '../../support/transport';
import BuyerContractFailureHarness from './harnesses/BuyerContractFailureHarness.svelte';

const thread: DiscussionThread = {
	id: 'thread' as Id<'discussionThreads'>,
	replies: [],
	contentRevision: 1,
	anchor: {
		start: { kind: 'source', point: { sourceKey: 'clause', offset: 0 } },
		end: { kind: 'source', point: { sourceKey: 'clause', offset: 6 } },
		quote: 'Clause'
	},
	root: {
		id: 'message' as Id<'discussionMessages'>,
		text: 'Question about clause',
		revision: 1,
		createdAt: 1,
		operationId: null,
		author: { key: 'buyer', name: 'Buyer', avatarUrl: null, buyer: true }
	}
};

let component: ReturnType<typeof mount> | undefined;
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
});

describe('buyer discussion regressions', () => {
	it('renders a thread without creating reply or edit composers during render', async () => {
		const transport = controlledClient();
		const session = new DiscussionStore(
			transport.client as unknown as ConstructorParameters<typeof DiscussionStore>[0],
			{ kind: 'buyer', token: 'Ab3Cd4Ef5Gh6I' },
			() => 1
		);
		try {
			component = mount(DiscussionRootCard, {
				target: document.body,
				props: { thread, session, canRead: false, onActivate: () => {} }
			});
			await settle();
			expect(document.body.textContent).toContain('Question about clause');
			expect(session.replyComposer(thread.id)).toBeUndefined();
			expect(session.editComposer(thread.root.id)).toBeUndefined();
		} finally {
			session.destroy();
		}
	});

	it('shows a retryable error when the contract renderer throws', async () => {
		const transport = controlledClient();
		const contract = new BuyerDocumentStore('Ab3Cd4Ef5Gh6I', transport.client);
		contract.help.configure({ kind: 'manual', variant: 'buyer-link-buyer' });
		contract.help.considerAutomatic();
		contract.headerPresented = true;
		contract.allowed = true;
		contract.content = {
			templateVersionId: 'version' as Id<'templateVersions'>,
			status: 'current',
			companyName: 'Ocean Company',
			buyerName: 'Ocean Buyer',
			buyerRefreshable: false,
			displayIdentity: 'published:1',
			title: 'Contract',
			contentRevision: 1,
			blocks: [],
			concessions: {},
			appliedOverlays: [],
			rawExplanations: []
		};
		const failingHost = (() => {
			throw new Error('Renderer failed');
		}) as unknown as BuyerHostComponent;
		contract.mountReady = true;
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			component = mount(BuyerContractFailureHarness, {
				target: document.body,
				props: { contract, host: failingHost }
			});
			await settle();
			expect(contract.error).toContain('We couldn’t display this contract.');
			expect(document.querySelector('[role="alert"]')?.textContent).toContain(
				'We couldn’t display this contract.'
			);
			expect(document.querySelector('[role="alert"] button')?.textContent).toContain('Retry');
			expect(log).toHaveBeenCalledWith('Buyer contract failed', { stage: 'construction' });
		} finally {
			contract.destroy();
			log.mockRestore();
		}
	});
});
