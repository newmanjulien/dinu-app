import { render } from 'svelte/server';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { page } from '../support/navigation.svelte';
import BuyerHarness from '../components/loading/harnesses/BuyerLoadingHarness.svelte';
import Harness from '../components/loading/harnesses/LoadingHarness.svelte';
const external = vi.hoisted(() => ({
	clerk: { isLoaded: false, auth: {}, session: null, user: null }
}));
vi.mock('svelte-clerk', () => ({ useClerkContext: () => external.clerk }));
vi.mock(
	'$lib/auth/components/SessionStatus.svelte',
	() => import('../components/csm/harnesses/CsmChrome.svelte')
);
vi.mock('$lib/auth/account-preload', () => ({ preloadDestination: async () => {} }));

it.each([
	['/contracts', '/(app)/(workspace)/contracts', false],
	['/login', '/(app)/(entry)/login', true]
])('server renders %s without waiting for authentication', (path, id, entry) => {
	page.url = new URL(path as string, 'https://test.local');
	page.route.id = id as string;
	page.params = {};
	page.data = {};
	const result = render(Harness, { props: { entry: Boolean(entry) } });
	expect(result.body).toContain('data-workspace-frame');
	expect(result.body).not.toContain('data-private-content');
	if (entry) expect(result.body).toContain('aria-label="Email"');
	else {
		expect(result.body).toContain('Search contracts');
		expect(result.body).toContain('contracts-heading');
		expect(result.body).not.toContain('article');
	}
	if (path === '/contracts') {
		mkdirSync('.svelte-kit/loading-fixtures', { recursive: true });
		writeFileSync('.svelte-kit/loading-fixtures/workspace.html', result.body);
	}
});

it('server renders the buyer root route while validation is unresolved', () => {
	page.url = new URL('https://test.local/Ab3Cd4Ef5Gh6I');
	page.route.id = '/(buyer)/[token=buyerCode]';
	page.params = { token: 'Ab3Cd4Ef5Gh6I' };
	page.data = {};
	const result = render(BuyerHarness);
	const header = result.body.match(/<header\b[^>]*>([\s\S]*?)<\/header>/)?.[1];
	expect(header?.replace(/<!--[\s\S]*?-->|<[^>]*>/g, '').trim()).toBe('');
	expect(result.body).toContain('role="status"');
	expect(result.body).not.toContain('data-private-buyer');
});
