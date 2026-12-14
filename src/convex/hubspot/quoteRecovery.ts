import { apiError } from '../platform/lib/apiErrors';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalAction, internalMutation, internalQuery } from '../_generated/server';
import { availableCompany } from '../accounts/lib/auth';
import { connectionToken, hubspot } from './lib/api';
import { attachCredentials, connectionWithCredentials } from './lib/credentials';
import { installation } from './lib/installation';
import { activeQuote, numericQuoteId, quotePath, quoteUrl } from './lib/quoteProvider';
import { scheduleQuoteFailureExpiry } from './lib/quoteDiagnostics';
import { quoteRunningUntil } from './lib/quoteValidators';
import schema from '../schema';

const evidence = (value: string) => {
	if (value.trim().length < 10 || value.length > 1000)
		throw apiError(
			'VALIDATION',
			'Provide a concise operator evidence reference (10–1000 characters), without contract text or credentials.'
		);
};

export const data = internalQuery({
	args: { id: v.id('hubspotQuotePushes') },
	returns: v.object({
		push: schema.doc('hubspotQuotePushes'),
		connection: connectionWithCredentials
	}),
	handler: async (ctx, { id }) => {
		const push = await ctx.db.get('hubspotQuotePushes', id);
		if (
			!push ||
			!(await availableCompany(ctx, push.companyId)) ||
			!['unknown', 'attention', 'verified'].includes(push.state)
		)
			throw apiError('VALIDATION', 'This push is not available for operator recovery.');
		const connection = await attachCredentials(ctx, await installation(ctx, push.companyId));
		if (!connection || connection.accountId !== push.destination.accountId)
			throw apiError('PRECONDITION', 'Connect the original HubSpot account before reconciliation.');
		return { push, connection };
	}
});

/** Internal operator action: positively identify a quote before adopting its ID. Never creates. */
export const attach = internalAction({
	args: { id: v.id('hubspotQuotePushes'), quoteId: v.string(), evidence: v.string() },
	returns: v.null(),
	handler: async (ctx, args): Promise<null> => {
		evidence(args.evidence);
		if (!numericQuoteId(args.quoteId)) throw apiError('VALIDATION', 'Invalid quote ID.');
		const { push, connection } = await ctx.runQuery(internal.hubspot.quoteRecovery.data, {
			id: args.id
		});
		const live = await connectionToken(ctx, connection);
		const raw: unknown = await hubspot(
			ctx,
			live,
			`${quotePath}/${args.quoteId}?properties=hs_template_type,hs_title&associations=deals`
		);
		const properties = activeQuote(raw, args.quoteId, push.destination.dealId);
		if (
			!properties ||
			typeof properties.hs_title !== 'string' ||
			!properties.hs_title.endsWith(`— Dinu ${push.fingerprint.slice(0, 8)}`)
		)
			throw apiError(
				'VALIDATION',
				'The quote does not positively identify this contract handoff. No recovery was committed.'
			);
		await ctx.runMutation(internal.hubspot.quoteRecovery.resolve, {
			...args,
			disposition: 'identified'
		});
		return null;
	}
});

/** An archived record is positive deletion evidence; a 404 or missing search result is not. */
export const replaceArchived = internalAction({
	args: { id: v.id('hubspotQuotePushes'), evidence: v.string() },
	returns: v.null(),
	handler: async (ctx, args): Promise<null> => {
		evidence(args.evidence);
		const { push, connection } = await ctx.runQuery(internal.hubspot.quoteRecovery.data, {
			id: args.id
		});
		if (!push.quoteId) throw apiError('VALIDATION', 'This push has no known quote.');
		const raw: unknown = await hubspot(
			ctx,
			await connectionToken(ctx, connection),
			`${quotePath}/${push.quoteId}?archived=true`
		);
		if (
			!raw ||
			typeof raw !== 'object' ||
			(raw as Record<string, unknown>).archived !== true ||
			String((raw as Record<string, unknown>).id) !== push.quoteId
		)
			throw apiError('VALIDATION', 'HubSpot has not confirmed that this quote is archived.');
		await ctx.runMutation(internal.hubspot.quoteRecovery.resolve, {
			...args,
			quoteId: push.quoteId,
			disposition: 'archived'
		});
		return null;
	}
});

/** Operator-only. Search absence is never evidence that a request was not created. */
export const resolve = internalMutation({
	args: {
		id: v.id('hubspotQuotePushes'),
		quoteId: v.optional(v.string()),
		disposition: v.union(
			v.literal('identified'),
			v.literal('confirmed-not-created'),
			v.literal('archived')
		),
		evidence: v.string()
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		evidence(args.evidence);
		if (
			(args.disposition !== 'confirmed-not-created') !== Boolean(args.quoteId) ||
			(args.quoteId && !numericQuoteId(args.quoteId))
		)
			throw apiError('VALIDATION', 'Invalid operator disposition.');
		const row = await ctx.db.get('hubspotQuotePushes', args.id);
		if (
			!row ||
			!(
				args.disposition === 'archived' ? ['verified', 'attention'] : ['unknown', 'attention']
			).includes(row.state) ||
			quoteRunningUntil(row) > Date.now()
		)
			throw apiError('PRECONDITION', 'Wait for the push to settle before operator recovery.');
		if (
			!(await availableCompany(ctx, row.companyId)) ||
			!(await ctx.db.get('contracts', row.contractId))
		)
			throw apiError('UNAVAILABLE', 'This contract is unavailable.');
		if (args.quoteId && row.quoteId && args.quoteId !== row.quoteId)
			throw apiError('CONFLICT', 'This push already has a different quote identity.');
		if (!args.quoteId && row.quoteId)
			throw apiError(
				'VALIDATION',
				'A known quote cannot be cleared without a separate verified deletion procedure.'
			);
		const now = Date.now();
		if (args.disposition === 'archived') {
			if (args.quoteId !== row.quoteId)
				throw apiError('VALIDATION', 'The original quote identity is required.');
			await ctx.db.patch('hubspotQuotePushes', row._id, {
				state: 'retired',
				previousQuoteId: row.quoteId,
				quoteId: undefined,
				url: undefined,
				recoveryEvidence: args.evidence,
				claim: undefined,
				workId: undefined,
				leaseUntil: undefined,
				dueAt: undefined,
				updatedAt: now,
				settledAt: now,
				message:
					'HubSpot confirmed the original quote is archived. Push again to create a replacement draft.'
			});
			await scheduleQuoteFailureExpiry(ctx, { ...row, state: 'retired' });
			return null;
		}
		const verify = Boolean(args.quoteId && row.fileId);
		const nextState = args.quoteId ? (verify ? 'verifying' : 'attention') : 'rejected';
		await ctx.db.patch('hubspotQuotePushes', row._id, {
			state: nextState,
			...(args.quoteId
				? {
						quoteId: args.quoteId,
						url: quoteUrl(row.destination.accountId, args.quoteId)
					}
				: {}),
			recoveryEvidence: args.evidence,
			claim: undefined,
			workId: undefined,
			leaseUntil: undefined,
			readAttempts: 0,
			dueAt: verify ? now : undefined,
			updatedAt: now,
			...(nextState === 'rejected' ? { settledAt: now } : {}),
			message: args.quoteId
				? 'An operator identified the quote. Review it in HubSpot while the transfer is checked.'
				: 'An operator confirmed the original request was not created. You can push again.'
		});
		await scheduleQuoteFailureExpiry(ctx, { ...row, state: nextState });
		if (verify) await ctx.scheduler.runAfter(0, internal.hubspot.quotes.pump, {});
		return null;
	}
});
