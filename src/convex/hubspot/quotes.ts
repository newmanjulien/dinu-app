import { apiError } from '../platform/lib/apiErrors';
import { vOnCompleteArgs, type WorkId } from '@convex-dev/workpool';
import { paginationResultValidator, type PaginationResult } from 'convex/server';
import { v, type Infer } from 'convex/values';
import { approvedConcessionMap, contractReadiness } from '../../lib/contracts/changes';
import { sourceBlock } from '../../lib/document/source/source-validators';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import {
	internalMutation,
	internalQuery,
	mutation,
	query,
	type MutationCtx,
	type QueryCtx
} from '../_generated/server';
import {
	accessibleContract,
	availableCompany,
	liveCompanyMember,
	requireMembership
} from '../accounts/lib/auth';
import { appliedOverlay } from '../buyer/lib/validators';
import { requireContractWork } from '../contracts/lib/policy';
import { hubspotConfigured } from './lib/config';
import { installation } from './lib/installation';
import { accessibleContractState, contractFromRoot, type Contract } from '../contracts/lib/state';
import { hubspotErrorIdentifier } from './lib/api';
import { sameDestination } from './lib/destinations';
import { attachCredentials, connectionWithCredentials, credentialsFor } from './lib/credentials';
import { interactivePool } from './lib/pools';
import { conclusiveQuote, scheduleQuoteFailureExpiry } from './lib/quoteDiagnostics';
import {
	hasQuoteScopes,
	quoteProviderFailure,
	quoteRequest,
	quoteRunningUntil,
	quoteState,
	quoteSummary
} from './lib/quoteValidators';
import {
	actionKey,
	actorOf,
	receipt,
	remember,
	validateOperationId
} from '../platform/operationReceipts';
import schema from '../schema';
import { readAppliedOverlays, snapshotReader } from '../templates/lib/versionReads';
import { adoptPendingFile, discardPendingFile } from '../platform/lib/storage';

type Push = Doc<'hubspotQuotePushes'>;
type Request = Infer<typeof quoteRequest>;

const RETENTION_MS = 30 * 24 * 60 * 60_000;
const MAX_READ_ATTEMPTS = 8;

const summary = (row: Push) => ({
	id: row._id,
	state: row.state,
	canonicalKey: row.canonicalKey,
	url: row.url ?? null,
	message: row.message ?? null
});

const requestInputs = (args: Request) =>
	JSON.stringify([args.contractId, 'hubspot-quote', args.expectedStateRevision, args.destination]);

async function requireQuotes(ctx: QueryCtx, contract: Contract) {
	const connection = await requireContractWork(ctx, contract);
	const quotes = connection?.quotes;
	if (!connection || connection.status !== 'connected')
		throw apiError('PRECONDITION', 'Reconnect HubSpot before pushing this contract.');
	if (!quotes?.enabled) throw apiError('FORBIDDEN', 'Ask an admin to install HubSpot Quotes.');
	if (!hasQuoteScopes(connection.scopes))
		throw apiError('FORBIDDEN', 'Ask an admin to reconnect HubSpot Quotes.');
	if (!hubspotConfigured())
		throw apiError('UNAVAILABLE', 'Pushing to HubSpot Quotes is temporarily unavailable.');
	const { availability: _availability, ...destination } = contract.hubspot!;
	return { connection, quotes, destination };
}

/** Live gate checked at pump/start/dispatch so changed contracts or revoked access never dispatch. */
async function gated(ctx: QueryCtx, row: Push) {
	if (
		!(await availableCompany(ctx, row.companyId)) ||
		!(await liveCompanyMember(ctx, row.companyId, row.profileId))
	)
		return null;
	const [member, root, cleanup] = await Promise.all([
		ctx.db.get('memberships', row.membershipId),
		ctx.db.get('contracts', row.contractId),
		ctx.db
			.query('cleanupJobs')
			.withIndex('by_contractId', (q) => q.eq('contractId', row.contractId))
			.unique()
	]);
	if (
		!member ||
		member.profileId !== row.profileId ||
		member.companyId !== row.companyId ||
		!root ||
		root.companyId !== row.companyId ||
		root.templateVersionId !== row.templateVersionId ||
		root.stateRevision !== row.stateRevision ||
		root.title !== row.title ||
		!contractReadiness(root.concessions).ready ||
		cleanup
	)
		return null;
	try {
		const contract = contractFromRoot(root);
		const access = await requireQuotes(ctx, contract);
		if (
			access.quotes.epoch !== row.installationEpoch ||
			!sameDestination(access.destination, row.destination)
		)
			return null;
		return { ...access, contract };
	} catch {
		return null;
	}
}

async function resolveCommittedReceipt(
	ctx: QueryCtx,
	companyId: Id<'companies'>,
	contractId: Id<'contracts'>,
	result: string
) {
	const id = ctx.db.normalizeId('hubspotQuotePushes', result);
	const push = id ? await ctx.db.get('hubspotQuotePushes', id) : null;
	if (!push || push.companyId !== companyId || push.contractId !== contractId)
		throw apiError('UNAVAILABLE', 'This push result is unavailable.');
	return summary(push);
}

const prepareResult = v.union(
	v.object({ kind: v.literal('committed'), summary: quoteSummary }),
	v.object({
		kind: v.literal('generate'),
		companyId: v.id('companies'),
		contractId: v.id('contracts'),
		templateVersionId: v.id('templateVersions'),
		title: v.string(),
		stateRevision: v.number(),
		blocks: v.array(sourceBlock),
		appliedOverlays: v.array(appliedOverlay),
		concessions: v.record(v.id('playbookItems'), v.string()),
		destination: quoteRequest.fields.destination
	})
);

export const prepare = internalQuery({
	args: quoteRequest.fields,
	returns: prepareResult,
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx, args.membershipId);
		validateOperationId(args.operationId);
		const key = actionKey(access, 'quote', args.operationId);
		const inputs = requestInputs(args);
		const prior = await receipt(ctx, key, inputs);
		if (prior) {
			if (prior.companyId !== access.companyId || prior.contractId !== args.contractId)
				throw apiError('OPERATION_INVALID', 'This push operation was already used.');
			return {
				kind: 'committed' as const,
				summary: await resolveCommittedReceipt(ctx, access.companyId, args.contractId, prior.result)
			};
		}

		const contract = await accessibleContractState(ctx, args.contractId, access);
		if (!contract) throw apiError('UNAVAILABLE', 'This contract is unavailable.');
		if (contract.root.stateRevision !== args.expectedStateRevision)
			throw apiError(
				'CONFLICT',
				'The saved contract changed. Review the current contract and try again.'
			);
		if (!contractReadiness(contract.root.concessions).ready)
			throw apiError(
				'PRECONDITION',
				'Approve or remove pending concessions before pushing a quote.'
			);
		const { destination } = await requireQuotes(ctx, contract);
		if (!sameDestination(args.destination, destination))
			throw apiError('CONFLICT', 'The linked HubSpot deal changed. Prepare a new push.');

		const concessions = approvedConcessionMap(contract.root.concessions);
		const reader = await snapshotReader(ctx, contract.root);
		const [blocks, appliedOverlays] = await Promise.all([
			reader.blocks(),
			readAppliedOverlays(reader, concessions)
		]);
		return {
			kind: 'generate' as const,
			companyId: access.companyId,
			contractId: contract.root._id,
			templateVersionId: contract.root.templateVersionId,
			title: contract.root.title,
			stateRevision: contract.root.stateRevision,
			blocks,
			appliedOverlays,
			concessions,
			destination
		};
	}
});

/** Commit immutable bytes and provider identity; deduplicated pushes reuse their existing row. */
export const commit = internalMutation({
	args: {
		...quoteRequest.fields,
		fileId: v.optional(v.id('_storage')),
		fingerprint: v.string(),
		payloadHash: v.string(),
		canonicalKey: v.string(),
		preparedTemplateVersionId: v.id('templateVersions'),
		expectedTitle: v.string()
	},
	returns: v.union(
		v.object({ kind: v.literal('reused'), summary: quoteSummary }),
		v.object({ kind: v.literal('payload-required') })
	),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx, args.membershipId);
		validateOperationId(args.operationId);
		if (
			![args.fingerprint, args.payloadHash, args.canonicalKey].every((value) =>
				/^[a-f0-9]{64}$/u.test(value)
			)
		)
			throw apiError('VALIDATION', 'Invalid immutable push payload.');

		const key = actionKey(access, 'quote', args.operationId);
		const inputs = requestInputs(args);
		const priorReceipt = await receipt(ctx, key, inputs);
		if (priorReceipt) {
			if (
				priorReceipt.companyId !== access.companyId ||
				priorReceipt.contractId !== args.contractId
			)
				throw apiError('OPERATION_INVALID', 'This push operation was already used.');
			if (args.fileId)
				await discardPendingFile(ctx, args.fileId, {
					kind: 'company',
					companyId: access.companyId
				});
			return {
				kind: 'reused' as const,
				summary: await resolveCommittedReceipt(
					ctx,
					access.companyId,
					args.contractId,
					priorReceipt.result
				)
			};
		}

		const contract = await accessibleContractState(ctx, args.contractId, access);
		if (!contract) throw apiError('UNAVAILABLE', 'This contract is unavailable.');
		if (
			contract.root.templateVersionId !== args.preparedTemplateVersionId ||
			contract.root.stateRevision !== args.expectedStateRevision ||
			contract.root.title !== args.expectedTitle
		)
			throw apiError(
				'CONFLICT',
				'The saved contract changed. Review the current contract and try again.'
			);
		if (!contractReadiness(contract.root.concessions).ready)
			throw apiError(
				'PRECONDITION',
				'Approve or remove pending concessions before pushing a quote.'
			);
		const { quotes, destination } = await requireQuotes(ctx, contract);
		if (!sameDestination(args.destination, destination))
			throw apiError('CONFLICT', 'The linked HubSpot deal changed. Prepare a new push.');

		let prior: Push | null = null;
		for (const state of [
			'unknown',
			'dispatched',
			'verifying',
			'verified',
			'attention',
			'queued'
		] as const) {
			const candidate = await ctx.db
				.query('hubspotQuotePushes')
				.withIndex('by_canonicalKey_and_state', (q) =>
					q.eq('canonicalKey', args.canonicalKey).eq('state', state)
				)
				.order('desc')
				.first();
			if (!candidate) continue;
			if (
				candidate.companyId !== access.companyId ||
				candidate.contractId !== args.contractId ||
				candidate.fingerprint !== args.fingerprint ||
				candidate.destination.accountId !== destination.accountId ||
				candidate.destination.dealId !== destination.dealId
			)
				throw new Error('Invalid quote deduplication identity.');
			if (candidate.state !== 'queued') {
				prior = candidate;
				break;
			}
			if (await gated(ctx, candidate)) {
				prior = candidate;
				break;
			}
			if (quoteRunningUntil(candidate) > Date.now())
				throw apiError(
					'RATE_LIMITED',
					'This push is still stopping. Wait a moment, then push again.'
				);
			await stop(
				ctx,
				candidate,
				'The reserved authorization changed before sending. Prepare a new push.'
			);
		}

		if (!prior && !args.fileId) return { kind: 'payload-required' as const };

		if (prior) {
			if (args.fileId)
				await discardPendingFile(ctx, args.fileId, {
					kind: 'company',
					companyId: access.companyId
				});
		} else {
			await adoptPendingFile(ctx, args.fileId!, { kind: 'company', companyId: access.companyId });
		}
		const now = Date.now();
		const id =
			prior?._id ??
			(await ctx.db.insert('hubspotQuotePushes', {
				companyId: access.companyId,
				contractId: contract.root._id,
				templateVersionId: contract.root.templateVersionId,
				stateRevision: contract.root.stateRevision,
				title: contract.root.title,
				membershipId: access.membershipId,
				profileId: access.profile._id,
				actor: actorOf(access.profile),
				installationEpoch: quotes.epoch,
				destination,
				canonicalKey: args.canonicalKey,
				fingerprint: args.fingerprint,
				payloadHash: args.payloadHash,
				state: 'queued',
				updatedAt: now,
				fileId: args.fileId!,
				payloadExpiresAt: now + RETENTION_MS,
				readAttempts: 0,
				dueAt: now
			}));

		await remember(ctx, access.companyId, key, inputs, id, args.contractId);
		const requestedAt = Math.max(now, (contract.root.quoteRequests?.watermark ?? 0) + 1);
		await ctx.db.patch('contracts', contract.root._id, {
			quoteRequests: {
				watermark: requestedAt,
				latest: { requestedAt, pushId: id }
			}
		});
		if (prior && args.fileId)
			await discardPendingFile(ctx, args.fileId, { kind: 'company', companyId: access.companyId });
		if (!prior) await enqueueQuote(ctx, (await ctx.db.get('hubspotQuotePushes', id))!);
		return {
			kind: 'reused' as const,
			summary: summary((await ctx.db.get('hubspotQuotePushes', id))!)
		};
	}
});

export const latest = query({
	args: {
		contractId: v.id('contracts'),
		pushId: v.optional(v.id('hubspotQuotePushes'))
	},
	returns: v.union(quoteSummary, v.null()),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx);
		const root = await ctx.db.get('contracts', args.contractId);
		if (!root || !accessibleContract(root, access)) return null;
		const pushId = args.pushId ?? root.quoteRequests?.latest?.pushId;
		const row = pushId ? await ctx.db.get('hubspotQuotePushes', pushId) : null;
		return row?.companyId === access.companyId && row.contractId === args.contractId
			? summary(row)
			: null;
	}
});

async function stop(ctx: MutationCtx, row: Push, message: string) {
	if (row.workId) await interactivePool.cancel(ctx, row.workId as WorkId);
	const now = Date.now();
	const state = row.quoteId ? ('attention' as const) : ('retired' as const);
	const changes = {
		state,
		message,
		claim: undefined,
		workId: undefined,
		leaseUntil: undefined,
		dueAt: undefined,
		updatedAt: now,
		...(state === 'retired' ? { settledAt: now } : {})
	};
	await ctx.db.patch('hubspotQuotePushes', row._id, changes);
	await scheduleQuoteFailureExpiry(ctx, { ...row, ...changes });
}

const pumpStates = ['queued', 'dispatched', 'verifying'] as const;
/** INVARIANT: Waiting work retains ownership; only start acquires a running lease. */
async function enqueueQuote(ctx: MutationCtx, row: Push) {
	if (row.workId || !['queued', 'verifying'].includes(row.state)) return;
	if (
		!row.fileId ||
		(row.payloadExpiresAt ?? 0) <= Date.now() ||
		(row.state === 'queued' && !(await gated(ctx, row)))
	) {
		await stop(
			ctx,
			row,
			'This push stopped before sending. Check the saved contract and integration, then push again.'
		);
		return;
	}
	const claim = crypto.randomUUID();
	const runAt = Math.max(Date.now(), row.dueAt ?? Date.now());
	const workId = await interactivePool.enqueueAction(
		ctx,
		internal.hubspot.quoteActions.send,
		{ id: row._id, claim },
		{
			runAt,
			retry: false,
			onComplete: internal.hubspot.quotes.completed,
			context: { id: row._id, claim }
		}
	);
	await ctx.db.patch('hubspotQuotePushes', row._id, {
		claim,
		workId,
		readAttempts: row.readAttempts,
		leaseUntil: undefined,
		dueAt: runAt
	});
}

export const duePage = internalQuery({
	args: {
		state: v.union(...pumpStates.map((state) => v.literal(state))),
		cutoff: v.number(),
		cursor: v.union(v.string(), v.null()),
		limit: v.number()
	},
	returns: paginationResultValidator(schema.doc('hubspotQuotePushes')),
	handler: (ctx, args) =>
		ctx.db
			.query('hubspotQuotePushes')
			.withIndex('by_state_and_dueAt', (q) =>
				q.eq('state', args.state).gt('dueAt', 0).lte('dueAt', args.cutoff)
			)
			.paginate({
				cursor: args.cursor,
				numItems: Math.max(1, Math.min(20, args.limit)),
				maximumRowsRead: Math.max(1, Math.min(20, args.limit)),
				maximumBytesRead: 1024 * 1024
			})
});

export const expiryPage = internalQuery({
	args: { cutoff: v.number(), cursor: v.union(v.string(), v.null()), limit: v.number() },
	returns: paginationResultValidator(schema.doc('hubspotQuotePushes')),
	handler: (ctx, args) =>
		ctx.db
			.query('hubspotQuotePushes')
			.withIndex('by_payloadExpiresAt', (q) =>
				q.gt('payloadExpiresAt', 0).lte('payloadExpiresAt', args.cutoff)
			)
			.paginate({
				cursor: args.cursor,
				numItems: Math.max(1, Math.min(25, args.limit)),
				maximumRowsRead: Math.max(1, Math.min(25, args.limit)),
				maximumBytesRead: 1024 * 1024
			})
});

export const pump = internalMutation({
	args: {
		state: v.optional(v.union(...pumpStates.map((state) => v.literal(state)))),
		cutoff: v.optional(v.number()),
		cursor: v.optional(v.string())
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const now = Date.now();
		const cutoff = args.cutoff ?? now;
		let remaining = 20;
		for (
			let index = pumpStates.indexOf(args.state ?? pumpStates[0]);
			index < pumpStates.length;
			index++
		) {
			const state = pumpStates[index];
			const due = () =>
				ctx.db
					.query('hubspotQuotePushes')
					.withIndex('by_state_and_dueAt', (q) =>
						q.eq('state', state).gt('dueAt', 0).lte('dueAt', cutoff)
					);
			if (remaining === 0) {
				if (await due().first()) {
					await ctx.scheduler.runAfter(0, internal.hubspot.quotes.pump, { state, cutoff });
					break;
				}
				continue;
			}
			const page: PaginationResult<Push> = await ctx.runQuery(internal.hubspot.quotes.duePage, {
				state,
				cutoff,
				cursor: state === args.state ? (args.cursor ?? null) : null,
				limit: remaining
			});
			remaining -= page.page.length;
			for (const row of page.page) {
				const metrics = await ctx.meta.getTransactionMetrics();
				if (
					metrics.bytesRead.remaining < 3_000_000 ||
					metrics.bytesWritten.remaining < 1_500_000 ||
					metrics.databaseQueries.remaining < 100 ||
					metrics.documentsRead.remaining < 100 ||
					metrics.documentsWritten.remaining < 40 ||
					metrics.functionsScheduled.remaining < 8
				) {
					await ctx.scheduler.runAfter(0, internal.hubspot.quotes.pump, {});
					return null;
				}
				if (quoteRunningUntil(row) > now) continue;
				if (row.state === 'dispatched') {
					if (row.workId) await interactivePool.cancel(ctx, row.workId as WorkId);
					// Retain the claim for truthful late settlement; never enqueue another create.
					await ctx.db.patch('hubspotQuotePushes', row._id, {
						state: 'unknown',
						dueAt: undefined,
						workId: undefined,
						leaseUntil: undefined,
						updatedAt: now,
						message:
							'HubSpot may have created this quote. Contact Dinu support before pushing this version again.'
					});
					continue;
				}
				if (row.workId) {
					if (
						!row.fileId ||
						(row.payloadExpiresAt ?? 0) <= now ||
						(row.state === 'queued' && !(await gated(ctx, row)))
					) {
						await stop(
							ctx,
							row,
							'This push stopped before sending. Check the saved contract and integration, then push again.'
						);
						continue;
					}
					if (row.leaseUntil === undefined) continue;
					await interactivePool.cancel(ctx, row.workId as WorkId);
				}

				const interruptedRead =
					row.state === 'verifying' && row.claim !== undefined && row.leaseUntil !== undefined;
				const readAttempts = row.readAttempts + (interruptedRead ? 1 : 0);
				const changes = {
					workId: undefined,
					claim: undefined,
					leaseUntil: undefined,
					readAttempts,
					...(interruptedRead
						? readAttempts >= MAX_READ_ATTEMPTS
							? {
									state: 'attention' as const,
									dueAt: undefined,
									updatedAt: now,
									message:
										'The quote exists, but verification could not finish. Review it in HubSpot.'
								}
							: { dueAt: now + 60_000 }
						: {})
				};
				if (interruptedRead && readAttempts >= MAX_READ_ATTEMPTS) {
					await ctx.db.patch('hubspotQuotePushes', row._id, changes);
				} else {
					await enqueueQuote(ctx, { ...row, ...changes });
				}
			}
			if (!page.isDone) {
				await ctx.scheduler.runAfter(0, internal.hubspot.quotes.pump, {
					state,
					cutoff,
					cursor: page.continueCursor
				});
				break;
			}
		}
		return null;
	}
});

/** Queue time consumes none of the running allowance. Duplicate/stale starts do nothing. */
export const start = internalMutation({
	args: { id: v.id('hubspotQuotePushes'), claim: v.string() },
	returns: v.union(
		v.object({
			push: schema.doc('hubspotQuotePushes'),
			connection: connectionWithCredentials,
			title: v.string()
		}),
		v.null()
	),
	handler: async (ctx, args) => {
		const row = await ctx.db.get('hubspotQuotePushes', args.id);
		if (
			!row ||
			row.claim !== args.claim ||
			!row.workId ||
			(row.dueAt ?? Infinity) > Date.now() ||
			row.leaseUntil !== undefined ||
			!['queued', 'verifying'].includes(row.state)
		)
			return null;
		const connection =
			row.state === 'queued'
				? ((await gated(ctx, row))?.connection ?? null)
				: (await availableCompany(ctx, row.companyId))
					? await installation(ctx, row.companyId)
					: null;
		if (
			!row.fileId ||
			(row.payloadExpiresAt ?? 0) <= Date.now() ||
			!connection ||
			connection.accountId !== row.destination.accountId ||
			connection.status !== 'connected' ||
			!hasQuoteScopes(connection.scopes)
		) {
			await stop(
				ctx,
				row,
				'The integration, contract or retained verification bytes are unavailable. Review any existing quote in HubSpot.'
			);
			return null;
		}
		const leaseUntil = Date.now() + 90_000;
		await ctx.db.patch('hubspotQuotePushes', row._id, { leaseUntil, dueAt: leaseUntil + 30_000 });
		const authorized = await attachCredentials(ctx, connection);
		if (!authorized) return null;
		return { push: { ...row, leaseUntil }, connection: authorized, title: row.title };
	}
});

export const dispatch = internalMutation({
	args: { id: v.id('hubspotQuotePushes'), claim: v.string(), generation: v.number() },
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const row = await ctx.db.get('hubspotQuotePushes', args.id);
		const gate = row ? await gated(ctx, row) : null;
		if (
			!row ||
			row.state !== 'queued' ||
			row.dispatchedAt !== undefined ||
			row.claim !== args.claim ||
			(row.leaseUntil ?? 0) <= Date.now() ||
			!gate ||
			(await credentialsFor(ctx, gate.connection._id))?.generation !== args.generation
		)
			return false;
		const now = Date.now();
		await ctx.db.patch('hubspotQuotePushes', row._id, {
			state: 'dispatched',
			dispatchedAt: now,
			updatedAt: now
		});
		return true;
	}
});

/** Settlement remains valid after uninstall/source edits, without restoring any authorization. */
export const settle = internalMutation({
	args: {
		id: v.id('hubspotQuotePushes'),
		claim: v.string(),
		state: quoteState,
		quoteId: v.optional(v.string()),
		url: v.optional(v.string()),
		message: v.optional(v.string()),
		providerFailure: v.optional(quoteProviderFailure),
		delay: v.optional(v.number())
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const row = await ctx.db.get('hubspotQuotePushes', args.id);
		if (!row || row.claim !== args.claim) return null;
		if (!['queued', 'dispatched', 'verifying', 'unknown'].includes(row.state)) return null;
		const attempts = row.readAttempts + (row.state === 'verifying' ? 1 : 0);
		const state =
			(row.quoteId && args.state === 'retired') ||
			(args.state === 'verifying' && attempts >= MAX_READ_ATTEMPTS)
				? 'attention'
				: args.state;
		const now = Date.now();
		const dueAt =
			state === 'verifying'
				? now + Math.min(300_000, Math.max(1000, args.delay ?? 5000))
				: undefined;
		const failure = args.providerFailure;
		const capturedAt = failure
			? Number.isFinite(failure.capturedAt)
				? Math.min(now, Math.max(0, failure.capturedAt))
				: now
			: now;
		await ctx.db.patch('hubspotQuotePushes', row._id, {
			state,
			updatedAt: now,
			...(conclusiveQuote({ state }) ? { settledAt: now } : {}),
			dueAt,
			readAttempts: attempts,
			quoteId: args.quoteId ?? row.quoteId,
			url: args.url ?? row.url,
			message:
				state === 'attention' && !args.message
					? 'The quote exists, but Dinu could not verify the complete transfer. Open it in HubSpot and contact Dinu support.'
					: args.message,
			...(failure
				? {
						providerFailure: {
							capturedAt,
							expiresAt: capturedAt + RETENTION_MS,
							phase: failure.phase,
							purpose: failure.purpose,
							stage: failure.stage,
							status: Number.isFinite(failure.status)
								? Math.max(0, Math.min(599, Math.trunc(failure.status)))
								: 0,
							retryAfter: Number.isFinite(failure.retryAfter)
								? Math.max(0, Math.min(300_000, failure.retryAfter))
								: 60_000,
							...(hubspotErrorIdentifier(failure.category) ? { category: failure.category } : {}),
							...(hubspotErrorIdentifier(failure.code) ? { code: failure.code } : {}),
							...(hubspotErrorIdentifier(failure.correlationId)
								? { correlationId: failure.correlationId }
								: {})
						}
					}
				: {}),
			// The completion callback retains ownership until this action has returned.
			claim: state === 'unknown' ? row.claim : undefined,
			// A finishing lease distinguishes settled work from work still waiting to start.
			leaseUntil: row.workId ? row.leaseUntil : undefined
		});
		if (!row.workId) {
			const settled = (await ctx.db.get('hubspotQuotePushes', row._id))!;
			await enqueueQuote(ctx, settled);
			await scheduleQuoteFailureExpiry(ctx, settled);
		}
		return null;
	}
});

export const check = mutation({
	args: { membershipId: v.id('memberships'), id: v.id('hubspotQuotePushes') },
	returns: v.null(),
	handler: async (ctx, args) => {
		const access = await requireMembership(ctx, args.membershipId);
		const row = await ctx.db.get('hubspotQuotePushes', args.id);
		if (
			!row ||
			row.companyId !== access.companyId ||
			!accessibleContract(await ctx.db.get('contracts', row.contractId), access)
		)
			throw apiError('UNAVAILABLE', 'This quote is unavailable.');
		if (row.state !== 'attention' || !row.quoteId) return null;
		if (row.workId) throw apiError('CONFLICT', 'Wait for the current verification to finish.');
		if (!row.fileId || (row.payloadExpiresAt ?? 0) <= Date.now())
			throw apiError(
				'CONFLICT',
				'The verification bytes expired. Review the existing quote in HubSpot; Dinu cannot recheck this transfer.'
			);
		await ctx.db.patch('hubspotQuotePushes', row._id, {
			state: 'verifying',
			claim: undefined,
			workId: undefined,
			readAttempts: 0,
			dueAt: Date.now(),
			leaseUntil: undefined
		});
		await enqueueQuote(ctx, (await ctx.db.get('hubspotQuotePushes', row._id))!);
		return null;
	}
});

/** Work ID fences replacement work; a still-retained claim must also match. */
export const completed = internalMutation({
	args: vOnCompleteArgs(v.object({ id: v.id('hubspotQuotePushes'), claim: v.string() })).fields,
	returns: v.null(),
	handler: async (ctx, args) => {
		const row = await ctx.db.get('hubspotQuotePushes', args.context.id);
		if (
			!row ||
			row.workId !== args.workId ||
			(row.claim !== undefined && row.claim !== args.context.claim)
		)
			return null;
		const now = Date.now();
		const interrupted = row.claim !== undefined && row.leaseUntil !== undefined;
		const attempts = row.readAttempts + (row.state === 'verifying' && interrupted ? 1 : 0);
		const state =
			row.state === 'dispatched'
				? ('unknown' as const)
				: row.state === 'queued'
					? ('retired' as const)
					: row.state === 'verifying' && attempts >= MAX_READ_ATTEMPTS
						? ('attention' as const)
						: row.state;
		const changes = {
			state,
			workId: undefined,
			leaseUntil: undefined,
			claim: state === 'unknown' ? row.claim : undefined,
			readAttempts: attempts,
			dueAt: state === 'verifying' ? (interrupted ? now + 60_000 : (row.dueAt ?? now)) : undefined,
			updatedAt: now,
			...(conclusiveQuote({ state }) ? { settledAt: row.settledAt ?? now } : {}),
			...(state !== row.state
				? {
						message:
							state === 'unknown'
								? 'HubSpot may have created this quote. Contact Dinu support before pushing this version again.'
								: state === 'retired'
									? 'This push stopped before sending. Check the integration and push again.'
									: 'The quote exists, but verification could not finish. Review it in HubSpot.'
					}
				: {})
		};
		await ctx.db.patch('hubspotQuotePushes', row._id, changes);
		const settled = { ...row, ...changes };
		await enqueueQuote(ctx, settled);
		await scheduleQuoteFailureExpiry(ctx, settled);
		return null;
	}
});

/** Exact-row expiry preserves unresolved evidence and ignores superseded deadlines. */
export const expireFailure = internalMutation({
	args: { id: v.id('hubspotQuotePushes'), expiresAt: v.number() },
	returns: v.null(),
	handler: async (ctx, args) => {
		const row = await ctx.db.get('hubspotQuotePushes', args.id);
		if (
			row &&
			row.providerFailure?.expiresAt === args.expiresAt &&
			args.expiresAt <= Date.now() &&
			conclusiveQuote(row) &&
			!row.workId &&
			!row.claim &&
			row.leaseUntil === undefined
		)
			await ctx.db.patch('hubspotQuotePushes', row._id, { providerFailure: undefined });
		return null;
	}
});

/** A fixed-cutoff indexed pass drains payloads and skips running leases without starvation. */
export const expire = internalMutation({
	args: {
		cutoff: v.optional(v.number()),
		cursor: v.optional(v.string()),
		blockedUntil: v.optional(v.number())
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const cutoff = args.cutoff ?? Date.now();
		let blockedUntil = args.blockedUntil;
		const page: PaginationResult<Push> = await ctx.runQuery(internal.hubspot.quotes.expiryPage, {
			cutoff,
			cursor: args.cursor ?? null,
			limit: 25
		});
		for (const row of page.page) {
			const runningUntil = quoteRunningUntil(row);
			if (runningUntil > Date.now()) {
				blockedUntil = Math.min(blockedUntil ?? Infinity, runningUntil);
				continue;
			}
			if (row.workId) await interactivePool.cancel(ctx, row.workId as WorkId);
			const active = ['queued', 'dispatched', 'verifying'].includes(row.state);
			const state = active
				? row.state === 'dispatched'
					? ('unknown' as const)
					: row.quoteId
						? ('attention' as const)
						: ('retired' as const)
				: row.state;
			const changes = {
				fileId: undefined,
				payloadExpiresAt: undefined,
				workId: undefined,
				leaseUntil: undefined,
				// A dispatched worker may still truthfully identify its result.
				claim: row.state === 'dispatched' || row.state === 'unknown' ? row.claim : undefined,
				...(active
					? {
							state,
							dueAt: undefined,
							updatedAt: Date.now(),
							...(conclusiveQuote({ state }) ? { settledAt: Date.now() } : {}),
							message:
								row.state === 'dispatched'
									? 'HubSpot may have created this quote. Contact Dinu support before pushing this version again.'
									: 'The transfer verification period ended. Existing HubSpot quotes are retained.'
						}
					: {})
			};
			await ctx.db.patch('hubspotQuotePushes', row._id, changes);
			await scheduleQuoteFailureExpiry(ctx, { ...row, ...changes });
			if (row.fileId) await ctx.storage.delete(row.fileId);
		}
		if (!page.isDone)
			await ctx.scheduler.runAfter(0, internal.hubspot.quotes.expire, {
				cutoff,
				cursor: page.continueCursor,
				...(blockedUntil !== undefined ? { blockedUntil } : {})
			});
		else if (blockedUntil !== undefined)
			await ctx.scheduler.runAt(blockedUntil, internal.hubspot.quotes.expire, {});
		return null;
	}
});
