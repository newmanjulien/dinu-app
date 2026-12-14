import { apiError } from '../../platform/lib/apiErrors';
import { RateLimiter } from '@convex-dev/rate-limiter';
import { components, internal } from '../../_generated/api';
import { env, type ActionCtx } from '../../_generated/server';
import type { CredentialConnection } from './credentials';

type RequestOptions = { authorize?: () => Promise<void> };
const REFRESH_DELAYS = [300, 600, 1000];

const limiter = new RateLimiter(components.rateLimiter, {
	hubspot: { kind: 'token bucket', rate: 80, period: 10_000, capacity: 80 },
	search: { kind: 'token bucket', rate: 4, period: 1000, capacity: 4 }
});
export const hubspotErrorIdentifier = (value: unknown) =>
	typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/u.test(value) ? value : undefined;

export class HubSpotError extends Error {
	constructor(
		public status: number,
		public retryAfter = 60_000,
		public stage: 'not-attempted' | 'attempted' = 'attempted',
		public purpose: 'read' | 'create' = 'read',
		public detail?: { category?: string; code?: string; correlationId?: string }
	) {
		super(`HubSpot request failed (${status}).`);
	}
}
export async function tokenExchange(parameters: Record<string, string>, signal?: AbortSignal) {
	if (!env.HUBSPOT_CLIENT_ID || !env.HUBSPOT_CLIENT_SECRET)
		throw apiError('UNAVAILABLE', 'HubSpot installation is not configured.');
	const response = await fetch('https://api.hubapi.com/oauth/v1/token', {
		method: 'POST',
		body: new URLSearchParams({
			...parameters,
			client_id: env.HUBSPOT_CLIENT_ID,
			client_secret: env.HUBSPOT_CLIENT_SECRET
		}),
		signal: signal
			? AbortSignal.any([signal, AbortSignal.timeout(20_000)])
			: AbortSignal.timeout(20_000)
	});
	if (!response.ok) throw new HubSpotError(response.status);
	const data: unknown = await response.json();
	if (
		!data ||
		typeof data !== 'object' ||
		Array.isArray(data) ||
		!('access_token' in data) ||
		!('refresh_token' in data) ||
		!('expires_in' in data) ||
		typeof data.access_token !== 'string' ||
		!data.access_token.trim() ||
		typeof data.refresh_token !== 'string' ||
		!data.refresh_token.trim() ||
		typeof data.expires_in !== 'number' ||
		!Number.isFinite(data.expires_in) ||
		data.expires_in <= 0 ||
		!Number.isFinite(Date.now() + data.expires_in * 1000)
	)
		throw new HubSpotError(502);
	return {
		accessToken: data.access_token,
		refreshToken: data.refresh_token,
		expiresAt: Date.now() + data.expires_in * 1000
	};
}
export async function connectionToken(
	ctx: ActionCtx,
	connection: CredentialConnection,
	signal?: AbortSignal
): Promise<CredentialConnection> {
	signal?.throwIfAborted();
	if (connection.status !== 'connected') throw new HubSpotError(401);
	if (connection.expiresAt > Date.now() + 60_000) return connection;
	const claim = crypto.randomUUID();
	const original = connection;
	// INVARIANT: Contenders wait at most 1.9s, reuse rotated tokens, and never steal a live lease.
	for (let poll = 0; ; poll++) {
		signal?.throwIfAborted();
		if (
			(connection.refreshUntil ?? 0) <= Date.now() &&
			(await ctx.runMutation(internal.hubspot.connections.claimRefresh, {
				id: connection._id,
				generation: connection.generation,
				claim
			}))
		)
			break;
		const live: CredentialConnection | null = await ctx.runQuery(
			internal.hubspot.connections.read,
			{ id: original._id }
		);
		if (!live || live.companyId !== original.companyId || live.accountId !== original.accountId)
			throw new HubSpotError(409, 2000);
		connection = live;
		if (connection.status !== 'connected') throw new HubSpotError(401);
		if (connection.expiresAt > Date.now() + 60_000) return connection;
		if (poll === REFRESH_DELAYS.length) throw new HubSpotError(429, 2000);
		await refreshWait(REFRESH_DELAYS[poll], signal);
	}
	try {
		const tokens = await tokenExchange(
			{
				grant_type: 'refresh_token',
				refresh_token: connection.refreshToken
			},
			signal
		);
		if (
			!(await ctx.runMutation(internal.hubspot.connections.refreshed, {
				id: connection._id,
				generation: connection.generation,
				claim,
				tokens
			}))
		)
			throw new HubSpotError(409, 2000);
		return {
			...connection,
			...tokens,
			generation: connection.generation + 1,
			refreshClaim: undefined,
			refreshUntil: undefined
		};
	} catch (error) {
		if (error instanceof HubSpotError && [400, 401].includes(error.status))
			await ctx.runMutation(internal.hubspot.connections.refreshed, {
				id: connection._id,
				generation: connection.generation,
				claim,
				tokens: null
			});
		throw error;
	}
}

async function refreshWait(ms: number, signal?: AbortSignal) {
	signal?.throwIfAborted();
	await new Promise<void>((resolve, reject) => {
		const abort = () => {
			clearTimeout(timer);
			signal?.removeEventListener('abort', abort);
			reject(signal?.reason);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', abort);
			resolve();
		}, ms);
		signal?.addEventListener('abort', abort, { once: true });
	});
}
export async function hubspot(
	ctx: ActionCtx,
	connection: CredentialConnection,
	path: string,
	init: RequestInit = {},
	search = false,
	purpose: 'read' | 'create' = 'read',
	options: RequestOptions = {}
): Promise<unknown> {
	const quota = await limiter.limit(ctx, search ? 'search' : 'hubspot', {
		key: connection.accountId
	});
	if (!quota.ok) throw new HubSpotError(429, quota.retryAfter, 'not-attempted', purpose);
	if (options.authorize) await options.authorize();
	else {
		const live = await ctx.runQuery(internal.hubspot.connections.read, { id: connection._id });
		if (!live || live.generation !== connection.generation || live.status !== 'connected')
			throw new HubSpotError(409, 2000, 'not-attempted', purpose);
	}
	let response: Response;
	try {
		response = await fetch(`https://api.hubapi.com${path}`, {
			...init,
			headers: { ...init.headers, Authorization: `Bearer ${connection.accessToken}` },
			signal: init.signal
				? AbortSignal.any([init.signal, AbortSignal.timeout(25_000)])
				: AbortSignal.timeout(25_000)
		});
	} catch {
		throw new HubSpotError(0, 60_000, 'attempted', purpose);
	}
	if (response.status === 401)
		await ctx.runMutation(internal.hubspot.connections.reconnect, {
			id: connection._id,
			companyId: connection.companyId,
			accountId: connection.accountId,
			generation: connection.generation
		});
	if (!response.ok) {
		// Retain only bounded identifiers, never provider messages, context or request content.
		let detail: HubSpotError['detail'];
		try {
			const raw: unknown = await response.json();
			if (raw && typeof raw === 'object') {
				const data = raw as Record<string, unknown>;
				detail = {
					category: hubspotErrorIdentifier(data.category),
					code: hubspotErrorIdentifier(data.code),
					correlationId: hubspotErrorIdentifier(data.correlationId)
				};
			}
		} catch {
			/* Error payloads are optional. */
		}
		throw new HubSpotError(
			response.status,
			Math.min(
				300_000,
				Math.max(1000, Number(response.headers.get('retry-after') ?? 60) * 1000 || 60_000)
			),
			'attempted',
			purpose,
			detail
		);
	}
	try {
		const data: unknown = await response.json();
		return data;
	} catch {
		throw new HubSpotError(502, 60_000, 'attempted', purpose);
	}
}
/** Availability is object evidence, independent of a title's suitability for creation. */
export async function readDeal(
	ctx: ActionCtx,
	connection: CredentialConnection,
	id: string,
	options: RequestOptions = {}
) {
	if (!/^\d+$/.test(id)) throw new HubSpotError(502);
	let data;
	try {
		data = await hubspot(
			ctx,
			connection,
			`/crm/v3/objects/deals/${id}?properties=dealname&archived=false`,
			{},
			false,
			'read',
			options
		);
	} catch (error) {
		if (error instanceof HubSpotError && error.status === 404 && error.stage === 'attempted')
			return null;
		throw error;
	}
	const deal = record(data);
	if (
		objectId(deal.id) !== id ||
		(deal.archived !== undefined && typeof deal.archived !== 'boolean')
	)
		throw new HubSpotError(502);
	return deal.archived === true ? null : { id, properties: record(deal.properties) };
}
export async function resolveDeal(
	ctx: ActionCtx,
	connection: CredentialConnection,
	id: string
): Promise<{ id: string; name: string }> {
	if (!/^\d+$/.test(id)) throw apiError('VALIDATION', 'Choose a valid HubSpot deal.');
	const data = await readDeal(ctx, connection, id);
	if (!data || typeof data.properties?.dealname !== 'string' || !data.properties.dealname.length)
		throw apiError('UNAVAILABLE', 'This deal is unavailable. Choose another deal.');
	// Preserve the exact provider title without accepting unbounded property data.
	if (new TextEncoder().encode(data.properties.dealname).length > 256 * 1024)
		throw apiError('PAYLOAD_TOO_LARGE', 'This HubSpot deal name exceeds the supported size.');
	return { id: data.id, name: data.properties.dealname };
}

export function record(
	value: unknown,
	purpose: 'read' | 'create' = 'read'
): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new HubSpotError(502, 60_000, 'attempted', purpose);
	return value as Record<string, unknown>;
}

export function objectId(value: unknown, purpose: 'read' | 'create' = 'read'): string {
	const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
	if (typeof id !== 'string' || !/^\d{1,100}$/u.test(id))
		throw new HubSpotError(502, 60_000, 'attempted', purpose);
	return id;
}

/** Optional display metadata; failures never establish that the linked deal is unavailable. */
export async function resolveRecipient(
	ctx: ActionCtx,
	connection: CredentialConnection,
	dealId: string,
	signal?: AbortSignal
): Promise<{ id: string; name: string } | null> {
	objectId(dealId);
	const companies = new Set<string>();
	const primary = new Set<string>();
	const cursors = new Set<string>();
	let after: string | undefined;
	for (let page = 0; page < 5; page++) {
		const data = record(
			await hubspot(
				ctx,
				connection,
				`/crm/objects/2026-09/deals/${dealId}/associations/companies?limit=100${after ? `&after=${encodeURIComponent(after)}` : ''}`,
				{ signal }
			)
		);
		if (!Array.isArray(data.results) || data.results.length > 100) throw new HubSpotError(502);
		for (const value of data.results) {
			const association = record(value);
			const id = objectId(association.toObjectId);
			if (!Array.isArray(association.associationTypes)) throw new HubSpotError(502);
			companies.add(id);
			for (const value of association.associationTypes) {
				const type = record(value);
				if (
					typeof type.category !== 'string' ||
					!['HUBSPOT_DEFINED', 'INTEGRATOR_DEFINED', 'USER_DEFINED', 'WORK'].includes(
						type.category
					) ||
					typeof type.typeId !== 'number' ||
					!Number.isSafeInteger(type.typeId)
				)
					throw new HubSpotError(502);
				if (type.category === 'HUBSPOT_DEFINED' && type.typeId === 5) primary.add(id);
			}
		}
		const paging = data.paging === undefined ? undefined : record(data.paging);
		if (paging?.next === undefined) break;
		const next = record(paging.next).after;
		const cursor = typeof next === 'number' && Number.isSafeInteger(next) ? String(next) : next;
		if (
			typeof cursor !== 'string' ||
			!cursor.length ||
			cursor.length > 2048 ||
			cursors.has(cursor) ||
			page === 4
		)
			throw new HubSpotError(502);
		cursors.add(cursor);
		after = cursor;
	}
	const companyId =
		primary.size === 1
			? primary.values().next().value
			: primary.size === 0 && companies.size === 1
				? companies.values().next().value
				: undefined;
	if (!companyId) return null;
	let company: Record<string, unknown>;
	try {
		company = record(
			await hubspot(
				ctx,
				connection,
				`/crm/objects/2026-09/companies/${companyId}?properties=name&archived=false`,
				{ signal }
			)
		);
	} catch (error) {
		// Only a selected company 404 is definitive empty evidence. Association/deal 404s propagate.
		if (error instanceof HubSpotError && error.status === 404 && error.stage === 'attempted')
			return null;
		throw error;
	}
	if (objectId(company.id) !== companyId || typeof company.archived !== 'boolean')
		throw new HubSpotError(502);
	if (company.archived) return null;
	const name = record(company.properties).name;
	if (name === undefined || name === null || name === '') return null;
	if (typeof name !== 'string' || new TextEncoder().encode(name).length > 4096)
		throw new HubSpotError(502);
	return name.trim() ? { id: companyId, name: name.trim() } : null;
}

export function nextCursor(data: Record<string, unknown>): string | null {
	const paging = data.paging == null ? undefined : record(data.paging);
	const next = paging?.next == null ? undefined : record(paging.next);
	const after = next?.after;
	if (after == null) return null;
	const cursor = typeof after === 'number' && Number.isSafeInteger(after) ? String(after) : after;
	if (typeof cursor !== 'string' || !cursor.length || cursor.length > 2048)
		throw new HubSpotError(502);
	return cursor;
}
