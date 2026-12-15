import { render } from 'svelte/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FunctionReturnType } from 'convex/server';
import type { Id } from '../../src/convex/_generated/dataModel';
import type { api } from '../../src/convex/_generated/api';
import { loadInitialWorkspaceRoute } from '../../src/lib/server/workspace/initial-route';
import { load as workspaceLayoutLoad } from '../../src/routes/(app)/(workspace)/+layout.server';
import { load as buyerLoad } from '../../src/routes/(buyer)/+layout.server';
import { page } from '../support/navigation.svelte';
import Harness from './harnesses/ContractTitleHarness.svelte';

const routeRead = vi.fn();
const transportReads: { path: string; args: unknown; credential: string | null }[] = [];
beforeEach(() => {
	// Keep the actual request owner and Convex encoding; control only HTTP delivery.
	vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
		const { path, args } = JSON.parse(String(init?.body));
		const authorization = new Headers(init?.headers).get('Authorization');
		const credential = authorization?.replace(/^Bearer /u, '') ?? null;
		transportReads.push({ path, args: args[0], credential });
		expect(init?.cache).toBe('no-store');
		expect(init?.signal).toBeInstanceOf(AbortSignal);
		const value =
			path === 'buyer/links:routeOpening'
				? { status: 'unavailable' }
				: path === 'discussions/discussions:list'
					? { viewer: null, threads: [] }
					: path === 'platform/startup:savedContent'
						? null
						: await routeRead(path, args[0], credential);
		return new Response(JSON.stringify({ status: 'success', value }));
	});
});

type SavedBootstrap = Extract<
	FunctionReturnType<typeof api.platform.startup.savedBootstrap>,
	{ status: 'current' }
>;
function savedBootstrap(buyerName: string | null): SavedBootstrap {
	const profileId = 'profile' as Id<'profiles'>;
	const membershipId = 'member' as Id<'memberships'>;
	const companyId = 'company' as Id<'companies'>;
	const templateVersionId = 'version' as Id<'templateVersions'>;
	return {
		status: 'current',
		buyerName,
		templateVersionId,
		viewer: {
			profile: { id: profileId, name: 'Rep', email: 'rep@example.com', avatarUrl: null },
			membership: { id: membershipId, companyId, role: 'admin', isOwner: true },
			company: {
				id: companyId,
				name: 'Ocean',
				avatarUrl: null,
				approvalEmail: null,
				setupCall: null,
				templateSource: null,
				deletion: null
			},
			permissions: {
				editCompanyProfile: true,
				manageMembers: true,
				manageTemplate: true,
				manageIntegrations: true,
				manageOwnership: true
			},
			needsInitialization: false,
			templateReady: true,
			instructionsReady: true
		},
		uiPreferences: {
			helpPreferences: { contract: false, contractComments: false },
			supportWidgetCollapsed: false
		},
		state: {
			id: 'saved-a' as Id<'contracts'>,
			createdAt: 1,
			companyId,
			creatorId: profileId,
			templateVersionId,
			title: 'Contract',
			savedAt: 1,
			stateRevision: 1,
			metadataRevision: 1,
			concessions: [],
			review: { generation: 0 },
			lastOperationId: null,
			workBlock: null,
			buyerName,
			requestDelivery: null,
			buyerLink: null,
			latestQuote: null,
			hubspot: undefined,
			hasUnreadComment: false
		},
		identity: {
			profileId,
			membershipId,
			companyId,
			role: 'admin',
			isOwner: true,
			contractId: 'saved-a' as Id<'contracts'>,
			stateRevision: 1,
			metadataRevision: 1,
			templateVersionId,
			templateSourceId: 'source' as Id<'templateSources'>,
			templateSourceFingerprint: 'fingerprint',
			versionAuthoringGeneration: 1,
			versionStructuralGeneration: 1,
			blockCount: 0,
			itemCount: 0,
			blocksJsonBytes: 24
		}
	};
}

const buyerCode = 'Ab3Cd4Ef5Gh6I';
const request = () => ({ signal: new AbortController().signal });
const savedEvent = () => ({
	isDataRequest: false,
	route: { id: '/(app)/(workspace)/contracts/(document)/[id]' },
	url: new URL('https://test.local/contracts/saved-a'),
	params: { id: 'saved-a' },
	locals: {
		auth: () => ({ userId: 'u', sessionId: 's', getToken: async () => 'saved-credential' })
	},
	request: request(),
	setHeaders: vi.fn()
});
const buyerEvent = (
	credential: { kind: 'anonymous' } | { kind: 'account'; token: string } | { kind: 'unknown' }
) => ({
	params: { token: buyerCode },
	url: new URL(`https://test.local/${buyerCode}`),
	locals: { buyerPageCredential: async () => credential },
	request: request(),
	cookies: { get: () => undefined, getAll: () => [], set: vi.fn() }
});
async function loadSaved() {
	const event = savedEvent();
	const initialRouteData = await loadInitialWorkspaceRoute(event as never);
	const data = await workspaceLayoutLoad({
		...event,
		locals: { ...event.locals, initialRouteData }
	} as never);
	if (!data || !data.initialRouteData?.resolvedRouteTitle)
		throw new Error('Saved title load returned no data.');
	return data;
}
async function loadBuyer(credential: Parameters<typeof buyerEvent>[0]) {
	const data = await buyerLoad(buyerEvent(credential) as never);
	if (!data) throw new Error('Buyer title load returned no data.');
	return data;
}
function firstResponseTitle(path: string, routeId: string, data: Record<string, unknown>) {
	page.url = new URL(path, 'https://test.local');
	page.route.id = routeId;
	page.params = routeId === '/(buyer)/[token=buyerCode]' ? { token: buyerCode } : { id: 'saved-a' };
	page.data = data;
	const html = render(Harness).head;
	return html.match(/<title>(.*?)<\/title>/u)?.[1];
}

afterEach(() => {
	routeRead.mockReset();
	transportReads.length = 0;
	page.data = {};
});

it.each([
	[{ status: 'current', buyerName: 'Ocean Buyer' }, 'Negotiate with Ocean Buyer'],
	[{ status: 'current', buyerName: null }, 'Negotiate a contract'],
	[{ status: 'unavailable' }, 'Contract not found']
] as const)(
	'sends the authorized saved-contract title in the first HTML for %j',
	async (current, title) => {
		routeRead.mockResolvedValue(
			current.status === 'current' ? savedBootstrap(current.buyerName) : current
		);
		const data = await loadSaved();
		expect(data.initialRouteData!.resolvedRouteTitle!.title).toBe(title);
		expect(
			firstResponseTitle('/contracts/saved-a', '/(app)/(workspace)/contracts/(document)/[id]', data)
		).toBe(title);
		expect(
			transportReads.find((read) => read.path === 'platform/startup:savedBootstrap')
		).toEqual({
			path: 'platform/startup:savedBootstrap',
			args: { contractId: 'saved-a' },
			credential: 'saved-credential'
		});
	}
);

it('fences initial saved-contract title by pathname so warm nav to another contract never flashes the previous title', async () => {
	routeRead.mockResolvedValue(savedBootstrap('Ocean Buyer'));
	const data = await loadSaved();
	expect(
		firstResponseTitle('/contracts/saved-a', '/(app)/(workspace)/contracts/(document)/[id]', data)
	).toBe('Negotiate with Ocean Buyer');
	// Warm SPA navigation to another contract keeps the initial layout's page.data without re-running layout load.
	page.url = new URL('/contracts/saved-b', 'https://test.local');
	page.route.id = '/(app)/(workspace)/contracts/(document)/[id]';
	page.params = { id: 'saved-b' };
	page.data = data;
	const html = render(Harness).head;
	expect(html.match(/<title>(.*?)<\/title>/u)?.[1]).toBe('Negotiate a contract');
});

it('keeps a failed saved-contract read distinct from a genuinely absent buyer name', async () => {
	routeRead.mockRejectedValue(new Error('read failed'));
	const data = await loadSaved();
	expect(data.initialRouteData!.resolvedRouteTitle).toEqual({
		kind: 'error',
		title: 'Couldn’t load contract'
	});
	expect(
		firstResponseTitle('/contracts/saved-a', '/(app)/(workspace)/contracts/(document)/[id]', data)
	).toBe('Couldn’t load contract');
});

it.each([
	[
		{ kind: 'anonymous' },
		{ status: 'current', audience: 'buyer', buyerName: 'Ocean Buyer' },
		'Review your contract'
	],
	[
		{ kind: 'account', token: 'seller-credential' },
		{ status: 'current', audience: 'buyer', buyerName: 'Ocean Buyer' },
		'Review your contract'
	],
	[
		{ kind: 'account', token: 'seller-credential' },
		{ status: 'current', audience: 'seller', contractId: 'saved-a', buyerName: 'Ocean Buyer' },
		'View contract as buyer'
	],
	[
		{ kind: 'account', token: 'seller-credential' },
		{ status: 'current', audience: 'seller', contractId: 'saved-a', buyerName: null },
		'View contract as buyer'
	],
	[{ kind: 'anonymous' }, { status: 'unavailable' }, 'Link unavailable'],
	[
		{ kind: 'account', token: 'seller-credential' },
		{ status: 'account-error' },
		'Couldn’t check your account'
	]
] as const)(
	'sends the verified buyer-link title in the first HTML for %j and %j',
	async (credential, current, title) => {
		routeRead.mockResolvedValue(
			current.status === 'current'
				? {
						companyName: 'Ocean',
						title: 'Contract',
						buyerRefreshable: false,
						templateVersionId: 'version',
						...current
					}
				: current
		);
		const data = await loadBuyer(credential);
		expect(data.resolvedRouteTitle.title).toBe(title);
		expect(firstResponseTitle(`/${buyerCode}`, '/(buyer)/[token=buyerCode]', data)).toBe(title);
		expect(transportReads.find((read) => read.path === 'buyer/links:pageContext')).toEqual({
			path: 'buyer/links:pageContext',
			args: { token: buyerCode },
			credential: credential.kind === 'account' ? credential.token : null
		});
		expect(
			transportReads.find((read) => read.path === 'buyer/links:routeOpening')?.credential
		).toBeNull();
		expect(
			transportReads.find((read) => read.path === 'discussions/discussions:list')?.credential
		).toBeNull();
		expect(JSON.stringify(data)).not.toContain('seller-credential');
	}
);

it('reports account verification and route-read failures as final error titles', async () => {
	const unknown = await loadBuyer({ kind: 'unknown' });
	expect(unknown.resolvedRouteTitle).toEqual({
		kind: 'account-error',
		title: 'Couldn’t check your account'
	});
	expect(transportReads.filter((read) => read.path === 'buyer/links:pageContext')).toEqual([]);
	expect(transportReads.every((read) => read.credential === null)).toBe(true);
	routeRead.mockRejectedValue(new Error('read failed'));
	const failed = await loadBuyer({ kind: 'anonymous' });
	expect(failed.resolvedRouteTitle).toEqual({ kind: 'error', title: 'Couldn’t open contract' });
	expect(firstResponseTitle(`/${buyerCode}`, '/(buyer)/[token=buyerCode]', failed)).toBe(
		'Couldn’t open contract'
	);
});
