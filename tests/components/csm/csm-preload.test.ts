import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Harness from './harnesses/CsmHarness.svelte';
import { controlledClient, deferred } from '../../support/transport';
import { csmState } from './harnesses/csm-state.svelte';
import { page, navigating, setNavigate } from '../../support/navigation.svelte';
import type { Availability } from '../../../src/lib/csm/state/availability.svelte';
import type { ConvexClient, OptimisticLocalStore } from 'convex/browser';

const context = vi.hoisted(() => ({ client: undefined as unknown, getToken: vi.fn() }));
vi.mock('convex-svelte', () => ({ useConvexClient: () => context.client }));
vi.mock('$lib/integrations/state/hubspot-deals.svelte', () => ({
	useHubSpotDeals: () => ({ connection: { data: undefined, error: undefined, isLoading: true } })
}));
vi.mock('svelte-clerk', () => ({
	useClerkContext: () => ({ session: { getToken: context.getToken } })
}));
vi.mock(
	'$lib/workspace/components/chrome/AppHeader.svelte',
	() => import('./harnesses/CsmChrome.svelte')
);
vi.mock(
	'$lib/workspace/components/chrome/AppStatus.svelte',
	() => import('./harnesses/CsmChrome.svelte')
);
vi.mock(
	'$lib/workspace/components/chrome/WorkspaceSaveStatus.svelte',
	() => import('./harnesses/CsmChrome.svelte')
);
vi.mock('$lib/workspace/state/chrome/workspace-feedback.svelte', () => ({
	getWorkspaceFeedback: () => ({ document: null })
}));
const now = +new Date('2026-11-06T12:00:00Z');
const start = '2026-11-07T12:00:00.000Z';
const ready: Availability = {
	status: 'ready',
	slots: [{ start, end: '2026-11-07T12:30:00.000Z' }],
	duration: 30,
	minimumBookingNotice: 0,
	slotsFetchedAt: now,
	refreshing: false
};
let network: ReturnType<typeof controlledClient>;
let setupStatus: unknown;
let setupReceipt: unknown;
let frames: Map<number, FrameRequestCallback>;
let mounted: ReturnType<typeof mount>[];
let availabilitySubscribe: ReturnType<
	typeof vi.fn<
		(observation: { update: (value: unknown) => void; error: (error: Error) => void }) => void
	>
>;
let action = vi.fn(async () => null);
let mutation = vi.fn<
	(reference: unknown, args: { operationId: string }, options?: unknown) => Promise<unknown>
>(async () => null);
let preferenceState: ReturnType<typeof csmState>;
async function settle() {
	for (let i = 0; i < 8; i++) {
		flushSync();
		await tick();
		await Promise.resolve();
	}
}
async function imports() {
	await settle();
	// Let Vite resolve actual dynamic Svelte modules; assertions use events/counts, not latency.
	await vi.waitFor(() => {
		flushSync();
		if (document.querySelector('dialog[open]'))
			expect(document.querySelector('.booking:not([aria-busy=true])')).not.toBeNull();
		else expect(document.querySelector('.widget-action')).not.toBeNull();
	});
	await settle();
}
async function paint() {
	await settle();
	for (let i = 0; i < 2; i++) {
		const batch = [...frames.values()];
		frames.clear();
		for (const frame of batch) frame(0);
		await settle();
	}
}
function route(path: string) {
	page.url = new URL(path, 'https://test.local');
	page.route.id = '/(app)/(workspace)' + path;
	page.state = {};
}
function button(label: string) {
	return [...document.querySelectorAll<HTMLButtonElement>('button')].find(
		(b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label
	)!;
}
function attach(state = csmState()) {
	preferenceState = state;
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(Harness, { target, props: { state } }));
	return state;
}
function receipt(value: unknown) {
	setupReceipt = value;
	network.publish('csm/bookings:current', value);
	network.publish('templates/setup:status', {
		...(setupStatus as object),
		progress: sharedSetup(),
		receipt: value
	});
}
function sharedSetup() {
	const status = setupStatus as { kind: string; progress?: { state: string } };
	return status.kind === 'booking'
		? (status.progress ?? { state: 'ready' })
		: { state: 'completed' };
}
function setup(value: unknown) {
	setupStatus = value;
	network.publish('templates/setup:status', {
		...(value as object),
		progress: sharedSetup(),
		receipt: setupReceipt
	});
}
const pending = {
	filename: 'contract.docx'
};
function chooseFile() {
	const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
	Object.defineProperty(input, 'files', {
		configurable: true,
		value: [new File(['synthetic'], 'contract.docx')]
	});
	input.dispatchEvent(new Event('change', { bubbles: true }));
}
async function open() {
	await imports();
	button('Expand support widget')?.click();
	await settle();
	document.querySelector<HTMLButtonElement>('.widget-action[aria-haspopup=dialog]')!.click();
	await imports();
}
async function close() {
	button('Close modal').click();
	await settle();
}
function unresolved(status = 'submitting', error: string | null = 'uncertain') {
	return {
		id: 'attempt',
		operationId: 'synthetic-operation',
		mode: 'support',
		status,
		start,
		timeZone: 'UTC',
		error
	};
}
beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(now);
	frames = new Map();
	let frameId = 0;
	vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
		frames.set(++frameId, callback);
		return frameId;
	});
	vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
	vi.stubGlobal('matchMedia', (query: string) => ({
		matches: query.includes('1000px'),
		media: query,
		addEventListener() {},
		removeEventListener() {}
	}));
	HTMLDialogElement.prototype.showModal = function () {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function () {
		this.open = false;
	};
	setupStatus = { kind: 'booking', progress: { state: 'ready' }, pending: null };
	setupReceipt = null;
	mounted = [];
	availabilitySubscribe = vi.fn((observation) => observation.update(ready));
	action.mockReset();
	action.mockResolvedValue(null);
	mutation.mockReset();
	mutation.mockResolvedValue(null);
	network = controlledClient((observation) => {
		if (observation.name === 'templates/setup:status')
			observation.update({
				...(setupStatus as object),
				progress: sharedSetup(),
				receipt: setupReceipt
			});
		if (observation.name === 'csm/bookings:cachedAvailability') availabilitySubscribe(observation);
	});
	context.client = {
		query: vi.fn(async () => ready),
		action,
		mutation: ((reference, args, options) => {
			const store = {
				getQuery: () => preferenceState.preferences,
				setQuery: (_reference: unknown, _args: unknown, value: object) =>
					Object.assign(preferenceState.preferences, value),
				getAllQueries: () => []
			} as OptimisticLocalStore;
			options?.optimisticUpdate?.(store, args);
			return mutation(reference, args as { operationId: string }, options);
		}) as ConvexClient['mutation'],
		connectionState: () => ({ isWebSocketConnected: false }),
		subscribeToConnectionState: () => () => {},
		onUpdate: network.onUpdate
	};
	context.getToken.mockResolvedValue('synthetic-token');
	localStorage.clear();
	route('/contracts');
	navigating.to = null;
	setNavigate(async (path) => {
		route(path);
	});
});
afterEach(async () => {
	for (const component of mounted) await unmount(component);
	document.body.innerHTML = '';
	vi.useRealTimers();
});
it('renders no support widget before template release, and keeps post-release help collapsed and idle until requested across revisions and route visits, including optional failure', async () => {
	route('/template/setup');
	const state = csmState();
	state.viewer.templateReady = false;
	state.preferences.supportWidgetCollapsed = true;
	availabilitySubscribe.mockImplementation((observation) =>
		observation.error(new Error('optional failure'))
	);
	attach(state);
	await paint();
	expect(availabilitySubscribe).not.toHaveBeenCalled();
	expect(document.querySelector('.widget-action')).toBeNull();
	route('/contracts');
	await paint();
	expect(availabilitySubscribe).not.toHaveBeenCalled();
	expect(document.querySelector('.widget-action')).toBeNull();
	state.viewer.templateReady = true;
	await paint();
	await imports();
	expect(availabilitySubscribe).not.toHaveBeenCalled();
	expect(button('Expand support widget')).toBeDefined();
	expect(document.querySelector('dialog[open]')).toBeNull();
	button('Expand support widget').click();
	await settle();
	expect(availabilitySubscribe).not.toHaveBeenCalled();
	state.revision++;
	await paint();
	expect(availabilitySubscribe).not.toHaveBeenCalled();
	route('/integrations');
	await paint();
	route('/contracts');
	await paint();
	expect(availabilitySubscribe).not.toHaveBeenCalled();
	document.querySelector('.widget-action')!.dispatchEvent(new Event('pointerenter'));
	await settle();
	expect(availabilitySubscribe).not.toHaveBeenCalled();
	expect(document.querySelector('dialog[open]')).toBeNull();
	await open();
	expect(availabilitySubscribe).toHaveBeenCalledTimes(1);
	receipt(null);
	await settle();
	button('Retry').click();
	await settle();
	expect(availabilitySubscribe).toHaveBeenCalledTimes(2);
});
it('waits for an unblocked owner to warm times and a fresh usable receipt to enable submission', async () => {
	const state = csmState();
	state.session.blocked = true;
	attach(state);
	await paint();
	expect(availabilitySubscribe).not.toHaveBeenCalled();
	state.session.blocked = false;
	await paint();
	await open();
	expect(availabilitySubscribe).toHaveBeenCalledTimes(1);
	const slot = document.querySelector<HTMLButtonElement>('.slot-button')!;
	expect(slot).not.toBeNull();
	expect(slot.disabled).toBe(true);
	const zone = document.querySelector<HTMLSelectElement>('select')!;
	expect(zone.disabled).toBe(true);
	zone.value = 'Europe/London';
	zone.dispatchEvent(new Event('change', { bubbles: true }));
	slot.dispatchEvent(new MouseEvent('click', { bubbles: true }));
	await settle();
	expect(mutation).not.toHaveBeenCalled();
	expect(availabilitySubscribe).toHaveBeenCalledTimes(1);
	receipt(null);
	await settle();
	expect(slot.disabled).toBe(false);
	slot.click();
	await settle();
	expect(button('Book')).toBeDefined();
	await close();
	expect(network.live('csm/bookings:cachedAvailability')).toHaveLength(0);
	await open();
	// Re-attaches live subscription while retaining the warm UTC snapshot across reopen.
	expect(availabilitySubscribe).toHaveBeenCalledTimes(2);
	expect(document.querySelector<HTMLButtonElement>('.slot-button')!.disabled).toBe(true);
	expect(network.live('csm/bookings:current')).toHaveLength(1);
	network.live('csm/bookings:current')[0].error(new Error('Receipt failed'));
	await settle();
	expect(document.querySelector('.booking')!.textContent).toContain('status couldn’t load');
	expect(document.querySelector('.slot-button')).toBeNull();
});
it('initially collapsed support stays idle until opening and unresolved receipt suppresses reopen reads until failed', async () => {
	const state = csmState();
	attach(state);
	await paint();
	await imports();
	expect(availabilitySubscribe).not.toHaveBeenCalled();
	await open();
	expect(availabilitySubscribe).toHaveBeenCalledTimes(1);
	receipt({ ...unresolved(), mode: 'support' });
	await settle();
	expect(network.live('csm/bookings:cachedAvailability')).toHaveLength(0);
	await close();
	await open();
	expect(availabilitySubscribe).toHaveBeenCalledTimes(1);
	receipt({ ...unresolved('failed', 'conflict'), mode: 'support' });
	await settle();
	expect(availabilitySubscribe).toHaveBeenCalledTimes(2);
});
it.each(['/template', '/contracts/new'])(
	'books before optional upload on /template/setup, waits durably, and updates help availability on release to %s',
	async (path) => {
		route('/template/setup');
		const state = csmState();
		state.form = true;
		state.viewer.templateReady = false;
		attach(state);
		await paint();
		await settle();
		expect(availabilitySubscribe).toHaveBeenCalledTimes(1);
		expect(document.querySelector('input[type=file]')).toBeNull();
		expect(document.querySelector('dialog[open]')).toBeNull();
		receipt({ ...unresolved('scheduled'), mode: 'setup' });
		await settle();
		// A private success callback alone cannot reveal upload controls.
		expect(document.querySelector('input[type=file]')).toBeNull();
		state.viewer.company.setupCall = {
			state: 'scheduled',
			start: '2026-11-14T15:00:00Z',
			end: '2026-11-14T15:30:00Z'
		};
		setup({ kind: 'upload' });
		await settle();
		vi.setSystemTime(now + 120_001);
		const order: string[] = [],
			upload = deferred<Response>();
		let pendingCalendar:
			{ update: (value: unknown) => void; error: (error: Error) => void } | undefined;
		availabilitySubscribe.mockImplementation((observation) => {
			order.push('calendar');
			pendingCalendar = observation;
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(() => {
				order.push('upload');
				return upload.promise;
			})
		);
		chooseFile();
		await settle();
		expect(order).toEqual(['upload']);
		upload.resolve(
			new Response(JSON.stringify({ pendingTemplateSourceId: 'templateSource', issues: [] }))
		);
		setup({ kind: 'waiting', pending });
		await settle();
		expect(document.querySelector('[aria-label="Waiting for Julien"]')!.textContent).toContain(
			'contract.docx'
		);
		expect(button('Choose a different file')).toBeDefined();
		expect(mutation).not.toHaveBeenCalled();
		expect(page.url.pathname).toBe('/template/setup');
		expect(document.querySelector('.widget-action')).toBeNull();
		expect(order).toEqual(['upload']);
		state.viewer.templateReady = true;
		state.viewer.company.setupCall = null;
		state.form = false;
		route(path);
		await paint();
		if (path === '/template') {
			expect(document.querySelector('.widget-action')).toBeNull();
			expect(document.querySelector('dialog[open]')).toBeNull();
			expect(order).toEqual(['upload']);
			expect(page.url.pathname).toBe(path);
			return;
		}
		await imports();
		expect(document.querySelector('dialog[open]')).toBeNull();
		await open();
		pendingCalendar!.update(ready);
		await settle();
		expect(order).toEqual(['upload', 'calendar']);
		expect(page.url.pathname).toBe(path);
	}
);
it('replaces the cache on transport change and ignores prior late work', async () => {
	route('/contracts');
	let firstObservation:
		{ update: (value: unknown) => void; error: (error: Error) => void } | undefined;
	availabilitySubscribe.mockImplementation((observation) => {
		firstObservation = observation;
	});
	const state = csmState();
	attach(state);
	await paint();
	await open();
	expect(availabilitySubscribe).toHaveBeenCalledTimes(1);
	state.session.transportGeneration++;
	availabilitySubscribe.mockImplementation((observation) => observation.update(ready));
	await paint();
	expect(document.querySelector('dialog[open]')).toBeNull();
	expect(availabilitySubscribe).toHaveBeenCalledTimes(1);
	await open();
	expect(availabilitySubscribe).toHaveBeenCalledTimes(2);
	firstObservation!.update({ ...ready, slots: [] });
	await settle();
	expect(document.querySelector('.slot-button')).not.toBeNull();
});
it('repeated uploads on /template/setup never render support or trigger calendar reads', async () => {
	route('/template/setup');
	const state = csmState();
	state.form = true;
	state.viewer.templateReady = false;
	state.viewer.company.setupCall = {
		state: 'scheduled',
		start: '2026-11-14T15:00:00Z',
		end: '2026-11-14T15:30:00Z'
	};
	setupStatus = { kind: 'upload' };
	attach(state);
	await paint();
	expect(document.querySelector('.widget-action')).toBeNull();
	vi.stubGlobal(
		'fetch',
		vi.fn(
			async () =>
				new Response(JSON.stringify({ pendingTemplateSourceId: 'templateSource', issues: [] }))
		)
	);
	const upload = async () => {
		chooseFile();
		await settle();
		setup({ kind: 'waiting', pending });
		await settle();
		expect(document.querySelector('[aria-label="Waiting for Julien"]')!.textContent).toContain(
			'contract.docx'
		);
		expect(document.querySelector('[role=alert]')).toBeNull();
	};
	await upload();
	button('Choose a different file').click();
	await settle();
	await upload();
	expect(availabilitySubscribe).not.toHaveBeenCalled();
	expect(mutation).not.toHaveBeenCalled();
	expect(page.url.pathname).toBe('/template/setup');
	expect(document.querySelector('.widget-action')).toBeNull();
	expect(document.querySelector('dialog[open]')).toBeNull();
});
it('submission invalidates before waiting and preserves expanded widget after booking', async () => {
	const state = attach();
	await paint();
	await open();
	receipt(null);
	await settle();
	const commit = deferred<{ bookingId: string; operationId: string }>();
	mutation.mockReturnValue(commit.promise);
	document.querySelector<HTMLButtonElement>('.slot-button')!.click();
	await settle();
	button('Book').click();
	await settle();
	const args = mutation.mock.calls[0][1];
	await close();
	await open();
	expect(availabilitySubscribe).toHaveBeenCalledTimes(1);
	// Adopt the pending receipt from a fresh subscription after reopening.
	receipt({ ...unresolved('submitting'), operationId: args.operationId });
	await settle();
	// A mismatched bound receipt cannot clear the advisory unresolved hint.
	receipt({ ...unresolved('failed', 'conflict'), id: 'another-attempt' });
	await settle();
	await close();
	await open();
	expect(availabilitySubscribe).toHaveBeenCalledTimes(1);
	receipt({ ...unresolved('submitting'), operationId: args.operationId });
	await settle();
	receipt({ ...unresolved('scheduled'), operationId: args.operationId });
	await settle();
	expect(document.querySelector('dialog[open]')!.textContent).toContain('Your call is booked');
	commit.resolve({ bookingId: 'attempt', operationId: args.operationId });
	await settle();
	await close();
	await imports();
	// Booking leaves the widget expanded; only the member's dismissal collapses it.
	expect(button('Dismiss support widget')).toBeDefined();
	document.querySelector('.widget-action')!.dispatchEvent(new Event('pointerenter'));
	await settle();
	expect(availabilitySubscribe).toHaveBeenCalledTimes(1);
});
