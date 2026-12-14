import { reserveOAuthState } from '../../../src/convex/hubspot/lib/oAuth';
import { insertTestConnection, readTestConnection } from '../../support/hubspot-credentials';
import { fixtureOperationId } from '../../support/operation';
// @vitest-environment edge-runtime
import { describe, expect, it, vi } from 'vitest';
import { sha256 } from '../../../src/convex/platform/operationReceipts';
import {
	api,
	internal,
	fixture,
	currentContract,
	identity,
	integrationClock,
	readyExport,
	NOW,
	HOUR,
	json,
	markUnavailable
} from '../../support/linked-contract';

integrationClock();
async function outsider(f: Awaited<ReturnType<typeof fixture>>) {
	const auth = {
		...identity,
		subject: 'outside',
		tokenIdentifier: 'outside',
		email: 'outside@example.com'
	};
	const membershipId = await f.t.run(async ({ db }) => {
		const profileId = await db.insert('profiles', {
			identity: auth.tokenIdentifier,
			issuer: auth.issuer,
			clerkId: auth.subject,
			email: auth.email,
			name: 'Outside'
		});
		const companyId = await db.insert('companies', {
			hasRepInstructions: false,
			name: 'Other company',
			ownerProfileId: profileId
		});
		return db.insert('memberships', {
			companyId,
			profileId,
			role: 'admin'
		});
	});
	return { client: f.root.withIdentity(auth), membershipId };
}
const tokens = {
	accessToken: 'replacement-synthetic',
	refreshToken: 'replacement-refresh',
	expiresAt: NOW + 48 * HOUR
};
async function reservedState(f: Awaited<ReturnType<typeof fixture>>, state = 'state-one') {
	const hash = await sha256(state);
	await f.t.run((ctx) => reserveOAuthState(ctx, hash));
	return { hash, id: await f.t.mutation(internal.hubspot.oAuth.claim, { hash }) };
}

describe('integration authorization', () => {
	it('refuses unauthenticated and forged-membership deal reads before any network call', async () => {
		const f = await fixture(),
			other = await outsider(f);
		const fetcher = vi.fn();
		vi.stubGlobal('fetch', fetcher);
		const args = {
			membershipId: f.owner.membershipId,
			expectedConnectionId: f.connectionId,
			search: ''
		};
		await expect(f.root.action(api.hubspot.deals.list, args)).rejects.toThrow('Log in');
		await expect(other.client.action(api.hubspot.deals.list, args)).rejects.toThrow('access');
		await expect(
			f.t.action(api.hubspot.deals.list, { ...args, membershipId: other.membershipId })
		).rejects.toThrow('access');
		expect(fetcher).not.toHaveBeenCalled();
	});
	it('refuses another company’s relink and word export preparation without modifying its records', async () => {
		const f = await fixture(),
			other = await outsider(f);
		await readyExport(f);
		await markUnavailable(f);
		const before = await currentContract(f);
		await expect(
			other.client.mutation(internal.hubspot.deals.commit, {
				...f.creation,
				membershipId: other.membershipId,
				contractId: f.id,
				expectedGeneration: 1,
				dealId: '202',
				operationId: fixtureOperationId('foreign')
			})
		).rejects.toThrow('changed');
		// Even valid credentials for the caller's own company cannot authorize a foreign contract.
		const otherConnection = await other.client.run(async ({ db }) => {
			const membership = (await db.get('memberships', other.membershipId))!;
			return insertTestConnection(db, {
				companyId: membership.companyId,
				accountId: '999',
				generation: 1,
				accessToken: 'outside-synthetic',
				refreshToken: 'outside-synthetic',
				expiresAt: NOW + HOUR,
				scopes: [],
				installerId: membership.profileId,
				installedAt: NOW,
				status: 'connected'
			});
		});
		await expect(
			other.client.mutation(internal.hubspot.deals.commit, {
				...f.creation,
				membershipId: other.membershipId,
				connectionId: otherConnection,
				expectedConnectionId: otherConnection,
				contractId: f.id,
				expectedGeneration: 1,
				dealId: '202',
				operationId: fixtureOperationId('foreign-own-credentials')
			})
		).rejects.toThrow('deleted');
		await expect(
			other.client.query(internal.exports.contracts.prepare, {
				membershipId: other.membershipId,
				contractId: f.id,
				operationId: fixtureOperationId('download'),
				expectedStateRevision: 0
			})
		).rejects.toThrow('unavailable');
		expect(await currentContract(f)).toEqual(before);
	});
	it('allows another member of the same company to repair the link without accessing another member’s export key', async () => {
		const f = await fixture();
		await readyExport(f);
		await markUnavailable(f);
		await f.repClient.mutation(internal.hubspot.deals.commit, {
			...f.creation,
			membershipId: f.rep.membershipId,
			contractId: f.id,
			expectedGeneration: 1,
			dealId: '202',
			operationId: fixtureOperationId('rep-repair')
		});
		expect(await currentContract(f)).toMatchObject({
			hubspot: { dealId: '202', availability: 'available' }
		});
		const prepared = await f.repClient.query(internal.exports.contracts.prepare, {
			membershipId: f.rep.membershipId,
			contractId: f.id,
			operationId: fixtureOperationId('download'),
			expectedStateRevision: (await currentContract(f)).root.stateRevision
		});
		expect(prepared.kind).toBe('generate');
	});
	it('returns installation status without exposing credentials', async () => {
		const f = await fixture();
		expect(await f.t.query(api.hubspot.connections.status, {})).toEqual({
			quotes: {
				epoch: 0,
				installed: false,
				connected: false
			},
			configured: true,
			status: 'connected',
			connectionId: f.connectionId,
			accountId: '12345',
			installedAt: NOW,
			companyReadGranted: false,
			shared: false,
			removal: null
		});
	});
});

describe('OAuth installation authority', () => {
	it('allows only admins to start installation and binds expiring, single-use state to its initiator', async () => {
		const f = await fixture();
		await expect(
			f.repClient.mutation(api.hubspot.oAuth.start, { membershipId: f.rep.membershipId })
		).rejects.toThrow('You do not have permission to perform this action.');
		expect(await f.t.run(({ db }) => db.query('hubspotOAuthStates').collect())).toEqual([]);
		const start = await f.t.mutation(api.hubspot.oAuth.start, {
				membershipId: f.owner.membershipId
			}),
			url = new URL(start.url);
		expect(url.searchParams.get('state')).toBe(start.state);
		expect(url.searchParams.get('redirect_uri')).toBe('https://dinu.example/api/hubspot/callback');
		const stored = await f.t.run(({ db }) => db.query('hubspotOAuthStates').unique());
		expect(stored?.hash).toBe(await sha256(start.state));
		expect(stored?.hash).not.toBe(start.state);
		const hash = await sha256(start.state);
		await f.t.run(({ db }) => db.patch('memberships', f.rep.membershipId, { role: 'admin' }));
		await expect(f.repClient.mutation(internal.hubspot.oAuth.claim, { hash })).rejects.toThrow(
			'expired'
		);
		await f.t.mutation(internal.hubspot.oAuth.claim, { hash });
		await expect(f.t.mutation(internal.hubspot.oAuth.claim, { hash })).rejects.toThrow('expired');
		await f.t.run((ctx) => reserveOAuthState(ctx, 'expiring'));
		vi.setSystemTime(NOW + 10 * 60_000 + 1);
		await expect(f.t.mutation(internal.hubspot.oAuth.claim, { hash: 'expiring' })).rejects.toThrow(
			'expired'
		);
	});
	it('commits a reconnect once, rejects competing installs, and preserves the original account', async () => {
		const f = await fixture(),
			first = await reservedState(f),
			competing = await reservedState(f, 'competing');
		await expect(
			f.t.mutation(internal.hubspot.oAuth.commit, {
				stateId: first.id,
				accountId: 'other-account',
				scopes: [],
				tokens
			})
		).rejects.toThrow('original HubSpot account');
		await f.t.mutation(internal.hubspot.oAuth.commit, {
			stateId: first.id,
			accountId: '12345',
			scopes: ['oauth'],
			tokens
		});
		await expect(
			f.t.mutation(internal.hubspot.oAuth.commit, {
				stateId: first.id,
				accountId: '12345',
				scopes: ['oauth'],
				tokens
			})
		).rejects.toThrow('expired');
		await expect(
			f.t.mutation(internal.hubspot.oAuth.commit, {
				stateId: competing.id,
				accountId: '12345',
				scopes: ['oauth'],
				tokens
			})
		).rejects.toThrow('finished first');
		expect(await f.t.run(({ db }) => readTestConnection(db, f.connectionId))).toMatchObject({
			accountId: '12345',
			generation: 2,
			accessToken: tokens.accessToken
		});
	});
	it('rejects an installation missing scopes and prevents reuse of its authorization code', async () => {
		const f = await fixture(),
			state = 'missing-scopes';
		await f.t.run(async (ctx) => reserveOAuthState(ctx, await sha256(state)));
		const fetcher = vi.fn(async (input: string) =>
			input.endsWith('/token')
				? json({ access_token: 'synthetic', refresh_token: 'synthetic', expires_in: 3600 })
				: json({ hub_id: '12345', scopes: ['oauth'] })
		);
		vi.stubGlobal('fetch', fetcher);
		await expect(
			f.t.action(api.hubspot.oAuth.finish, { state, code: 'synthetic-code' })
		).rejects.toThrow('missing required permissions');
		expect(fetcher).toHaveBeenCalledTimes(2);
		await expect(
			f.t.action(api.hubspot.oAuth.finish, { state, code: 'synthetic-code' })
		).rejects.toThrow('expired');
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect((await f.t.run(({ db }) => readTestConnection(db, f.connectionId)))?.generation).toBe(1);
	});
});

describe('deal picker', () => {
	it('requests twelve recent browse candidates and three search matches, including named closed deals and excluding archived records', async () => {
		const f = await fixture();
		const fetcher = vi.fn<typeof fetch>(async () =>
			json({
				results: [
					{ id: '1', properties: { dealname: 'Closed won', dealstage: 'closedwon' } },
					{ id: '2', archived: true, properties: { dealname: 'Archived' } },
					{ id: '3', properties: {} }
				],
				paging: { next: { after: '100' } }
			})
		);
		vi.stubGlobal('fetch', fetcher);
		for (const search of ['', 'Closed']) {
			const result = await f.t.action(api.hubspot.deals.list, {
				membershipId: f.owner.membershipId,
				expectedConnectionId: f.connectionId,
				search
			});
			expect(result.deals).toEqual([{ id: '1', name: 'Closed won' }]);
			expect(result.hasMore).toBe(true);
			expect(fetcher).toHaveBeenLastCalledWith(
				'https://api.hubapi.com/crm/v3/objects/deals/search',
				expect.objectContaining({ method: 'POST' })
			);
			const request = fetcher.mock.lastCall![1]!;
			expect(JSON.parse(request.body as string)).toEqual({
				...(search ? { query: search } : {}),
				properties: ['dealname'],
				sorts: [{ propertyName: 'createdate', direction: 'DESCENDING' }],
				limit: search ? 3 : 12
			});
		}
		expect(fetcher).toHaveBeenCalledTimes(2);
	});
});
