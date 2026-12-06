import type { WorkId } from '@convex-dev/workpool';
import { patchTestConnection } from '../../support/hubspot-credentials';
import { fixtureOperationId } from '../../support/operation';
import { vi } from 'vitest';
import {
	api,
	internal,
	currentContract,
	json,
	NOW,
	type Fixture
} from '../../support/linked-contract';

export async function installQuotes(f: Fixture) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string) => {
			if (new URL(input).pathname === '/crm/v3/objects/deals/101')
				return json({ id: '101', properties: { dealname: 'Original deal & contract' } });
			throw new Error('Unexpected network request');
		})
	);
	vi.stubEnv('HUBSPOT_QUOTES_ENABLED', 'true');
	vi.stubEnv('HUBSPOT_QUOTES_PUSH_ENABLED', 'true');
	await f.t.run(async ({ db }) => {
		await patchTestConnection(db, f.connectionId, {
			scopes: ['oauth', 'crm.objects.quotes.read', 'crm.objects.quotes.write']
		});
		await db.patch('hubspotConnections', f.connectionId, {
			quotes: {
				enabled: true,
				epoch: 1,
				installedAt: NOW,
				installerId: f.owner.profileId
			}
		});
	});
}
export async function quoteArgs(f: Fixture, operationId = 'quote') {
	const contract = await currentContract(f);
	const { availability, ...destination } = contract.hubspot!;
	return {
		membershipId: f.owner.membershipId,
		id: f.id,
		operationId: fixtureOperationId(operationId),
		expectedStateRevision: contract.root.stateRevision,
		destination
	};
}
export async function pushQuote(f: Fixture, operationId = 'quote') {
	return f.t.action(api.hubspot.quoteActions.push, await quoteArgs(f, operationId));
}
export async function sendQuote(
	f: Fixture,
	id: import('../../../src/convex/_generated/dataModel').Id<'hubspotQuotePushes'>
) {
	await f.t.mutation(internal.hubspot.quotes.pump, {});
	const row = await f.t.run(({ db }) => db.get('hubspotQuotePushes', id));
	if (!row?.claim || !row.workId) throw new Error('Quote was not queued');
	await f.t.action(internal.hubspot.quoteActions.send, { id, claim: row.claim });
	await f.t.mutation(internal.hubspot.quotes.completed, {
		workId: row.workId as WorkId,
		context: { id, claim: row.claim },
		result: { kind: 'success', returnValue: null }
	});
	return f.t.run(({ db }) => db.get('hubspotQuotePushes', id));
}
