import type { Id } from '../../../src/convex/_generated/dataModel';
import { mount, onDestroy, unmount } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StartupHome } from '../../../src/lib/data/startup/data';
import type { StartupSetup } from '../../../src/lib/data/startup/data';
import type { WorkspaceLists } from '../../../src/lib/workspace/state/lists.svelte';
import { csmState } from '../csm/harnesses/csm-state.svelte';
import Harness from './harnesses/HomeSnappinessHarness.svelte';
import { observe, reactive } from '../../support/observers.svelte';
import { frameClock, settle } from '../../support/svelte';
import { navigating, page } from '../../support/navigation.svelte';
import {
	getContractSnapshotCache,
	releaseContractSnapshotCache,
	replaceContractCacheScope
} from '../../../src/lib/contracts/state/contract-store.svelte';
import { createCacheScope } from '../../../src/lib/contracts/browser-storage';
import { controlledClient } from '../../support/transport';
import { createdContract, documentFixture } from '../../support/document';
import { fixtureContentWire } from '../../support/content-wire';

const context = vi.hoisted(() => ({
	query: undefined as unknown,
	client: undefined as unknown,
	setup: undefined as unknown,
	retry: vi.fn(),
	arguments: [] as { kind: number; args: 'skip' | { membershipId: string; search?: string } }[]
}));
vi.mock('convex-svelte', () => ({
	useConvexClient: () => context.client,
	useQuery: () => ({ data: undefined, error: undefined, isLoading: false })
}));
vi.mock('$lib/data/state/paginated-query.svelte', () => ({
	usePaginatedQuery: (
		_ref: unknown,
		args: () => 'skip' | { membershipId: string; search?: string },
		options: { initialNumItems: number }
	) => {
		const pager = context.query as {
			status: string;
			results: unknown[];
			error: unknown;
			loadMore: (numItems: number) => void;
		};
		let previous: string | undefined;
		onDestroy(
			observe(args, (value) => {
				context.arguments.push({ kind: options.initialNumItems, args: value });
				const key = JSON.stringify(value);
				if (key === previous) return;
				previous = key;
				if (value !== 'skip') {
					pager.status = 'LoadingFirstPage';
					pager.results = [];
				}
			})
		);
		return {
			// The installed SDK rebuilds its aggregate array on reads, including status updates.
			get current() {
				return args() !== 'skip' && pager.status !== 'LoadingFirstPage' && !pager.error;
			},
			get results() {
				return [...pager.results];
			},
			get status() {
				return pager.status;
			},
			get isLoading() {
				return (
					!pager.error && (pager.status === 'LoadingFirstPage' || pager.status === 'LoadingMore')
				);
			},
			get error() {
				return pager.error;
			},
			get retrying() {
				return false;
			},
			loadMore: (numItems: number) => {
				pager.status = 'LoadingMore';
				pager.loadMore(numItems);
				return true;
			},
			retry: context.retry
		};
	}
}));
vi.mock('$lib/data/state/live-query.svelte', () => ({
	useLiveQuery: () => context.setup
}));
vi.mock(
	'$lib/integrations/components/IntegrationCatalog.svelte',
	() => import('../csm/harnesses/CsmChrome.svelte')
);
vi.mock(
	'$lib/integrations/components/HubSpotRelink.svelte',
	() => import('../csm/harnesses/CsmChrome.svelte')
);
let component: ReturnType<typeof mount> | undefined;
let clock: ReturnType<typeof frameClock>;
let visibility: PropertyDescriptor | undefined;
beforeEach(() => {
	vi.useFakeTimers();
	context.arguments = [];
	context.retry.mockReset();
	context.retry.mockImplementation(() => {
		const pager = context.query as { error: unknown; status: string };
		pager.error = undefined;
		pager.status = 'LoadingFirstPage';
	});
	context.setup = reactive({
		data: undefined as unknown,
		error: undefined,
		get currentData() {
			return this.data;
		},
		get currentRejected() {
			return Boolean(this.error);
		},
		isLoading: true,
		retrying: false,
		retry: vi.fn()
	});
	clock = frameClock();
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	vi.stubGlobal('IntersectionObserver', undefined); // Exercise the supported visible-card fallback, without a browser.
	vi.stubGlobal('matchMedia', () => ({
		matches: true,
		addEventListener() {},
		removeEventListener() {}
	}));
	visibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
	Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
	navigating.to = null;
	page.url = new URL('https://test.local/contracts');
	page.route.id = '/(app)/(workspace)/contracts';
	vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (
		this: HTMLElement
	) {
		return this.matches('article')
			? ([{ width: 250, height: 160 }] as unknown as DOMRectList)
			: ([] as unknown as DOMRectList);
	});
	vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
		return {
			top: 0,
			left: 0,
			bottom: 160,
			right: 250,
			width: 250,
			height: 160,
			x: 0,
			y: 0,
			toJSON() {}
		};
	});
});
afterEach(async () => {
	if (component) await unmount(component);
	releaseContractSnapshotCache();
	document.body.innerHTML = '';
	if (visibility) Object.defineProperty(document, 'visibilityState', visibility);
	else Reflect.deleteProperty(document, 'visibilityState');
	vi.useRealTimers();
});
async function fixture(
	scope: Partial<NonNullable<StartupHome>['scope']> = {},
	options: {
		deferAdmission?: boolean;
		deferContributor?: boolean;
		startup?: boolean;
		setup?: 'complete' | 'pending' | 'integrations';
		retained?: boolean;
	} = {}
) {
	const state = csmState();
	state.viewer.instructionsReady = true;
	state.session.workspaceAdmitted = true;
	const card = {
		hasUnreadComment: false,
		buyerLinkToken: null as string | null,
		id: 'contract-a' as Id<'contracts'>,
		templateVersionId: 'version-a' as Id<'templateVersions'>,
		title: 'Synthetic Buyer',
		createdAt: 1,
		hubspot: undefined,
		workBlock: null,
		savedAt: 1,
		creator: { name: 'Synthetic', avatarUrl: null }
	};
	const query = reactive({
		status: 'LoadingFirstPage',
		results: [] as (typeof card)[],
		error: undefined as Error | undefined,
		loadMore: vi.fn()
	});
	const data = createdContract(documentFixture());
	data.contract.templateVersionId = card.templateVersionId;
	const version = vi.fn(() => fixtureContentWire(data.snapshot, card.templateVersionId));
	const network = controlledClient((read) => {
		if (read.name === 'contracts/contracts:batchState')
			queueMicrotask(() =>
				read.update([
					{
						contractId: data.contract.id,
						contract: {
							...data.contract,
							buyerName: null,
							requestDelivery: null,
							buyerLink: null,
							hasUnreadComment: false,
							latestQuote: null
						}
					}
				])
			);
		else if (read.name === 'templates/templates:frozenContent')
			queueMicrotask(() => read.update(version()));
	});
	replaceContractCacheScope(
		createCacheScope({
			userId: state.session.userId!,
			profileId: state.viewer.profile.id,
			membershipId: state.viewer.membership.id
		})
	);
	const cache = getContractSnapshotCache(network.client);
	const allowBackground = vi.spyOn(cache, 'allowBackground');
	for (const method of [
		'pauseBackground',
		'suspendBackground',
		'backgroundCandidates',
		'loadFrozenVersion'
	] as const)
		vi.spyOn(cache, method);
	context.query = query;
	context.client = network.client;
	const startup: StartupHome = {
		sessionId: 'session',
		userId: 'user',
		scope: {
			profileId: state.viewer.profile.id,
			membershipId: state.viewer.membership.id,
			companyId: state.viewer.company.id,
			...scope
		},
		search: '',
		cursor: null,
		numItems: 24,
		contracts: { page: [card], isDone: true, continueCursor: '' }
	};
	const setup: StartupSetup | null =
		options.setup === 'pending'
			? null
			: {
					sessionId: 'session',
					userId: 'user',
					membershipId: state.viewer.membership.id,
					progress:
						options.setup === 'integrations'
							? { complete: false, nextStep: 'integrations', contractId: null }
							: { complete: true, nextStep: null, contractId: null }
				};
	if (options.retained) {
		query.results = [card];
		query.status = 'Exhausted';
	}
	const home = {
		get data() {
			return query.status !== 'LoadingFirstPage' && !query.error
				? { page: query.results, isDone: query.status === 'Exhausted', continueCursor: '' }
				: undefined;
		},
		get currentData() {
			return this.data;
		},
		get error() {
			return query.error;
		},
		get currentRejected() {
			return Boolean(query.error);
		},
		get rejected() {
			return Boolean(query.error);
		},
		get isLoading() {
			return query.status === 'LoadingFirstPage';
		},
		get retrying() {
			return false;
		},
		get isStale() {
			return false;
		},
		retry: vi.fn(() => {
			query.error = undefined;
			query.status = 'LoadingFirstPage';
		})
	};
	const unusedTeam = {
		current: false,
		results: [],
		status: 'LoadingFirstPage' as const,
		isLoading: true,
		error: undefined,
		retrying: false,
		loadMore: vi.fn(() => false),
		retry: vi.fn()
	};
	const lists: WorkspaceLists = {
		home,
		colleagues: unusedTeam,
		invitations: unusedTeam,
		openTeam: vi.fn()
	};
	if (options.deferAdmission) state.session.workspaceAdmitted = false;
	const startupData = reactive({
		home: options.startup === false ? null : startup,
		contributorEnabled: !options.deferContributor
	});
	component = mount(Harness, {
		target: document.body,
		props: {
			state,
			get startup() {
				return startupData.home;
			},
			setup,
			get contributorEnabled() {
				return startupData.contributorEnabled;
			},
			lists
		}
	});
	await settle();
	return {
		state,
		query,
		card,
		cache,
		allowBackground,
		network,
		version,
		lists,
		admit: () => (state.session.workspaceAdmitted = true),
		attachContributor: () => (startupData.contributorEnabled = true),
		provideStartup: () => (startupData.home = startup),
		rejectRead: (cause: Error) => {
			query.error = cause;
		}
	};
}

async function revealFirstVisit() {
	await clock.frame();
	await clock.frame();
	await settle();
}

it('shows a scoped startup card immediately while the live Home read is pending', async () => {
	const f = await fixture();
	expect(document.querySelector('#contracts-heading')).not.toBeNull();
	expect(contractCard()).not.toBeNull();
	await revealFirstVisit();
	expect(contractCard()).not.toBeNull();
	expect(f.query.status).toBe('LoadingFirstPage');
	expect(f.query.results).toEqual([]);
	expect(f.cache.allowBackground).not.toHaveBeenCalled();
});

it('warms one saved snapshot and shared template on idle and pauses during interaction', async () => {
	const f = await fixture();
	await revealFirstVisit();
	f.query.results = [f.card];
	f.query.status = 'Exhausted';
	await settle();
	expect(f.cache.allowBackground).not.toHaveBeenCalled();
	await clock.frame();
	expect(f.cache.allowBackground).not.toHaveBeenCalled();
	await clock.frame();
	// Wait for the lazy viewport contributor before advancing the shared owner's idle callback.
	await vi.waitFor(() => expect(f.cache.templateHint(f.card.id)).toBeDefined(), { interval: 5 });
	expect(f.cache.allowBackground).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(100);
	await settle();
	expect(f.cache.allowBackground).toHaveBeenCalled();
	expect(f.cache.backgroundCandidates).toHaveBeenLastCalledWith([f.card.id], []);
	await vi.waitFor(() => expect(f.cache.peek(f.card.id)?.status).toBe('ready'), { interval: 5 });
	expect(
		f.network.observations
			.filter((read) => read.name === 'contracts/contracts:batchState')
			.map((read) => read.args)
	).toEqual([{ contractIds: [f.card.id] }]);
	expect(f.version).toHaveBeenCalledTimes(1);
	expect(f.cache.loadFrozenVersion).toHaveBeenCalledTimes(1);
	expect(f.cache.loadFrozenVersion).toHaveBeenCalledWith(
		f.card.templateVersionId,
		f.state.viewer.company.id,
		expect.any(AbortSignal)
	);
	const calls = f.allowBackground.mock.calls.length;
	window.dispatchEvent(new Event('scroll'));
	await settle();
	expect(f.cache.suspendBackground).toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(249);
	await settle();
	expect(f.cache.allowBackground).toHaveBeenCalledTimes(calls);
	await vi.advanceTimersByTimeAsync(1);
	await settle();
	expect(f.allowBackground.mock.calls.length).toBeGreaterThan(calls);
});

it('hides unmatched displayed cards immediately without declaring a final empty result while search is pending', async () => {
	const f = await fixture();
	await revealFirstVisit();
	f.query.results = [f.card];
	f.query.status = 'Exhausted';
	await settle();
	expect(contractCard()).not.toBeNull();
	const input = searchInput();
	input.value = 'Another';
	input.dispatchEvent(new Event('input', { bubbles: true }));
	f.query.status = 'LoadingFirstPage';
	f.query.results = [];
	await settle();
	expect(contractCard()).toBeNull();
	expect(document.body.textContent).not.toContain('No contracts');
});

it.each([
	{ companyId: 'another-company' as Id<'companies'> },
	{ membershipId: 'another-membership' as Id<'memberships'> },
	{ profileId: 'another-profile' as Id<'profiles'> }
])('ignores startup cards with mismatched scope %o', async (scope) => {
	const f = await fixture(scope);
	await revealFirstVisit();
	expect(contractCard()).toBeNull();
	f.query.results = [f.card];
	f.query.status = 'Exhausted';
	await settle();
	expect(contractCard()).not.toBeNull();
});

function searchInput() {
	return document.querySelector<HTMLInputElement>('[aria-label="Search contracts"]')!;
}
function typeSearch(input: HTMLInputElement, value: string) {
	input.focus();
	input.value = value;
	input.dispatchEvent(new Event('input', { bubbles: true }));
}
function contractRequests() {
	return context.arguments
		.filter((entry) => entry.kind === 24 && entry.args !== 'skip')
		.map((entry) => entry.args);
}
function contractCard() {
	return document.querySelector('a[aria-label^="Open contract for Synthetic Buyer"]');
}

it('keeps the cold toolbar and headings while setup and rows appear as each becomes ready', async () => {
	const f = await fixture({}, { startup: false, setup: 'pending' });
	const input = searchInput();
	input.focus();
	expect(input.disabled).toBe(false);
	expect(document.querySelector('a[href="/contracts/new"]')).not.toBeNull();
	const heading = document.querySelector('#contracts-heading');
	expect(heading).not.toBeNull();
	expect(contractCard()).toBeNull();
	expect(document.body.textContent).not.toContain('Loading contracts');
	expect(document.body.textContent).not.toContain('No contracts');
	expect(document.querySelectorAll('.contracts article[aria-hidden="true"]')).toHaveLength(0);

	(context.setup as { data: unknown }).data = {
		complete: false,
		nextStep: 'integrations',
		contractId: null
	};
	await settle();
	const prompt = document.querySelector('.contracts a[href="/integrations"]');
	expect(prompt?.textContent).toBe('Explore integrations');
	expect(prompt!.compareDocumentPosition(heading!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	f.query.results = [f.card];
	f.query.status = 'Exhausted';
	await settle();
	expect(contractCard()).not.toBeNull();
	expect(searchInput()).toBe(input);
	expect(document.activeElement).toBe(input);
	await revealFirstVisit();
	expect(contractCard()).not.toBeNull();
	expect(
		heading!.compareDocumentPosition(contractCard()!) & Node.DOCUMENT_POSITION_FOLLOWING
	).toBeTruthy();
	expect(searchInput()).toBe(input);
	expect(document.activeElement).toBe(input);
});

it('filters retained live Home rows before the contributor or search page arrives', async () => {
	const f = await fixture({}, { startup: false, deferContributor: true, retained: true });
	expect(contractCard()).not.toBeNull();
	await revealFirstVisit();
	expect(contractCard()).not.toBeNull();
	expect(f.query.status).toBe('Exhausted');
	const input = searchInput();
	typeSearch(input, '  synthetic  ');
	await settle();
	expect(contractCard()).not.toBeNull();
	typeSearch(input, 'Missing');
	await settle();
	expect(contractCard()).toBeNull();
	expect(searchInput()).toBe(input);
	expect(document.activeElement).toBe(input);
	expect(document.body.textContent).not.toContain('No contracts');
	f.attachContributor();
	await vi.advanceTimersByTimeAsync(500);
	await settle();
	expect(contractRequests()).toEqual([{ search: 'Missing' }]);
});

it('reveals a delayed scoped startup page and filters matching titles while live search is pending', async () => {
	const f = await fixture({}, { startup: false, deferAdmission: true });
	expect(contractCard()).toBeNull();
	await revealFirstVisit();
	f.provideStartup();
	await settle();
	expect(contractCard()).not.toBeNull();

	const input = searchInput();
	typeSearch(input, 'Synthetic');
	await settle();
	expect(contractCard()).not.toBeNull();
	typeSearch(input, 'Other');
	await settle();
	expect(contractCard()).toBeNull();
	expect(document.body.textContent).not.toContain('No contracts');
	expect(f.query.status).toBe('LoadingFirstPage');
});

it('shows hoisted live rows together on return without the cold-entry staging', async () => {
	const f = await fixture({}, { startup: false, retained: true });
	expect(document.querySelector('#contracts-heading')).not.toBeNull();
	expect(contractCard()).not.toBeNull();
	expect(f.query.status).toBe('Exhausted');
	expect(document.body.textContent).not.toContain('Still getting your contracts');
});

it('uses the hoisted plain Home query and skips duplicate empty browse reads', async () => {
	const f = await fixture({}, { startup: false, retained: true });
	expect(contractRequests()).toEqual([]);
	expect(f.lists.home.currentData?.page).toEqual([f.card]);
});

it('keeps the actual focused input through live admission and skips empty browse until typing settles', async () => {
	const f = await fixture({}, { startup: false, deferAdmission: true });
	const input = searchInput();
	expect(input.disabled).toBe(false);
	expect(document.querySelectorAll('.contracts article[aria-hidden="true"]')).toHaveLength(0);
	typeSearch(input, '  Acme  ');
	await settle();
	await vi.advanceTimersByTimeAsync(50);
	f.admit();
	await settle();
	expect(searchInput()).toBe(input);
	expect(document.activeElement).toBe(input);
	expect(input.value).toBe('  Acme  ');
	expect(context.arguments).toContainEqual({ kind: 24, args: 'skip' });
	expect(contractRequests()).toEqual([]);
	expect(document.body.textContent).not.toContain('No contracts');
	await vi.advanceTimersByTimeAsync(449);
	expect(contractRequests()).toEqual([]);
	await vi.advanceTimersByTimeAsync(1);
	await settle();
	expect(contractRequests()).toEqual([{ search: 'Acme' }]);
	expect(searchInput()).toBe(input);
	expect(document.activeElement).toBe(input);
});

it('uses the already settled term when live admission follows debounce', async () => {
	const f = await fixture({}, { deferAdmission: true });
	const input = searchInput();
	typeSearch(input, 'Buyer');
	await settle();
	await vi.advanceTimersByTimeAsync(500);
	f.admit();
	await settle();
	expect(contractRequests()).toEqual([{ search: 'Buyer' }]);
	expect(searchInput()).toBe(input);
	expect(document.activeElement).toBe(input);
});

it('retains the same usable focused input, value and query across failed Home read and retry', async () => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	const f = await fixture({}, { startup: false });
	const input = searchInput();
	typeSearch(input, 'Before');
	await settle();
	f.rejectRead(new Error('read failed'));
	await settle();
	expect(document.body.textContent).toContain('We couldn’t load your contracts.');
	expect(searchInput()).toBe(input);
	expect(document.activeElement).toBe(input);
	typeSearch(input, 'After failure');
	await settle();
	await vi.advanceTimersByTimeAsync(500);
	const retry = [...document.querySelectorAll('button')].find(
		(button) => button.textContent?.trim() === 'Try again'
	)!;
	retry.click();
	await settle();
	expect(context.retry).toHaveBeenCalledTimes(1);
	expect((context.query as { error: unknown }).error).toBeUndefined();
	expect(searchInput()).toBe(input);
	expect(document.activeElement).toBe(input);
	expect(input.value).toBe('After failure');
	expect(contractRequests()).toEqual([{ search: 'After failure' }]);
});

it('enables creation from real prerequisites while contracts remain pending', async () => {
	const f = await fixture({}, { startup: false });
	f.state.viewer.instructionsReady = false;
	await settle();
	expect(document.querySelector('a[href="/contracts/new"]')).toBeNull();
	f.state.viewer.instructionsReady = true;
	f.state.session.workspaceAdmitted = false;
	await settle();
	expect(document.querySelector('a[href="/contracts/new"]')).toBeNull();
	f.state.session.workspaceAdmitted = true;
	await settle();
	expect(document.querySelector('a[href="/contracts/new"]')).not.toBeNull();
	expect(contractRequests()).toEqual([]);
	expect(context.arguments.every((entry) => entry.args === 'skip')).toBe(true);
	f.admit();
	await settle();
	expect(f.query.status).toBe('LoadingFirstPage');
	expect(document.querySelector('a[href="/contracts/new"]')).not.toBeNull();
	f.state.session.blocked = true;
	await settle();
	expect(document.querySelector('a[href="/contracts/new"]')).toBeNull();
});
