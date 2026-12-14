import { ImmutableContentStore } from '../../../../src/lib/document/source/immutable-content';
import { materializeContent } from '../../../../src/lib/document/source/content-wire';
import { fixtureOperationId } from '../../../support/operation';
import { getFunctionName, type FunctionReturnType } from 'convex/server';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import type { Id } from '../../../../src/convex/_generated/dataModel';
import { api } from '../../../../src/convex/_generated/api';
import { AccountLifecycle } from '../../../../src/lib/auth/state/account-lifecycle.svelte';
import { BuyerLinkController } from '../../../../src/lib/buyer/state/links.svelte';
import type { SessionEditor } from '../../../../src/lib/workspace/state/viewer-session.svelte';
import type { ContractConcession } from '../../../../src/lib/contracts/changes';
import { DraftStore, type ContractDraft } from '../../../../src/lib/contracts/state/draft-store.svelte';
import { ContractStore } from '../../../../src/lib/contracts/state/contract-store.svelte';
import type { LiveContractState } from '../../../../src/lib/contracts/saved';
import { WorkspaceFeedback } from '../../../../src/lib/workspace/state/chrome/workspace-feedback.svelte';
import type { ContractSaveRequest } from '../../../../src/lib/contracts/state/persistence.svelte';
import { CONTRACT_CHOICE_SAVE_DELAY_MS } from '../../../../src/lib/contracts/state/persistence.svelte';
import type { TemplateContent } from '../../../../src/lib/templates/model';
import Harness from './RouteHarness.svelte';
import { page, screen, setNavigate } from '../../../support/navigation.svelte';
import { rendering } from './rendering.svelte';
import { controlledClient, deferred } from '../../../support/transport';

const context = vi.hoisted(() => ({ client: undefined as unknown, cache: undefined as unknown }));
vi.mock('convex-svelte', () => ({
	useConvexClient: () => context.client,
	useAuth: () => ({ isAuthenticated: true }),
	useQuery: (ref: Parameters<typeof getFunctionName>[0]) => ({
		data:
			getFunctionName(ref) === 'hubspot/connections:status'
				? {
						status: 'uninstalled',
						enabled: false,
						accountId: null,
						installedAt: null,
						configured: false
					}
				: { versionId: 'version' }
	})
}));
vi.mock('$lib/contracts/components/SavedDocumentFrame.svelte', () => import('./Viewer.svelte'));
vi.mock('$lib/onboarding/CompanyNameDialog.svelte', () => import('./NameDialog.svelte'));
vi.mock('$lib/contracts/state/contract-store.svelte', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('../../../../src/lib/contracts/state/contract-store.svelte')>();
	return {
		...actual,
		getContractSnapshotCache: () => context.cache
	};
});

const contract = (
	id = 'contract-a',
	stateRevision = 1,
	concessions: ContractConcession[] = [],
	operation: string | null = null,
	metadataRevision = stateRevision
): LiveContractState => ({
	id: id as Id<'contracts'>,
	createdAt: 1,
	companyId: 'company' as Id<'companies'>,
	creatorId: 'profile' as Id<'profiles'>,
	templateVersionId: 'version' as Id<'templateVersions'>,
	stateRevision,
	metadataRevision,
	title: 'Buyer',
	savedAt: 1,
	concessions,
	review: { generation: 0 },
	lastOperationId: operation,
	workBlock: null
});

function concessionsAfter(
	selections: Readonly<Record<string, string>>,
	approval = false
): ContractConcession[] {
	return Object.entries(selections)
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([itemId, optionId]) => ({
			itemId: itemId as Id<'playbookItems'>,
			optionId,
			status: approval ? 'pending' : 'approved'
		}));
}

const template = (approval = false): TemplateContent => ({
	blockCount: 0,
	itemCount: 1,
	blocks: [],
	items: [
		{
			audience: 'rep',
			id: 'item-a' as Id<'playbookItems'>,
			createdAt: 1,
			companyId: 'company' as Id<'companies'>,
			contentRevision: 1,
			instructions: {},
			approvalPolicy: approval
				? { kind: 'required', instructions: 'Approval required' }
				: { kind: 'none' },
			trigger: {
				id: 'trigger',
				target: {
					kind: 'text',
					range: {
						start: { sourceKey: 'text', offset: 0 },
						end: { sourceKey: 'text', offset: 1 }
					}
				}
			},
			concessions: [
				{
					id: 'preferred',
					tier: 'preferred',
					description: 'Choice',
					changes: [
						{
							target: {
								kind: 'text',
								range: {
									start: { sourceKey: 'text', offset: 0 },
									end: { sourceKey: 'text', offset: 1 }
								}
							},
							replacement: [{ kind: 'text', text: 'Updated' }]
						}
					]
				}
			]
		}
	]
});

function draft(id = 'contract-a'): ContractDraft {
	const base = contract(id);
	const selections = { ['item-a' as Id<'playbookItems'>]: 'preferred' };
	return {
		version: 1,
		baseStateRevision: base.stateRevision,
		selections,
		conflict: false,
		request: {
			id: id as Id<'contracts'>,
			operationId: fixtureOperationId('original-operation'),
			selections: { ...selections },
			expectedStateRevision: base.stateRevision
		}
	};
}

type Options = ConstructorParameters<typeof ContractStore>[0];
const owners: { destroy(): void }[] = [];
const controllers: AccountLifecycle[] = [];
const mounted: ReturnType<typeof mount>[] = [];

async function settle() {
	flushSync();
	await Promise.all([
		import('../../../../src/lib/contracts/components/ContractCreation.svelte'),
		import('../../../../src/lib/contracts/components/SavedContract.svelte')
	]);
	for (let i = 0; i < 6; i++) {
		await Promise.resolve();
		flushSync();
		await tick();
	}
}

async function waitForChoiceSave() {
	await new Promise((resolve) => setTimeout(resolve, CONTRACT_CHOICE_SAVE_DELAY_MS));
	await settle();
}

function fixture({
	approval = false,
	read = true,
	start = true,
	controller
}: {
	approval?: boolean;
	read?: boolean;
	start?: boolean;
	controller?: AccountLifecycle;
} = {}) {
	const states = new Map<string, LiveContractState | null>();
	const writes: { request: ContractSaveRequest; result: ReturnType<typeof deferred<any>> }[] = [];
	let aggregate!: SessionEditor;
	let initialRead = read;
	let failures = 0;
	let removal = deferred<null>();
	const liveState = (id: string) => {
		const value = states.has(id) ? states.get(id) : contract(id);
		return value
			? {
					...value,
					buyerName: null,
					requestDelivery: null,
					buyerLink: null,
					hasUnreadComment: false
				}
			: null;
	};
	const network = controlledClient((observation) => {
		queueMicrotask(() => {
			if (observation.released) return;
			const id = (observation.args.contractId ?? observation.args.id)!;
			switch (observation.name) {
				case 'templates/sources:authoringSource':
					observation.update({
						blocks: template(approval).blocks,
						templateSourceId: 'source',
						templateSourceFingerprint: 'templateSource'
					});
					break;
				case 'contracts/contracts:state':
					if (!initialRead) break;
					if (failures > 0) {
						failures--;
						observation.error(new Error('Read failed'));
					} else observation.update(liveState(id));
			}
		});
	});
	const client = {
		onUpdate: network.onUpdate,
		mutation: vi.fn((ref, args) => {
			const name = getFunctionName(ref);
			if (name === 'contracts/contracts:remove') return removal.promise;
			if (name === 'contracts/contracts:rename') return Promise.resolve(null);
			if (name === 'contracts/contracts:create')
				return Promise.resolve({
					status: 'created',
					id: 'contract-b',
					contract: contract('contract-b')
				});
			const result = deferred<any>();
			writes.push({ request: args, result });
			return result.promise;
		})
	};
	const immutable = new ImmutableContentStore<TemplateContent>();
	const cache = {
		peek: vi.fn(() => undefined),
		restore: vi.fn(async () => undefined),
		templateHint: vi.fn(() => undefined),
		invalidate: vi.fn(),
		loadFrozenVersion: vi.fn(async () => template(approval)),
		acceptFrozenContent: vi.fn((wire, _companyId, signal, blocks) =>
			materializeContent<TemplateContent>(wire, blocks).then((content) => {
				signal?.throwIfAborted();
				return content;
			})
		),
		retainFrozenVersion: vi.fn((versionId, _companyId, content) =>
			immutable.retainVersion(versionId, content)
		),
		seedConfirmed: vi.fn((data) => data),
		updateState: vi.fn(),
		confirmMetadata: vi.fn(),
		remove: vi.fn(),
		isDeleted: () => false
	};
	const feedback: WorkspaceFeedback = new WorkspaceFeedback(() => owner.notices);
	const owner: ContractStore = new ContractStore({
		userId: 'user',
		membershipId: 'membership' as Id<'memberships'>,
		companyId: 'company' as Id<'companies'>,
		client: client as unknown as Options['client'],
		cache,
		registerEditor: (editor) => {
			aggregate = editor;
			if (controller) return controller.registerEditor(editor);
			editor.resume();
			return () => {};
		}
	});
	owners.push(feedback, owner);
	owner.configure(true, false, 0);
	if (start) owner.start();
	return {
		owner,
		feedback,
		cache,
		client,
		writes,
		get aggregate() {
			return aggregate;
		},
		get removal() {
			return removal;
		},
		current: () => states.get('contract-a') ?? contract(),
		setRead(value: boolean) {
			initialRead = value;
		},
		failNext() {
			failures++;
		},
		publish(id: string, state: LiveContractState | null) {
			states.set(id, state);
			for (const observation of network.live('contracts/contracts:state'))
				if (observation.args.contractId === id) observation.update(liveState(id));
		},
		setState(id: string, state: LiveContractState | null) {
			states.set(id, state);
		},
		active(id?: string) {
			return network
				.live('contracts/contracts:state')
				.filter((o) => id === undefined || o.args.contractId === id).length;
		},
		ack(index = 0) {
			const write = writes[index];
			const contractId = (write.request as unknown as { contractId: string }).contractId;
			const state = contract(
				contractId,
				(states.get(contractId)?.stateRevision ?? 1) + 1,
				concessionsAfter(write.request.selections, approval),
				write.request.operationId
			);
			states.set(contractId, state);
			write.result.resolve({ status: 'saved', state });
			return state;
		}
	};
}

function show(f: ReturnType<typeof fixture>) {
	context.client = f.client;
	context.cache = f.cache;
	const target = document.createElement('div');
	document.body.append(target);
	const component = mount(Harness, { target, props: { sessions: f.owner } });
	mounted.push(component);
	return target;
}

function buyerLinkFixture(owner: ContractStore, current = () => contract()) {
	type Client = ConstructorParameters<typeof BuyerLinkController>[0];
	const latest: FunctionReturnType<typeof api.buyer.links.ensureLatest> = {
		id: 'link' as Id<'buyerLinks'>,
		token: 'Ab3Cd4Ef5Gh6I',
		createdAt: 0,
		created: true
	};
	const query = vi.fn<Client['query']>().mockImplementation(async (ref) => {
		expect(getFunctionName(ref)).toBe('contracts/contracts:state');
		const state = current();
		return {
			...state,
			buyerName: null,
			requestDelivery: null,
			buyerLink: null,
			hasUnreadComment: false
		} as FunctionReturnType<typeof ref>;
	});
	const action = vi.fn<Client['action']>().mockResolvedValue(latest);
	const writeText = vi.fn().mockResolvedValue(undefined);
	const onCopied = vi.fn();
	vi.stubGlobal('navigator', { clipboard: { writeText } });
	const links = new BuyerLinkController(
		{
			query,
			action,
			connectionState: () => ({
				isWebSocketConnected: true,
				hasInflightRequests: false,
				timeOfOldestInflightRequest: null,
				hasEverConnected: true,
				connectionCount: 1,
				connectionRetries: 0,
				inflightMutations: 0,
				inflightActions: 0
			})
		},
		owner,
		'membership' as Id<'memberships'>,
		'contract-a' as Id<'contracts'>,
		onCopied
	);
	owners.push(links);
	return { links, latest, query, action, writeText, onCopied };
}

beforeEach(() => {
	HTMLDialogElement.prototype.showModal = function () {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function () {
		this.open = false;
	};
	rendering.ready = true;
	sessionStorage.clear();
	screen.home = false;
	screen.destination = { kind: 'saved', id: 'contract-a' };
	page.data = { contractRoute: { id: 'contract-a' } };
	page.url = new URL('https://test.local/contracts/contract-a');
	setNavigate(async (path) => {
		page.url = new URL(path, page.url);
		page.data = {};
		await tick();
		if (path === '/contracts') screen.home = true;
		else {
			screen.home = false;
			screen.destination = { kind: 'saved', id: path.split('/').pop()! };
		}
		await tick();
	});
});
afterEach(async () => {
	for (const component of mounted.splice(0)) await unmount(component);
	for (const controller of controllers.splice(0)) controller.destroy();
	for (const owner of owners.splice(0)) owner.destroy();
	DraftStore.clearUserDrafts('user');
	document.body.innerHTML = '';
	vi.useRealTimers();
});

export {
	contract,
	concessionsAfter,
	template,
	draft,
	controllers,
	settle,
	waitForChoiceSave,
	fixture,
	show,
	buyerLinkFixture
};
