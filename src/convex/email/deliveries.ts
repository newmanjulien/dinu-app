import { vOnCompleteArgs } from '@convex-dev/workpool';
import { v, type Infer } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { internalMutation, type MutationCtx, type QueryCtx } from '../_generated/server';
import { availableCompany, liveCompanyMember } from '../accounts/lib/auth';
import { CLEANUP_DISCOVERY_PAGE_SIZE } from '../platform/lib/cleanup';
import { emailPool } from './lib/pool';
import { emailQuota } from './lib/quota';
import {
	emailAddress,
	emailAttempt,
	emailDispatch,
	emailSendGate,
	emailState,
	type EmailEvent,
	type EmailOutcome
} from './lib/validators';

const DECISION_MAX_ATTEMPTS = 3;
const RECOVERY_INTERVAL = 60_000;
export const UNCERTAIN_COOLDOWN = 10 * 60_000;
export const RETIRED_DELIVERY_RECHECK = RECOVERY_INTERVAL;
type Delivery = Doc<'emailDeliveries'>;

function providerDispatchInProgress(delivery: Delivery) {
	return delivery.state.kind === 'sending' && delivery.state.dispatch.kind === 'dispatching';
}

async function activeDelivery(ctx: MutationCtx, delivery: Delivery) {
	if (!delivery.execution.workId) return false;
	const status = await emailPool.status(ctx, delivery.execution.workId);
	return status.state === 'pending' || status.state === 'running';
}

export async function retireDelivery(
	ctx: MutationCtx,
	delivery: Delivery
): Promise<'ready' | 'inFlight'> {
	// Only a live provider worker holds erasure. Lost completion cannot wedge cleanup forever.
	if (providerDispatchInProgress(delivery) && (await activeDelivery(ctx, delivery)))
		return 'inFlight';
	if (delivery.execution.workId) await emailPool.cancel(ctx, delivery.execution.workId);
	return 'ready';
}

export async function removeDelivery(ctx: MutationCtx, delivery: Delivery) {
	if ((await retireDelivery(ctx, delivery)) === 'ready')
		await ctx.db.delete('emailDeliveries', delivery._id);
}

async function enqueue(
	ctx: MutationCtx,
	delivery: Pick<Delivery, '_id' | 'attempt' | 'execution'>,
	delay = 0
) {
	const token = crypto.randomUUID();
	const workId = await emailPool.enqueueAction(
		ctx,
		internal.contracts.email.send,
		{ id: delivery._id, attempt: delivery.attempt, execution: token },
		{
			retry: false,
			runAfter: delay,
			onComplete: internal.email.deliveries.complete,
			context: { id: delivery._id, attempt: delivery.attempt, execution: token }
		}
	);
	await ctx.db.patch('emailDeliveries', delivery._id, {
		execution: { token, workId, quotaReadyAt: delivery.execution.quotaReadyAt },
		dueAt: Date.now() + delay + RECOVERY_INTERVAL
	});
}

/** Review submission and queue admission commit atomically; no per-row recovery timer. */
export async function createContractDelivery(
	ctx: MutationCtx,
	data: {
		companyId: Id<'companies'>;
		contractId: Id<'contracts'>;
		event: EmailEvent;
	}
) {
	if (data.event.contractId !== data.contractId)
		throw new Error('Email delivery ownership is invalid.');
	const value = {
		...data,
		attempt: 1,
		state: { kind: 'sending' as const, dispatch: { kind: 'pending' as const } },
		execution: { token: '' }
	};
	const id = await ctx.db.insert('emailDeliveries', value);
	await enqueue(ctx, { ...value, _id: id });
	return id;
}

async function eligibleTarget(ctx: QueryCtx, delivery: Delivery) {
	const company = await availableCompany(ctx, delivery.companyId);
	if (!company) return null;
	const [contract, deletion] = await Promise.all([
		ctx.db.get('contracts', delivery.contractId),
		ctx.db
			.query('cleanupJobs')
			.withIndex('by_contractId', (q) => q.eq('contractId', delivery.contractId))
			.unique()
	]);
	if (
		!contract ||
		deletion ||
		contract.companyId !== delivery.companyId ||
		delivery.event.contractId !== contract._id ||
		contract.review.generation !== delivery.event.generation
	)
		return null;
	if (delivery.event.kind === 'approval') {
		if (
			contract.review.request?.deliveryId !== delivery._id ||
			!contract.concessions.some((c) => c.status === 'pending')
		)
			return null;
	} else if (
		contract.review.completion?.kind !== 'queued' ||
		contract.review.completion.deliveryId !== delivery._id
	)
		return null;
	return { contract, company };
}

async function orphaned(ctx: QueryCtx, delivery: Delivery) {
	const contract = await ctx.db.get('contracts', delivery.contractId);
	if (!contract || contract.companyId !== delivery.companyId) return true;
	return delivery.event.kind === 'approval'
		? contract.review.request?.deliveryId !== delivery._id
		: contract.review.completion?.kind !== 'queued' ||
				contract.review.completion.deliveryId !== delivery._id;
}

async function memberEmail(ctx: QueryCtx, companyId: Id<'companies'>, profileId: Id<'profiles'>) {
	const profile = await liveCompanyMember(ctx, companyId, profileId);
	if (!profile) return null;
	try {
		return emailAddress(profile.email);
	} catch {
		return null;
	}
}

async function recipients(
	ctx: QueryCtx,
	delivery: Delivery,
	target: NonNullable<Awaited<ReturnType<typeof eligibleTarget>>>
) {
	if (delivery.event.kind === 'approval') {
		try {
			return target.company.approvalEmail
				? { recipientEmail: emailAddress(target.company.approvalEmail), cc: [] }
				: null;
		} catch {
			return null;
		}
	}
	const creatorId = target.contract.creatorId;
	const recipientEmail = await memberEmail(ctx, delivery.companyId, creatorId);
	if (!recipientEmail) return null;
	const reviewerEmail =
		delivery.event.reviewerId === creatorId
			? null
			: await memberEmail(ctx, delivery.companyId, delivery.event.reviewerId);
	return {
		recipientEmail,
		cc: reviewerEmail && reviewerEmail !== recipientEmail ? [reviewerEmail] : []
	};
}

async function recordOutcome(
	ctx: MutationCtx,
	delivery: Delivery,
	outcome: EmailOutcome,
	retainWork = false
) {
	const details = {
		completedAt: Date.now(),
		dispatch: delivery.state.dispatch?.kind === 'dispatching' ? delivery.state.dispatch : undefined,
		error: outcome.error
	};
	const state: Infer<typeof emailState> =
		outcome.status === 'failed'
			? { ...details, kind: 'failed', retryable: outcome.retryable ?? false }
			: outcome.status === 'uncertain'
				? { ...details, kind: 'uncertain', retryEligible: false }
				: { ...details, kind: outcome.status };
	const dueAt =
		state.kind === 'uncertain' && delivery.event.kind === 'approval'
			? state.completedAt + UNCERTAIN_COOLDOWN
			: state.kind === 'failed' &&
				  state.retryable &&
				  delivery.event.kind === 'decision' &&
				  delivery.attempt < DECISION_MAX_ATTEMPTS
				? Date.now() + 1000
				: undefined;
	const execution = retainWork ? delivery.execution : { token: delivery.execution.token };
	await ctx.db.patch('emailDeliveries', delivery._id, { state, execution, dueAt });
	return { ...delivery, state, execution, dueAt };
}

export const claimForDispatch = internalMutation({
	args: emailDispatch.fields,
	returns: emailSendGate,
	handler: async (ctx, args) => {
		const delivery = await ctx.db.get('emailDeliveries', args.id);
		if (
			!delivery ||
			delivery.attempt !== args.attempt ||
			delivery.execution.token !== args.execution ||
			!delivery.execution.workId ||
			delivery.state.kind !== 'sending' ||
			delivery.state.dispatch.kind !== 'pending'
		)
			return null;
		const target = await eligibleTarget(ctx, delivery);
		const to = target ? await recipients(ctx, delivery, target) : null;
		if (!to) {
			if (await orphaned(ctx, delivery)) await ctx.db.delete('emailDeliveries', delivery._id);
			else await recordOutcome(ctx, delivery, { status: 'skipped' }, true);
			return null;
		}
		let readyAt = delivery.execution.quotaReadyAt;
		if (readyAt === undefined) {
			const quota = await emailQuota.limit(ctx, 'loops', { reserve: true });
			if (!quota.ok) {
				await recordOutcome(
					ctx,
					delivery,
					{ status: 'failed', error: 'Email provider quota is unavailable.', retryable: true },
					true
				);
				return null;
			}
			readyAt = Date.now() + Math.ceil(quota.retryAfter ?? 0);
		}
		if (readyAt > Date.now()) {
			await ctx.db.patch('emailDeliveries', delivery._id, {
				execution: { ...delivery.execution, quotaReadyAt: readyAt },
				dueAt: readyAt + RECOVERY_INTERVAL
			});
			return { status: 'deferred' as const };
		}
		// INVARIANT: Eligibility and one provider-dispatch claim commit together after quota deferral.
		await ctx.db.patch('emailDeliveries', delivery._id, {
			state: { kind: 'sending', dispatch: { kind: 'dispatching', ...to } },
			execution: { ...delivery.execution, quotaReadyAt: undefined },
			dueAt: Date.now() + 2 * RECOVERY_INTERVAL
		});
		return { status: 'ready' as const, event: delivery.event, recipients: to };
	}
});

/** Unknown/cancelled worker results prove no delivery only before its dispatch barrier. */
function interrupted(delivery: Delivery): EmailOutcome {
	return providerDispatchInProgress(delivery)
		? {
				status: 'uncertain',
				error:
					'Email delivery could not be confirmed; another attempt may deliver a duplicate email.'
			}
		: { status: 'failed', error: 'The email stopped before dispatch.', retryable: true };
}

function outcomeFromResult(value: unknown): EmailOutcome | null {
	if (typeof value !== 'object' || value === null || !('status' in value)) return null;
	const error = 'error' in value && typeof value.error === 'string' ? value.error : undefined;
	if (value.status === 'sent' || value.status === 'uncertain' || value.status === 'skipped')
		return { status: value.status, error };
	if (value.status === 'failed')
		return { status: 'failed', error, retryable: 'retryable' in value && value.retryable === true };
	return null;
}

async function scheduleNext(ctx: MutationCtx, delivery: Delivery) {
	if (
		delivery.state.kind === 'failed' &&
		delivery.state.retryable &&
		delivery.event.kind === 'decision' &&
		delivery.attempt < DECISION_MAX_ATTEMPTS
	) {
		if (!(await restartDelivery(ctx, delivery, undefined, 1000)))
			await recordOutcome(ctx, delivery, { status: 'skipped' });
	} else if (
		delivery.state.kind === 'uncertain' &&
		delivery.event.kind === 'approval' &&
		!delivery.state.retryEligible
	) {
		// This is the explicit UI cooldown deadline, not a polling/recovery heartbeat.
		await ctx.scheduler.runAfter(
			Math.max(0, delivery.state.completedAt + UNCERTAIN_COOLDOWN - Date.now()),
			internal.email.deliveries.recover,
			{ id: delivery._id, attempt: delivery.attempt }
		);
	}
}

export const complete = internalMutation({
	args: vOnCompleteArgs(emailDispatch).fields,
	returns: v.null(),
	handler: async (ctx, args) => {
		let delivery = await ctx.db.get('emailDeliveries', args.context.id);
		if (
			!delivery ||
			delivery.attempt !== args.context.attempt ||
			delivery.execution.token !== args.context.execution ||
			delivery.execution.workId !== args.workId
		)
			return null;
		if (await orphaned(ctx, delivery)) {
			await ctx.db.delete('emailDeliveries', delivery._id);
			return null;
		}
		if (delivery.state.kind === 'sending') {
			if (
				args.result.kind === 'success' &&
				delivery.state.dispatch.kind === 'pending' &&
				delivery.execution.quotaReadyAt !== undefined
			) {
				// The reserved token survives deferral; consume it once, then re-check current recipients.
				await enqueue(ctx, delivery, Math.max(0, delivery.execution.quotaReadyAt - Date.now()));
				return null;
			}
			const outcome =
				args.result.kind === 'success' ? outcomeFromResult(args.result.returnValue) : null;
			delivery = await recordOutcome(ctx, delivery, outcome ?? interrupted(delivery));
		} else {
			await ctx.db.patch('emailDeliveries', delivery._id, {
				execution: { token: delivery.execution.token }
			});
			delivery = { ...delivery, execution: { token: delivery.execution.token } };
		}
		await scheduleNext(ctx, delivery);
		return null;
	}
});

async function recoverOne(ctx: MutationCtx, delivery: Delivery) {
	if (delivery.dueAt === undefined || delivery.dueAt > Date.now()) return;
	if (await activeDelivery(ctx, delivery)) {
		await ctx.db.patch('emailDeliveries', delivery._id, { dueAt: Date.now() + RECOVERY_INTERVAL });
		return;
	}
	if (await orphaned(ctx, delivery)) {
		await ctx.db.delete('emailDeliveries', delivery._id);
		return;
	}
	if (delivery.state.kind === 'sending') {
		// A lost callback after a quota-only worker can safely resume the same attempt.
		if (
			delivery.state.dispatch.kind === 'pending' &&
			delivery.execution.quotaReadyAt !== undefined
		) {
			await enqueue(ctx, delivery, Math.max(0, delivery.execution.quotaReadyAt - Date.now()));
			return;
		}
		delivery = await recordOutcome(ctx, delivery, interrupted(delivery));
	}
	if (
		delivery.state.kind === 'uncertain' &&
		delivery.event.kind === 'approval' &&
		!delivery.state.retryEligible
	) {
		if (Date.now() >= delivery.state.completedAt + UNCERTAIN_COOLDOWN)
			await ctx.db.patch('emailDeliveries', delivery._id, {
				state: { ...delivery.state, retryEligible: true },
				execution: { token: delivery.execution.token },
				dueAt: undefined
			});
		else await scheduleNext(ctx, delivery);
	} else {
		await ctx.db.patch('emailDeliveries', delivery._id, {
			execution: { token: delivery.execution.token }
		});
		await scheduleNext(ctx, { ...delivery, execution: { token: delivery.execution.token } });
	}
}

export const recover = internalMutation({
	args: emailAttempt.fields,
	returns: v.null(),
	handler: async (ctx, args) => {
		const delivery = await ctx.db.get('emailDeliveries', args.id);
		if (delivery?.attempt === args.attempt) await recoverOne(ctx, delivery);
		return null;
	}
});

export const recoveryStates = ['sending', 'failed', 'uncertain'] as const;
export function recoveryRows(ctx: QueryCtx, state: (typeof recoveryStates)[number], now: number) {
	return ctx.db
		.query('emailDeliveries')
		.withIndex('by_state_kind_and_dueAt', (q) =>
			q.eq('state.kind', state).gte('dueAt', 0).lte('dueAt', now)
		);
}

export const resume = internalMutation({
	args: {
		state: v.union(...recoveryStates.map((state) => v.literal(state))),
		cursor: v.optional(v.union(v.string(), v.null())),
		until: v.optional(v.number())
	},
	returns: v.null(),
	handler: async (ctx, { state, cursor, until = Date.now() }) => {
		const result = await recoveryRows(ctx, state, until).paginate({
			cursor: cursor ?? null,
			numItems: CLEANUP_DISCOVERY_PAGE_SIZE,
			maximumRowsRead: CLEANUP_DISCOVERY_PAGE_SIZE,
			maximumBytesRead: 2 * 1024 * 1024
		});
		for (const delivery of result.page) {
			try {
				await ctx.runMutation(internal.email.deliveries.recover, {
					id: delivery._id,
					attempt: delivery.attempt
				});
			} catch (error) {
				console.error('Unable to resume email delivery', delivery._id, error);
			}
		}
		if (!result.isDone)
			await ctx.scheduler.runAfter(0, internal.email.deliveries.resume, {
				state,
				cursor: result.continueCursor,
				until
			});
		return null;
	}
});

export async function restartDelivery(
	ctx: MutationCtx,
	delivery: Delivery,
	updatedEvent?: EmailEvent,
	delay = 0
) {
	if (
		updatedEvent &&
		(updatedEvent.kind !== delivery.event.kind ||
			updatedEvent.contractId !== delivery.contractId ||
			updatedEvent.generation !== delivery.event.generation)
	)
		throw new Error('Email retry event ownership is invalid.');
	const approvalRetry =
		delivery.event.kind === 'approval' &&
		delivery.state.kind === 'uncertain' &&
		delivery.state.retryEligible;
	if (
		(delivery.state.kind !== 'failed' && !approvalRetry) ||
		(await activeDelivery(ctx, delivery)) ||
		!(await eligibleTarget(ctx, delivery))
	)
		return false;
	const next = {
		...delivery,
		...(updatedEvent ? { event: updatedEvent } : {}),
		attempt: delivery.attempt + 1,
		execution: { token: '' },
		state: { kind: 'sending' as const, dispatch: { kind: 'pending' as const } }
	};
	await ctx.db.patch('emailDeliveries', delivery._id, {
		event: next.event,
		attempt: next.attempt,
		execution: next.execution,
		state: next.state
	});
	await enqueue(ctx, next, delay);
	return true;
}
