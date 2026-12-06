import { existsSync } from 'node:fs';
import { expect, it, vi, afterEach } from 'vitest';
import { getFunctionName } from 'convex/server';
import { loadInitialWorkspaceRoute } from '../../src/lib/server/workspace/initial-route';
import { load as workspaceLayoutLoad } from '../../src/routes/(app)/(workspace)/+layout.server';
import { load as invitation } from '../../src/routes/(app)/(entry)/invitation/+page.server';
const requests = vi.hoisted(() => ({
	pending: new Map<string, { resolve: (value: unknown) => void; signal: AbortSignal }>()
}));
vi.mock('convex/browser', () => ({
	ConvexHttpClient: class {
		signal!: AbortSignal;
		constructor(_url: string, options: any) {
			const fetch = vi.fn((_input, init) => {
				this.signal = init.signal;
				return Promise.resolve({});
			});
			const original = globalThis.fetch;
			globalThis.fetch = fetch as any;
			options.fetch('https://test.local', {});
			globalThis.fetch = original;
		}
		setAuth() {}
		query(ref: any) {
			return new Promise((resolve) =>
				requests.pending.set(getFunctionName(ref), { resolve, signal: this.signal })
			);
		}
		action(ref: any) {
			return this.query(ref);
		}
	}
}));
afterEach(() => {
	requests.pending.clear();
	vi.useRealTimers();
});
it('returns Contracts HTML immediately with one bounded, scoped bootstrap stream', async () => {
	vi.useFakeTimers();
	const event = () => ({
		locals: { auth: () => ({ sessionId: 's', userId: 'u', getToken: async () => 't' }) },
		isDataRequest: false,
		route: { id: '/(app)/(workspace)/contracts' },
		url: new URL('https://test.local/contracts'),
		params: {},
		request: { signal: new AbortController().signal },
		setHeaders: vi.fn()
	});
	const loadHome = async () => {
		const current = event();
		const initialRouteData = await loadInitialWorkspaceRoute(current as any);
		return workspaceLayoutLoad({
			...current,
			locals: { ...current.locals, initialRouteData }
		} as any) as any;
	};
	const result = await loadHome();
	expect(result.initialRouteData.pathname).toBe('/contracts');
	await vi.advanceTimersByTimeAsync(0);
	expect([...requests.pending.keys()]).toEqual(['accounts/accounts:homeBootstrap']);
	requests.pending
		.get('accounts/accounts:homeBootstrap')!
		.resolve({ viewer: null, home: null, setup: null });
	expect(await result.initialRouteData.startup).toEqual({
		viewer: null,
		home: null,
		setup: null,
		userId: 'u',
		sessionId: 's'
	});
	requests.pending.clear();
	const stalled = await loadHome();
	await vi.advanceTimersByTimeAsync(0);
	expect(requests.pending.get('accounts/accounts:homeBootstrap')!.signal.aborted).toBe(false);
	await vi.advanceTimersByTimeAsync(5_001);
	expect(await stalled.initialRouteData.startup).toBeNull();
	expect(requests.pending.get('accounts/accounts:homeBootstrap')!.signal.aborted).toBe(true);
});
it('streams an anonymous invitation and bounds a service that ignores cancellation', async () => {
	vi.useFakeTimers();
	const result = invitation({
		url: new URL(`https://test.local/invitation?invitation=${'x'.repeat(43)}`),
		locals: {},
		request: { signal: new AbortController().signal },
		setHeaders: vi.fn()
	} as any) as any;
	expect(result).not.toBeInstanceOf(Promise);
	expect(result.preview).toBeNull();
	expect(result.previewRequest).toBeInstanceOf(Promise);
	await vi.advanceTimersByTimeAsync(15_001);
	expect(await result.previewRequest).toEqual({
		preview: null,
		error: 'Unable to load this invitation. Please try again.'
	});
});

it('eliminates warm-nav __data.json stalls by omitting page.server files, skipping data requests, and avoiding url reads in authenticated workspace layout load', async () => {
	expect(existsSync('src/routes/(app)/(workspace)/contracts/+page.server.ts')).toBe(false);
	expect(
		existsSync('src/routes/(app)/(workspace)/contracts/(document)/[id]/+page.server.ts')
	).toBe(false);
	expect(existsSync('src/routes/(app)/(workspace)/template/+page.server.ts')).toBe(false);

	const dataNav = await loadInitialWorkspaceRoute({
		isDataRequest: true,
		route: { id: '/(app)/(workspace)/contracts' },
		url: new URL('https://test.local/contracts'),
		params: {},
		locals: { auth: () => ({ sessionId: 's', userId: 'u', getToken: async () => 't' }) },
		request: { signal: new AbortController().signal }
	} as any);
	expect(dataNav).toBeNull();
	expect(requests.pending.size).toBe(0);

	const result = workspaceLayoutLoad({
		locals: {
			auth: () => ({ sessionId: 's', userId: 'u', getToken: async () => 't' }),
			initialRouteData: null
		},
		get url(): URL {
			throw new Error('Authenticated workspace layout load must not read event.url');
		},
		setHeaders: vi.fn()
	} as any);
	expect(result).toEqual({
		workspaceIdentity: { userId: 'u', sessionId: 's' },
		layoutHints: null,
		initialRouteData: null
	});
});
