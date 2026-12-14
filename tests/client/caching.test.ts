import { fixtureContentWire } from '../support/content-wire';
import { getFunctionName } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../src/convex/_generated/api';
import type { Id } from '../../src/convex/_generated/dataModel';
import { createCacheScope } from '../../src/lib/contracts/browser-storage';
import type { SnapshotClient } from '../../src/lib/data/query-once';
import { ImmutableContentStore } from '../../src/lib/document/source/immutable-content';
import { DocumentCompiler } from '../../src/lib/document/compose/compiled-document';
import {
	getContractSnapshotCache,
	releaseContractSnapshotCache,
	replaceContractCacheScope
} from '../../src/lib/contracts/state/contract-store.svelte';
import type { ReadyContract } from '../../src/lib/contracts/saved';
import { block, item } from '../support/contract-data';
import { observeSnapshotStorage } from './snapshot-storage-observer';

const id = 'synthetic-contract' as Id<'contracts'>;
const itemId = 'synthetic-item' as Id<'playbookItems'>;
const companyId = 'synthetic-company' as Id<'companies'>;
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
function fixture(): ReadyContract {
	return {
		id,
		status: 'ready',
		contract: {
			id,
			createdAt: 1,
			creatorId: 'synthetic-profile' as Id<'profiles'>,
			companyId,
			templateVersionId: 'synthetic-template' as Id<'templateVersions'>,
			stateRevision: 0,
			metadataRevision: 0,
			title: 'Synthetic Buyer',
			savedAt: 123,
			concessions: [],
			review: { generation: 0 },
			lastOperationId: null
		},
		snapshot: {
			blockCount: 1,
			itemCount: 1,
			blocks: [block],
			items: [
				{
					...item,
					contentRevision: 1,
					companyId,
					id: itemId,
					createdAt: 1
				}
			]
		}
	};
}

function networkFixture() {
	const data = fixture();
	const state = vi.fn().mockResolvedValue({
		...data.contract,
		buyerName: null,
		requestDelivery: null,
		buyerLink: null,
		hasUnreadComment: false,
		latestQuote: null
	});
	const version = vi
		.fn()
		.mockResolvedValue(fixtureContentWire(data.snapshot, data.contract.templateVersionId));
	const versionReleased = vi.fn();
	const client: SnapshotClient = {
		onUpdate: vi
			.fn<SnapshotClient['onUpdate']>()
			.mockImplementation((reference, args, callback, onError) => {
				let subscribed = true;
				const work =
					getFunctionName(reference) === getFunctionName(api.contracts.contracts.state)
						? state()
						: getFunctionName(reference) === getFunctionName(api.contracts.contracts.batchState)
							? state().then((value: { id: string } | null) =>
									(
										(args as { contractIds?: string[] } | undefined)?.contractIds ??
										(value ? [value.id] : [])
									).map((contractId) => ({
										contractId,
										contract: value && value.id === contractId ? value : null
									}))
								)
							: version();
				void work.then(
					(value: never) => {
						if (subscribed) callback(value);
					},
					(error: Error) => {
						if (subscribed) onError?.(error);
					}
				);
				const unsubscribe = () => {
					if (!subscribed) return;
					subscribed = false;
					if (getFunctionName(reference) === getFunctionName(api.templates.templates.frozenContent))
						versionReleased();
				};
				return Object.assign(unsubscribe, { unsubscribe, getCurrentValue: () => undefined });
			})
	};
	return { client, state, version, versionReleased };
}

describe('snapshot caching work', () => {
	let storage: ReturnType<typeof observeSnapshotStorage>;

	beforeEach(() => {
		storage = observeSnapshotStorage();
		vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, cookie: '' }));
		vi.stubGlobal('location', new URL('https://performance.test'));
		vi.stubGlobal('window', new EventTarget());
		replaceContractCacheScope(
			createCacheScope({
				userId: 'synthetic-user',
				profileId: 'synthetic-profile' as Id<'profiles'>,
				membershipId: 'synthetic-membership' as Id<'memberships'>
			})
		);
	});

	afterEach(async () => {
		releaseContractSnapshotCache();
		vi.useRealTimers();
		try {
			await storage.close();
		} finally {
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
		}
	});

	it.each(['intent', 'navigation'] as const)(
		'respects %s lifetime when handing off background downloads',
		async (phase) => {
			// Keep IndexedDB's actual event loop; only reservation/deadline clocks are synthetic.
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			const { client, state, version, versionReleased } = networkFixture();
			const started = deferred<void>();
			const response = deferred<ReturnType<typeof fixtureContentWire<ReadyContract['snapshot']>>>();
			version.mockImplementation(() => {
				started.resolve();
				return response.promise;
			});
			const cache = getContractSnapshotCache();
			cache.connect(client);
			cache.backgroundCandidates([id]);
			cache.allowBackground();
			await started.promise;
			expect(version).toHaveBeenCalledTimes(1);
			cache.reserveIntent(id);
			let finishNavigation = () => {};
			if (phase === 'navigation') {
				const finishPreviousNavigation = cache.reserveNavigation(id);
				finishNavigation = cache.reserveNavigation(id);
				finishPreviousNavigation();
				// Repeated capture must preserve the current navigation's longer lifetime.
				cache.reserveIntent(id);
			}
			cache.pauseBackground();
			await vi.advanceTimersByTimeAsync(1499);
			expect(versionReleased).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(2);
			expect(versionReleased).toHaveBeenCalledTimes(phase === 'navigation' ? 0 : 1);

			const opened = cache.load(id, client);
			finishNavigation();
			if (phase === 'navigation') expect(versionReleased).not.toHaveBeenCalled();
			const commit = storage.committedVersion('synthetic-template');
			response.resolve(
				fixtureContentWire(fixture().snapshot, fixture().contract.templateVersionId)
			);
			expect(await opened).toEqual(fixture());
			await commit;
			const downloads = phase === 'navigation' ? 1 : 2;
			expect(state).toHaveBeenCalledTimes(downloads);
			expect(version).toHaveBeenCalledTimes(downloads);
			expect(versionReleased).toHaveBeenCalledTimes(downloads);
			expect(storage.immutableWrites).toBe(1);
		}
	);

	it('reopens from memory and revalidates mutable state while restoring immutable content without another download or write', async () => {
		const { client, state, version } = networkFixture();
		const initialCommit = storage.committedVersion('synthetic-template');
		const first = await getContractSnapshotCache().load(id, client);
		expect(first.status).toBe('ready');
		await initialCommit;
		expect(await getContractSnapshotCache().load(id, client)).toBe(first);
		expect(state).toHaveBeenCalledTimes(1);
		expect(version).toHaveBeenCalledTimes(1);
		expect(storage.immutableWrites).toBe(1);
		releaseContractSnapshotCache();

		const cache = getContractSnapshotCache();
		const reopened = await cache.load(id, client);
		expect(reopened).toEqual(first);
		expect(state).toHaveBeenCalledTimes(2);
		expect(version).toHaveBeenCalledTimes(1);
		expect(storage.immutableWrites).toBe(1);
		if (reopened.status !== 'ready') throw new Error('Expected a ready fixture.');
		const confirmedState = {
			...reopened.contract,
			title: 'Confirmed Buyer',
			concessions: [{ itemId, optionId: 'preferred', status: 'approved' as const }],
			stateRevision: 1,
			metadataRevision: 1,
			lastOperationId: 'confirmed-operation'
		};
		const updated = cache.updateState(id, confirmedState);
		expect(updated?.snapshot).toBe(reopened.snapshot);
		expect(updated?.contract).toMatchObject(confirmedState);
		expect(await cache.load(id, client)).toEqual(updated);
		state.mockResolvedValue({
			...confirmedState,
			buyerName: null,
			requestDelivery: null,
			buyerLink: null,
			hasUnreadComment: false
		});
		releaseContractSnapshotCache();
		expect(await getContractSnapshotCache().load(id, client)).toEqual(updated);
		expect(state).toHaveBeenCalledTimes(3);
		expect(version).toHaveBeenCalledTimes(1);
		expect(storage.immutableWrites).toBe(1);
	});

	it('seeds confirmed content without a download, keeps newer revisions and rejects deleted seeds', async () => {
		const cache = getContractSnapshotCache();
		const data = fixture();
		const commit = storage.committedVersion('synthetic-template');
		const snapshot = await cache.acceptFrozenContent(
			fixtureContentWire(data.snapshot, data.contract.templateVersionId),
			companyId,
			undefined,
			undefined,
			'query'
		);
		if (!snapshot) throw new Error('Expected accepted fixture content.');
		const accepted = cache.seedConfirmed({ ...data, snapshot });
		expect(accepted).toEqual(data);
		expect(accepted?.snapshot).toBe(snapshot);
		expect(accepted).not.toBe(data);
		await commit;
		const { client, state, version } = networkFixture();
		expect(await cache.load(id, client)).toBe(accepted);
		expect(state).not.toHaveBeenCalled();
		expect(version).not.toHaveBeenCalled();
		cache.updateState(id, {
			...data.contract,
			title: 'Latest',
			concessions: [],
			stateRevision: 2,
			metadataRevision: 2,
			lastOperationId: 'latest'
		});
		expect(cache.seedConfirmed(data)?.contract.stateRevision).toBe(2);
		expect(cache.peek(id)?.snapshot).toBe(accepted?.snapshot);
		expect(storage.immutableWrites).toBe(1);
		cache.remove(id);
		expect(cache.seedConfirmed(data)).toBeUndefined();
		expect(await cache.load(id, client)).toEqual({ id, status: 'missing' });
	});

	it('shares canonical prose across certified and raw intake, compiles once, and protects active pins from eviction', () => {
		const data = fixture();
		const wire = fixtureContentWire(data.snapshot, data.contract.templateVersionId);
		const store = new ImmutableContentStore<ReadyContract['snapshot']>(2, 1024 * 1024);
		const compiler = new DocumentCompiler();

		const pinned = store.retainVersion('version-certified', data.snapshot, {
			fingerprint: wire.identity.templateSourceFingerprint,
			jsonBytes: wire.identity.blocksJsonBytes
		});
		const rawCopy = structuredClone(data.snapshot);
		const second = store.rememberVersion('version-raw', rawCopy);

		// Certified and uncertified paths converge on the exact same 64-hex key and canonical blocks ref.
		expect(pinned.definition.source.identity).toBe(wire.identity.templateSourceFingerprint);
		expect(second.source.identity).toBe(wire.identity.templateSourceFingerprint);
		expect(second.content.blocks).toBe(pinned.definition.content.blocks);

		const compiledA = compiler.compile(pinned.definition.content.blocks);
		const compiledB = compiler.compile(second.content.blocks);
		expect(compiledB).toBe(compiledA);
		expect(compiler.builds).toBe(1);

		// Exceeding recordLimit evicts unpinned versions while preserving the actively pinned version.
		store.rememberVersion('version-other-1', {
			...structuredClone(data.snapshot),
			blocks: [{ ...structuredClone(block), blockKey: 'other-1' }]
		});
		store.rememberVersion('version-other-2', {
			...structuredClone(data.snapshot),
			blocks: [{ ...structuredClone(block), blockKey: 'other-2' }]
		});
		store.rememberVersion('version-other-3', {
			...structuredClone(data.snapshot),
			blocks: [{ ...structuredClone(block), blockKey: 'other-3' }]
		});
		expect(store.version('version-certified')).toBe(pinned.definition);
		expect(store.version('version-raw')).toBeUndefined();

		pinned.release();
		store.close();
	});

	it('promotes settled SSR content via compact frozenObservation without duplicate frozenContent WS prose transfer', async () => {
		const data = fixture();
		const versionId = data.contract.templateVersionId;
		const wire = fixtureContentWire(data.snapshot, versionId);
		const observation = vi.fn().mockResolvedValue(wire.identity);
		const fullContent = vi.fn().mockResolvedValue(wire);
		const client: SnapshotClient = {
			onUpdate: vi
				.fn<SnapshotClient['onUpdate']>()
				.mockImplementation((reference, _args, callback, onError) => {
					let subscribed = true;
					const name = getFunctionName(reference);
					const work =
						name === getFunctionName(api.templates.templates.frozenObservation)
							? observation()
							: fullContent();
					void work.then(
						(value: never) => {
							if (subscribed) callback(value);
						},
						(error: Error) => {
							if (subscribed) onError?.(error);
						}
					);
					const unsubscribe = () => {
						subscribed = false;
					};
					return Object.assign(unsubscribe, { unsubscribe, getCurrentValue: () => undefined });
				})
		};

		const cache = getContractSnapshotCache(client);
		const streamed = await cache.acceptFrozenContent(
			wire,
			companyId,
			undefined,
			undefined,
			'stream'
		);
		expect(streamed).toBeDefined();

		const loaded = await cache.loadFrozenVersion(versionId, companyId);
		expect(loaded).toBe(streamed);
		expect(observation).toHaveBeenCalledTimes(1);
		expect(fullContent).not.toHaveBeenCalled();

		// Revocation check: a rejected frozenObservation refuses to promote streamed content.
		releaseContractSnapshotCache();
		observation.mockRejectedValueOnce(new Error('Access revoked'));
		const freshCache = getContractSnapshotCache(client);
		await freshCache.acceptFrozenContent(wire, companyId, undefined, undefined, 'stream');
		await expect(freshCache.loadFrozenVersion(versionId, companyId)).rejects.toThrow(
			'Access revoked'
		);
		expect(fullContent).not.toHaveBeenCalled();
	});
});
