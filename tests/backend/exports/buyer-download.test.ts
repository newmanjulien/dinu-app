import { fixtureOperationId } from '../../support/operation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	api,
	internal,
	fixture,
	integrationClock,
	currentContract,
	markUnavailable,
	relink,
	NOW
} from '../../support/linked-contract';
import { elements, readDocx, textContent } from './docx';

const boundary = vi.hoisted(() => ({
	afterSnapshot: undefined as (() => Promise<void>) | undefined
}));
vi.mock('../../../src/lib/server/docx/word', async (original) => {
	const actual = await original<typeof import('../../../src/lib/server/docx/word')>();
	return {
		generateWord: async (...args: Parameters<typeof actual.generateWord>) => {
			await boundary.afterSnapshot?.();
			return actual.generateWord(...args);
		}
	};
});

integrationClock();
const buyerCode = 'Ab3Cd4Ef5Gh6I';
beforeEach(() => {
	vi.useFakeTimers({
		toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
	});
	vi.setSystemTime(NOW);
	boundary.afterSnapshot = undefined;
});
async function buyer() {
	const f = await fixture();
	const contract = await currentContract(f);
	const link = await f.t.mutation(internal.buyer.links.capture, {
		membershipId: f.owner.membershipId,
		id: f.id,
		token: buyerCode,
		operationId: fixtureOperationId('first-link'),
		expectedStateRevision: contract.root.stateRevision
	});
	const snapshot = await f.root.query(api.buyer.links.currentState, { token: link.token });
	if (snapshot.kind !== 'current') throw new Error('Expected an available buyer snapshot.');
	return { ...f, link, snapshot };
}
const request = (f: Awaited<ReturnType<typeof buyer>>, token: string, displayIdentity: unknown) =>
	f.root.fetch('/buyer/download', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Origin: 'https://dinu.example'
		},
		body: JSON.stringify({ token, displayIdentity })
	});

describe('buyer Word acquisition and final authorization', () => {
	it('serves the displayed document with download headers and clears pending storage', async () => {
		const f = await buyer();
		const response = await request(f, f.link.token, f.snapshot.displayIdentity);
		expect(response.status).toBe(200);
		expect(response.headers.get('Cache-Control')).toBe('private, no-store');
		expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://dinu.example');
		expect(response.headers.get('Access-Control-Expose-Headers')).toBe('Content-Disposition');
		expect(response.headers.get('Content-Type')).toBe(
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
		);
		expect(response.headers.get('Content-Disposition')).toBe(
			"attachment; filename*=UTF-8''Original%20deal%20%26%20contract%20-%20Contract.docx"
		);
		const parts = await readDocx(await response.blob());
		expect(elements(parts['word/document.xml'], 'w:t').map(textContent)).toEqual([
			'Synthetic contract.'
		]);
		expect(await f.t.run(({ db }) => db.query('pendingUploads').collect())).toHaveLength(0);
	});

	it('refuses a stale displayed identity before generating or authorizing a download', async () => {
		const f = await buyer();
		const generating = vi.fn();
		boundary.afterSnapshot = generating;
		const response = await request(f, f.link.token, 'f'.repeat(64));
		expect(response.status).toBe(409);
		expect(generating).not.toHaveBeenCalled();
	});

	it.each(['changed', 'revoked', 'deleted'] as const)(
		'does not return Word bytes if the contract is %s after the snapshot is read',
		async (change) => {
			const f = await buyer();
			boundary.afterSnapshot = async () => {
				if (change === 'changed') {
					await markUnavailable(f);
					await relink(f);
				} else if (change === 'deleted')
					await f.t.mutation(api.contracts.contracts.remove, {
						membershipId: f.owner.membershipId,
						id: f.id
					});
				else await f.t.run(({ db }) => db.patch('buyerLinks', f.link.id, { currentView: null }));
			};
			const response = await request(f, f.link.token, f.snapshot.displayIdentity);
			expect(response.status).toBe(409);
			expect(response.headers.get('Cache-Control')).toBe('private, no-store');
			expect(response.headers.has('Content-Disposition')).toBe(false);
			expect(await response.text()).toContain('unavailable');
			expect(await f.t.run(({ db }) => db.query('pendingUploads').collect())).toHaveLength(0);
			await expect(
				f.root.query(internal.buyer.links.authorizeDownload, {
					token: f.link.token,
					displayIdentity: f.snapshot.displayIdentity
				})
			).rejects.toThrow('displayed contract changed');
		}
	);

	it.each([undefined, null, '', 'bad', 'F'.repeat(64), 123])(
		'rejects malformed display identity %s before acquiring content',
		async (identity) => {
			const f = await buyer();
			const generating = vi.fn();
			boundary.afterSnapshot = generating;
			const response = await request(f, buyerCode, identity);
			expect(response.status).toBe(400);
			expect(response.headers.get('Cache-Control')).toBe('private, no-store');
			expect(generating).not.toHaveBeenCalled();
		}
	);
});
