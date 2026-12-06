import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Harness from './harnesses/AuthoringSnappinessHarness.svelte';
import { TemplateAuthoringSession } from '../../../src/lib/playbook/state/template-authoring-session.svelte';
import { TemplateSource } from '../../../src/lib/playbook/state/template-source.svelte';
import { csmState } from '../csm/harnesses/csm-state.svelte';
import { companyId, documentFixture, membershipId } from '../../support/document';
import { controlledClient } from '../../support/transport';
import { settle } from '../../support/svelte';

vi.mock(
	'$lib/document/components/viewer/DocumentViewer.svelte',
	() => import('./harnesses/AuthoringSnappinessViewer.svelte')
);
vi.mock(
	'$lib/workspace/components/chrome/WorkspaceChrome.svelte',
	() => import('../csm/harnesses/CsmChrome.svelte')
);
let component: ReturnType<typeof mount> | undefined, session: TemplateAuthoringSession;
let buyerSession: TemplateAuthoringSession | undefined;
let templateSource: TemplateSource | undefined;
beforeEach(() => {
	vi.stubGlobal('matchMedia', () => ({
		matches: true,
		addEventListener() {},
		removeEventListener() {}
	}));
});
afterEach(async () => {
	if (component) await unmount(component);
	session?.destroy();
	buyerSession?.destroy();
	templateSource?.destroy();
	document.body.innerHTML = '';
});
function button(text: string) {
	return [...document.querySelectorAll<HTMLButtonElement>('button')].find(
		(b) => b.textContent?.trim() === text
	)!;
}
async function fixture() {
	const data = documentFixture(),
		network = controlledClient();
	const sourcePayload = {
		blocks: data.blocks,
		templateSourceId: data.structure.templateSourceId,
		templateSourceFingerprint: data.structure.templateSourceFingerprint
	};
	templateSource = new TemplateSource(network.client, membershipId);
	session = new TemplateAuthoringSession({
		templateSource,
		client: network.client,
		membershipId,
		companyId,
		audience: 'rep',
		registerEditor: () => () => {}
	});
	session.start();
	buyerSession = new TemplateAuthoringSession({
		templateSource,
		client: network.client,
		membershipId,
		companyId,
		audience: 'buyer',
		registerEditor: () => () => {}
	});
	component = mount(Harness, {
		target: document.body,
		props: { state: csmState(), authoring: session, buyerAuthoring: buyerSession }
	});
	await settle();
	network.publish('templates/sources:authoringSource', sourcePayload);
	network.publish('playbook/items:currentStructure', data.structure);
	await settle();
	return { data, network };
}

it('shows the anchored cold panel on the next update without loading copy, and stays closed after cancellation', async () => {
	const f = await fixture();
	const main = document.querySelector('main[aria-label="Template editor"]');
	button('Open item-0').click();
	flushSync();
	expect(
		document.querySelector('[aria-label="Instructions editor"] [aria-busy="true"]')
	).not.toBeNull();
	expect(document.querySelector('main[aria-label="Template editor"]')).toBe(main);
	expect(document.body.textContent).not.toMatch(/loading (?:these )?instructions/i);
	expect(session.controller.entry).toBeNull();
	button('Close').click();
	await settle();
	f.network.publishDetail(f.data.records[0]._id, f.data.detail(0));
	await settle();
	expect(document.querySelector('[aria-label="Instructions editor"]')).toBeNull();
	expect(session.controller.entry).toBeNull();
});

it('opens a warm panel without a busy intermediate state and closes Save with pending annotation before acknowledgement', async () => {
	const f = await fixture();
	session.itemPreload!([f.data.records[0]._id]);
	await settle();
	f.network.publishDetail(f.data.records[0]._id, f.data.detail(0));
	await settle();
	button('Open item-0').click();
	flushSync();
	expect(document.querySelector('[aria-busy="true"]')).toBeNull();
	const textarea = document.querySelector<HTMLTextAreaElement>(
		'[aria-label="Summary for this clause"]'
	)!;
	expect(textarea.value).toBe('Summary 0');
	textarea.value = 'Updated guidance';
	textarea.dispatchEvent(new Event('input', { bubbles: true }));
	await settle();
	button('Save').click();
	await settle();
	expect(f.network.mutation).toHaveBeenCalledTimes(1);
	expect(session.phase).toBe('saving');
	expect(document.querySelector('[aria-label="Instructions editor"]')).toBeNull();
	expect(document.querySelector('[aria-label="Pending annotation"]')?.textContent).toBe('pending');
	// The controlled transport never acknowledged the save.
});
