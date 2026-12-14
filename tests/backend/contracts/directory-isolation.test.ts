// @vitest-environment edge-runtime
import { describe, expect, it } from 'vitest';
import type { GenericDatabaseReader, GenericDatabaseWriter } from 'convex/server';
import type { MutationCtx, QueryCtx } from '../../../src/convex/_generated/server';
import type { DataModel, Id } from '../../../src/convex/_generated/dataModel';
import { home } from '../../../src/convex/contracts/contracts';
import {
	request as requestApproval,
	complete as completeApproval
} from '../../../src/convex/contracts/approvals';
import { commit as commitQuote } from '../../../src/convex/hubspot/quotes';
import { buyerWrite } from '../../../src/convex/discussions/discussions';
import { isBuyerItem } from '../../../src/lib/playbook/model';
import {
	api,
	internal,
	fixture,
	integrationClock,
	application,
	currentContract,
	decision,
	playbookState
} from '../../support/linked-contract';
import { block, item as repItem } from '../../support/contract-data';
import { installQuotes, quoteArgs } from '../hubspot/quote-fixtures';
import { fixtureOperationId } from '../../support/operation';

integrationClock();

type DbCounts = {
	reads: Record<string, number>;
	writes: Record<string, number>;
};

function observeDb<T extends GenericDatabaseReader<DataModel> | GenericDatabaseWriter<DataModel>>(
	db: T
) {
	const counts: DbCounts = { reads: {}, writes: {} };
	const bump = (bucket: Record<string, number>, table: unknown) => {
		const key = String(table);
		bucket[key] = (bucket[key] ?? 0) + 1;
	};
	const proxied = new Proxy(db, {
		get(target, prop, receiver) {
			const value = Reflect.get(target, prop, receiver);
			if (typeof value !== 'function') return value;
			return (...args: unknown[]) => {
				if (prop === 'get' || prop === 'query') bump(counts.reads, args[0]);
				if (prop === 'insert' || prop === 'patch' || prop === 'replace' || prop === 'delete')
					bump(counts.writes, args[0]);
				return value.apply(target, args);
			};
		}
	});
	return { db: proxied, counts };
}

type EndpointHandler<Ctx, Args, Result> = {
	_handler: (ctx: Ctx, args: Args) => Promise<Result>;
};

describe('contractDirectory isolation guarantees', () => {
	it('reads 0 contracts docs on contracts.home', async () => {
		const f = await fixture();
		const { result, counts } = await f.t.run(async (ctx) => {
			const { db, counts } = observeDb(ctx.db);
			const result = await (
				home as unknown as EndpointHandler<
					QueryCtx,
					Record<string, never>,
					{ page: { id: Id<'contracts'> }[] }
				>
			)._handler({ ...ctx, db }, {});
			return { result, counts };
		});
		expect(result.page.map((row) => row.id)).toEqual([f.id]);
		expect(counts.reads.contracts ?? 0).toBe(0);
		expect(counts.reads.contractDirectory ?? 0).toBeGreaterThan(0);
	});

	it('performs 0 contractDirectory writes on approvals.request, approvals.complete, and hubspotQuotes.commit', async () => {
		const f = await fixture();
		await f.repClient.mutation(api.contracts.contracts.save, {
			...application(f),
			membershipId: f.rep.membershipId
		});
		const afterSave = await playbookState(f);

		const requestCounts = await f.repClient.run(async (ctx) => {
			const { db, counts } = observeDb(ctx.db);
			await (requestApproval as unknown as EndpointHandler<MutationCtx, unknown, unknown>)._handler(
				{ ...ctx, db },
				{
					membershipId: f.rep.membershipId,
					contractId: f.id,
					expectedGeneration: afterSave.review.generation,
					operationId: fixtureOperationId('dir-iso-request')
				}
			);
			return counts;
		});
		expect(requestCounts.writes.contracts ?? 0).toBeGreaterThan(0);
		expect(requestCounts.writes.contractDirectory ?? 0).toBe(0);

		await f.t.mutation(
			api.contracts.approvals.decide,
			await decision(f, 'approve', 'dir-iso-approve')
		);
		const afterDecide = await playbookState(f);
		const completion = afterDecide.review.completion;
		if (completion?.kind !== 'awaitingConfirmation')
			throw new Error('Expected awaitingConfirmation completion');

		const completeCounts = await f.t.run(async (ctx) => {
			const { db, counts } = observeDb(ctx.db);
			await (
				completeApproval as unknown as EndpointHandler<MutationCtx, unknown, unknown>
			)._handler(
				{ ...ctx, db },
				{
					membershipId: f.owner.membershipId,
					contractId: f.id,
					expectedGeneration: afterDecide.review.generation,
					expectedDecidedAt: completion.decidedAt,
					operationId: fixtureOperationId('dir-iso-complete')
				}
			);
			return counts;
		});
		expect(completeCounts.writes.contracts ?? 0).toBeGreaterThan(0);
		expect(completeCounts.writes.contractDirectory ?? 0).toBe(0);

		await installQuotes(f);
		const contract = await currentContract(f);
		const fileId = await f.t.run(({ storage }) =>
			storage.store(new Blob(['<p>Synthetic contract.</p>'], { type: 'text/html;charset=utf-8' }))
		);
		await f.t.mutation(internal.platform.storageOwnership.register, {
			fileId,
			owner: { kind: 'company', companyId: f.owner.companyId }
		});
		const baseQuote = await quoteArgs(f, 'dir-iso-quote');
		const quoteCounts = await f.t.run(async (ctx) => {
			const { db, counts } = observeDb(ctx.db);
			const result = await (
				commitQuote as unknown as EndpointHandler<MutationCtx, unknown, { kind: string }>
			)._handler(
				{ ...ctx, db },
				{
					...baseQuote,
					fileId,
					fingerprint: 'a'.repeat(64),
					payloadHash: 'b'.repeat(64),
					canonicalKey: 'c'.repeat(64),
					preparedTemplateVersionId: contract.root.templateVersionId,
					expectedTitle: contract.root.title
				}
			);
			expect(result.kind).toBe('reused');
			return counts;
		});
		expect(quoteCounts.writes.hubspotQuotePushes ?? 0).toBeGreaterThan(0);
		expect(quoteCounts.writes.contractDirectory ?? 0).toBe(0);
	});

	it('performs 0 contracts writes when a buyer comment flips directory unread state', async () => {
		const f = await fixture();
		const contract = await currentContract(f);
		const link = await f.t.mutation(internal.buyer.links.capture, {
			membershipId: f.owner.membershipId,
			contractId: f.id,
			token: 'Ab3Cd4Ef5Gh6I',
			operationId: fixtureOperationId('dir-iso-link'),
			expectedStateRevision: contract.root.stateRevision
		});
		const counts = await f.root.run(async (ctx) => {
			const { db, counts } = observeDb(ctx.db);
			await (buyerWrite as unknown as EndpointHandler<MutationCtx, unknown, unknown>)._handler(
				{ ...ctx, db },
				{
					token: link.token,
					browserToken: 'a'.repeat(64),
					operationId: fixtureOperationId('dir-iso-comment'),
					command: {
						kind: 'create',
						contentRevision: 1,
						anchor: {
							start: { kind: 'source', point: { sourceKey: 'text-1', offset: 0 } },
							end: { kind: 'source', point: { sourceKey: 'text-1', offset: 9 } },
							quote: 'Synthetic'
						},
						text: 'Question on this clause'
					}
				}
			);
			return counts;
		});
		expect(counts.writes.contracts ?? 0).toBe(0);
		expect(counts.writes.contractDirectory ?? 0).toBeGreaterThan(0);
		const directory = await f.t.run(({ db }) =>
			db
				.query('contractDirectory')
				.withIndex('by_contractId', (q) => q.eq('contractId', f.id))
				.unique()
		);
		expect(directory?.hasUnreadComment).toBe(true);
	});
});

describe('frozen contract buyer-item preservation guarantee', () => {
	it('retains buyer explanations on frozen contract content reads', async () => {
		const f = await fixture({ blocks: [block], items: [repItem] });
		const buyerItem = {
			audience: 'buyer' as const,
			trigger: {
				id: 'buyer-trigger',
				target: {
					kind: 'text' as const,
					range: {
						start: { sourceKey: 'text-1', offset: 10 },
						end: { sourceKey: 'text-1', offset: 18 }
					}
				}
			},
			explanation: 'Plain-English buyer explanation preserved on frozen contract snapshots.'
		};
		const saved = await f.t.mutation(api.playbook.items.saveTemplateItem, {
			membershipId: f.owner.membershipId,
			item: buyerItem,
			expectedContentRevision: 0,
			operationId: fixtureOperationId('buyer-explanation-item')
		});
		expect(saved.status).toBe('saved');

		const created = await f.t.mutation(internal.hubspot.deals.commit, {
			...f.creation,
			operationId: fixtureOperationId('buyer-item-contract'),
			dealId: '202',
			name: 'Buyer Explanation Contract'
		});
		if (created.status !== 'created') throw new Error('Expected created contract');

		const routeContent = await f.t.query(api.platform.startup.savedContent, {
			contractId: created.id
		});
		const frozenContent = await f.t.query(api.templates.templates.frozenContent, {
			templateVersionId: created.contract.templateVersionId
		});
		const routeBuyerItems = routeContent?.content.metadata.items.filter(isBuyerItem) ?? [];
		const frozenBuyerItems = frozenContent?.metadata.items.filter(isBuyerItem) ?? [];
		expect(routeBuyerItems).toHaveLength(1);
		expect(routeBuyerItems[0].explanation).toBe(buyerItem.explanation);
		expect(frozenBuyerItems).toHaveLength(1);
		expect(frozenBuyerItems[0].explanation).toBe(buyerItem.explanation);
	});
});
