// @vitest-environment edge-runtime
import { describe, expect, it } from 'vitest';
import type { GenericDatabaseReader } from 'convex/server';
import type { QueryCtx } from '../../../src/convex/_generated/server';
import type { DataModel } from '../../../src/convex/_generated/dataModel';
import { pageContext } from '../../../src/convex/buyer/links';
import {
	currentContract,
	fixture,
	integrationClock,
	internal
} from '../../support/linked-contract';
import { fixtureOperationId } from '../../support/operation';

integrationClock();

function observeReads(db: GenericDatabaseReader<DataModel>) {
	const reads: Record<string, number> = {};
	const proxied = new Proxy(db, {
		get(target, prop, receiver) {
			const value = Reflect.get(target, prop, receiver);
			if (typeof value !== 'function') return value;
			return (...args: unknown[]) => {
				if (prop === 'get' || prop === 'query') {
					const table = String(args[0]);
					reads[table] = (reads[table] ?? 0) + 1;
				}
				return value.apply(target, args);
			};
		}
	});
	return { db: proxied, reads };
}

type PageContextHandler = {
	_handler: (
		ctx: QueryCtx,
		args: { token: string }
	) => Promise<
		| { status: 'unavailable' }
		| { status: 'account-error' }
		| { status: 'current'; audience: 'buyer' | 'seller'; title: string }
	>;
};

const BUYER_CODE = 'Ab3Cd4Ef5Gh6I';

async function publishedLink() {
	const f = await fixture();
	const contract = await currentContract(f);
	const link = await f.t.mutation(internal.buyer.links.capture, {
		membershipId: f.owner.membershipId,
		contractId: f.id,
		token: BUYER_CODE,
		operationId: fixtureOperationId('buyer-page-context-link'),
		expectedStateRevision: contract.root.stateRevision
	});
	return { f, token: link.token };
}

describe('buyer pageContext TTFB DB-read ceiling', () => {
	it('reads 0 templateVersions, templateSources, and playbookItemRevisions for anonymous buyers', async () => {
		const { f, token } = await publishedLink();
		const { result, reads } = await f.root.run(async (ctx) => {
			const { db, reads } = observeReads(ctx.db);
			const result = await (pageContext as unknown as PageContextHandler)._handler(
				{ ...ctx, db },
				{ token }
			);
			return { result, reads };
		});
		expect(result).toMatchObject({ status: 'current', audience: 'buyer' });
		expect(reads.templateVersions ?? 0).toBe(0);
		expect(reads.templateSources ?? 0).toBe(0);
		expect(reads.templateSourceChunks ?? 0).toBe(0);
		expect(reads.playbookItemRevisions ?? 0).toBe(0);
		expect(reads.playbookItems ?? 0).toBe(0);
	});

	it('reads 0 templateVersions, templateSources, and playbookItemRevisions for signed-in seller preview', async () => {
		const { f, token } = await publishedLink();
		const { result, reads } = await f.t.run(async (ctx) => {
			const { db, reads } = observeReads(ctx.db);
			const result = await (pageContext as unknown as PageContextHandler)._handler(
				{ ...ctx, db },
				{ token }
			);
			return { result, reads };
		});
		expect(result).toMatchObject({ status: 'current', audience: 'seller' });
		expect(reads.templateVersions ?? 0).toBe(0);
		expect(reads.templateSources ?? 0).toBe(0);
		expect(reads.templateSourceChunks ?? 0).toBe(0);
		expect(reads.playbookItemRevisions ?? 0).toBe(0);
		expect(reads.playbookItems ?? 0).toBe(0);
	});
});
