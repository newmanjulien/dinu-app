import { apiError, apiErrorMessage } from '../platform/lib/apiErrors';
import { paginationOptsValidator, paginationResultValidator } from 'convex/server';
import { v, type Infer } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import {
	action,
	internalQuery,
	internalMutation,
	mutation,
	query,
	type MutationCtx
} from '../_generated/server';
import {
	availableCompany,
	liveProfile,
	membershipForProfile,
	requireAccount,
	requireCompany,
	requirePermission
} from './lib/auth';
import { sellerAuthorName } from './lib/authorPresentation';
import { patchCompanySetup } from './lib/setup';
import { invitationToken, invitationTokenHash } from './lib/invitationTokens';
import { configuration, send as sendEmail, failure, diagnostics } from '../email/lib/loops';
import { invitationNotification } from '../email/lib/notifications';
import { emailQuota } from '../email/lib/quota';
import { emailAddress } from '../email/lib/validators';
import { cleanupBudget } from '../platform/lib/cleanup';
import { requireRateLimit } from '../platform/lib/rateLimits';
import {
	invitationDelivery,
	invitationPreview,
	invitationResolution,
	type InvitationDelivery
} from './lib/invitationValidators';
const INLINE_DEADLINE = 4 * 60_000;
const STUCK_SEND_DELAY = 5 * 60_000;
const INVITATION_LIFETIME = 7 * 86400_000;

const invitationView = v.object({
	id: v.id('invitations'),
	email: v.string(),
	createdAt: v.number(),
	expiresAt: v.number(),
	deliveryStatus: v.union(v.literal('sending'), v.literal('sent'), v.literal('failed'))
});
export async function revokeInvitation(ctx: MutationCtx, invitation: Doc<'invitations'>) {
	if (invitation.status !== 'pending' && invitation.status !== 'expired') return;
	await ctx.db.patch('invitations', invitation._id, {
		status: 'revoked',
		deliveryGeneration: invitation.deliveryGeneration + 1
	});
}
export const list = query({
	args: {
		paginationOpts: paginationOptsValidator
	},
	returns: paginationResultValidator(invitationView),
	handler: async (ctx, args) => {
		const access = await requirePermission(ctx, 'manageMembers');
		const result = await ctx.db
			.query('invitations')
			// Displayed statuses are adjacent in this index; exclude accepted/revoked history before paging.
			.withIndex('by_companyId_and_status', (q) =>
				q.eq('companyId', access.companyId).gte('status', 'expired').lte('status', 'pending')
			)
			.order('desc')
			.paginate(args.paginationOpts);
		return {
			...result,
			page: result.page.map((i) => ({
				id: i._id,
				email: i.normalizedEmail,
				createdAt: i._creationTime,
				expiresAt: i.expiresAt,
				deliveryStatus: i.deliveryStatus
			}))
		};
	}
});
export const inbox = query({
	args: {},
	returns: v.array(
		v.object({
			id: v.id('invitations'),
			companyName: v.string(),
			inviterName: v.string(),
			expiresAt: v.number()
		})
	),
	handler: async (ctx) => {
		const { identity } = await requireAccount(ctx);
		const invitations = await ctx.db
			.query('invitations')
			.withIndex('by_normalizedEmail_and_status_and_expiresAt', (q) =>
				q.eq('normalizedEmail', emailAddress(identity.email)).eq('status', 'pending')
			)
			.order('desc')
			.take(100);
		const result = await Promise.all(
			invitations.map(async (i) => {
				const [company, inviter] = await Promise.all([
					availableCompany(ctx, i.companyId),
					liveProfile(ctx, i.inviterProfileId)
				]);
				return company
					? {
							id: i._id,
							companyName: company.name,
							inviterName: await sellerAuthorName(ctx, i.companyId, inviter),
							expiresAt: i.expiresAt
						}
					: null;
			})
		);
		return result.filter((invitation) => invitation !== null);
	}
});
export const accept = mutation({
	args: { invitationId: v.id('invitations'), deliveryGeneration: v.optional(v.number()) },
	returns: v.id('memberships'),
	handler: async (ctx, args) => {
		const { identity, profile } = await requireAccount(ctx);
		const invitation = await ctx.db.get('invitations', args.invitationId);
		if (!invitation || invitation.normalizedEmail !== emailAddress(identity.email))
			throw apiError(
				'UNAUTHENTICATED',
				'Log in with the email address this invitation was sent to.'
			);
		if (
			args.deliveryGeneration !== undefined &&
			args.deliveryGeneration !== invitation.deliveryGeneration
		)
			throw apiError(
				'VALIDATION',
				'This invitation was replaced. Open the latest invitation email.'
			);
		const membership = await membershipForProfile(ctx, profile._id);
		await requireCompany(ctx, invitation.companyId);
		if (
			invitation.status === 'accepted' &&
			invitation.acceptedByProfileId === profile._id &&
			membership?.companyId === invitation.companyId
		)
			return membership._id;
		if (invitation.status !== 'pending' || invitation.expiresAt <= Date.now())
			throw apiError(
				'CONFLICT',
				'This invitation has expired or was revoked. Ask a colleague for a new invitation.'
			);
		if (membership)
			throw apiError(
				'PRECONDITION',
				'Leave your current company before accepting this invitation.'
			);
		const id = await ctx.db.insert('memberships', {
			companyId: invitation.companyId,
			profileId: profile._id,
			role: 'rep'
		});
		await ctx.db.patch('invitations', invitation._id, {
			status: 'accepted',
			acceptedByProfileId: profile._id,
			acceptedAt: Date.now()
		});
		return id;
	}
});
export const revoke = mutation({
	args: { membershipId: v.id('memberships'), invitationId: v.id('invitations') },
	returns: v.null(),
	handler: async (ctx, args) => {
		const access = await requirePermission(ctx, 'manageMembers', args.membershipId);
		const invitation = await ctx.db.get('invitations', args.invitationId);
		if (!invitation || invitation.companyId !== access.companyId)
			throw apiError('UNAVAILABLE', 'This invitation is unavailable.');
		await revokeInvitation(ctx, invitation);
		return null;
	}
});
const preparedInvitation = v.union(
	v.null(),
	v.object({
		id: v.id('invitations'),
		generation: v.number(),
		email: v.string(),
		companyName: v.string(),
		inviterName: v.string()
	})
);

export const prepareDelivery = internalMutation({
	args: {
		membershipId: v.id('memberships'),
		email: v.string(),
		tokenHash: v.string(),
		resend: v.boolean(),
		inlineDeadline: v.number()
	},
	returns: preparedInvitation,
	handler: async (ctx, args) => {
		const access = await requirePermission(ctx, 'manageMembers', args.membershipId);
		const email = emailAddress(args.email);
		if (
			!Number.isSafeInteger(args.inlineDeadline) ||
			args.inlineDeadline <= Date.now() ||
			args.inlineDeadline > Date.now() + INLINE_DEADLINE
		)
			throw apiError('VALIDATION', 'Invitation sending timed out. Please try again.');
		const profiles = await ctx.db
			.query('profiles')
			.withIndex('by_email', (q) => q.eq('email', email))
			.take(101);
		if (profiles.length > 100) throw apiError('VALIDATION', 'Unable to verify this email address.');
		const memberships = await Promise.all(
			profiles.map((profile) => membershipForProfile(ctx, profile._id))
		);
		if (memberships.some((member) => member?.companyId === access.companyId))
			throw apiError('CONFLICT', 'This colleague already belongs to your company.');
		const pending = await ctx.db
			.query('invitations')
			.withIndex('by_companyId_and_normalizedEmail_and_status', (q) =>
				q.eq('companyId', access.companyId).eq('normalizedEmail', email).eq('status', 'pending')
			)
			.unique();
		const existing =
			pending ??
			(await ctx.db
				.query('invitations')
				.withIndex('by_companyId_and_normalizedEmail_and_status', (q) =>
					q.eq('companyId', access.companyId).eq('normalizedEmail', email).eq('status', 'expired')
				)
				.order('desc')
				.first());
		if (
			existing?.deliveryStatus === 'sending' &&
			existing.deliveryStartedAt > Date.now() - STUCK_SEND_DELAY
		)
			throw apiError('CONFLICT', 'An invitation is already being sent. Please wait.');
		if (
			existing &&
			!args.resend &&
			existing.deliveryStatus === 'sent' &&
			existing.expiresAt > Date.now()
		)
			return null;
		const generation = (existing?.deliveryGeneration ?? 0) + 1;
		const data = {
			status: 'pending' as const,
			inviterProfileId: access.profile._id,
			tokenHash: args.tokenHash,
			expiresAt: Date.now() + INVITATION_LIFETIME,
			deliveryStatus: 'sending' as const,
			deliveryGeneration: generation,
			deliveryStartedAt: Date.now()
		};
		let id;
		if (existing) {
			id = existing._id;
			await ctx.db.patch('invitations', id, data);
		} else
			id = await ctx.db.insert('invitations', {
				...data,
				companyId: access.companyId,
				normalizedEmail: email
			});
		return {
			id,
			generation,
			email,
			companyName: access.company.name,
			inviterName: await sellerAuthorName(ctx, access.companyId, access.profile)
		};
	}
});
// INVARIANT: A replaced/revoked token cannot acquire a newer generation's outcome or setup marker.
export const completeDelivery = internalMutation({
	args: { id: v.id('invitations'), generation: v.number(), sent: v.boolean() },
	returns: v.null(),
	handler: async (ctx, args) => {
		const invitation = await ctx.db.get('invitations', args.id);
		if (
			!invitation ||
			invitation.deliveryGeneration !== args.generation ||
			(invitation.status !== 'pending' && invitation.status !== 'accepted')
		)
			return null;
		// Pausing admission does not discard an already admitted send's outcome.
		const company = await ctx.db.get('companies', invitation.companyId);
		if (!company) return null;
		// A confirmed late response may resolve maintenance's failed summary for this generation.
		if (invitation.deliveryStatus !== 'sent')
			await ctx.db.patch('invitations', invitation._id, {
				deliveryStatus: args.sent ? 'sent' : 'failed'
			});
		if (args.sent && company.setup?.colleaguesInvitedAt === undefined)
			await patchCompanySetup(ctx, company._id, { colleaguesInvitedAt: Date.now() });
		return null;
	}
});

export const authorizeSend = internalQuery({
	args: { membershipId: v.id('memberships') },
	returns: v.id('companies'),
	handler: async (ctx, args) => {
		const access = await requirePermission(ctx, 'manageMembers', args.membershipId);
		return access.companyId;
	}
});

export const send = action({
	args: {
		membershipId: v.id('memberships'),
		emails: v.array(v.string()),
		resend: v.optional(v.boolean())
	},
	returns: v.array(invitationDelivery),
	handler: async (ctx, args): Promise<InvitationDelivery[]> => {
		if (!args.emails.length || args.emails.length > 50)
			throw apiError('VALIDATION', 'Enter up to 50 valid email addresses.');
		const emails = [...new Set(args.emails.map(emailAddress))];
		const companyId: Id<'companies'> = await ctx.runQuery(
			internal.accounts.invitations.authorizeSend,
			{ membershipId: args.membershipId }
		);
		await requireRateLimit(
			ctx,
			'invitationsSend',
			companyId,
			'Too many invitation requests. Wait a moment and try again.'
		);
		let config: ReturnType<typeof configuration>;
		try {
			config = configuration('invitation');
		} catch {
			throw apiError('UNAVAILABLE', 'Email is unavailable.');
		}
		const deadline = Date.now() + INLINE_DEADLINE;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), INLINE_DEADLINE);
		const expired = () => controller.signal.aborted || Date.now() >= deadline;
		async function deliver(email: string): Promise<InvitationDelivery> {
			try {
				const quota = await emailQuota.limit(ctx, 'loops', { reserve: true });
				if (!quota.ok) throw new Error('Email provider quota is unavailable.');
				// Inline tokens cannot enter durable work. Only these bounded workers wait in memory.
				if (quota.retryAfter) await waitForQuota(quota.retryAfter, controller.signal);
				if (expired()) throw new Error('Invitation sending timed out.');
				const token = invitationToken();
				const invitation: Infer<typeof preparedInvitation> = await ctx.runMutation(
					internal.accounts.invitations.prepareDelivery,
					{
						membershipId: args.membershipId,
						email,
						resend: args.resend ?? false,
						inlineDeadline: deadline,
						tokenHash: invitationTokenHash(token)
					}
				);
				if (!invitation) return { email, error: null };
				const url = new URL('/invitation', config.appUrl);
				url.searchParams.set('invitation', token);
				let sent = false;
				let started = false;
				try {
					if (expired()) throw new Error('Invitation sending timed out.');
					started = true;
					const outcome = await sendEmail(
						config,
						{ id: invitation.id, attempt: invitation.generation },
						invitationNotification(invitation, url.href),
						{ recipientEmail: email, cc: [] },
						controller.signal
					);
					sent = outcome.status === 'sent';
				} catch (cause) {
					console.warn('invitation_delivery', {
						id: invitation.id,
						generation: invitation.generation,
						...diagnostics(cause),
						status: failure(cause, started).status
					});
				}
				// Retry only persistence, never the provider request or the raw token.
				for (let attempt = 0; attempt < 3; attempt++) {
					try {
						await ctx.runMutation(internal.accounts.invitations.completeDelivery, {
							id: invitation.id,
							generation: invitation.generation,
							sent
						});
						break;
					} catch (cause) {
						if (attempt === 2) throw cause;
					}
				}
				return {
					email,
					error: sent
						? null
						: 'Invitation delivery could not be confirmed. You can resend it from the team page.'
				};
			} catch (cause) {
				return {
					email,
					error: apiErrorMessage(cause, 'Unable to send invitations.')
				};
			}
		}
		try {
			const results: InvitationDelivery[] = emails.map((email) => ({
				email,
				error: 'Invitation sending timed out. Please try again.'
			}));
			let next = 0;
			await Promise.all(
				Array.from({ length: Math.min(5, emails.length) }, async () => {
					while (!expired() && next < emails.length) {
						const index = next++;
						results[index] = await deliver(emails[index]);
					}
				})
			);
			return results;
		} finally {
			clearTimeout(timer);
			controller.abort();
		}
	}
});

async function waitForQuota(milliseconds: number, signal: AbortSignal) {
	if (signal.aborted) throw new Error('Invitation sending timed out.');
	await new Promise<void>((resolve, reject) => {
		const abort = () => {
			clearTimeout(timer);
			reject(new Error('Invitation sending timed out.'));
		};
		const timer = setTimeout(() => {
			signal.removeEventListener('abort', abort);
			resolve();
		}, milliseconds);
		signal.addEventListener('abort', abort, { once: true });
	});
}

/** Bounded 15-minute maintenance; acceptance also enforces the deadline atomically. */
export const expire = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		const now = Date.now();
		const budget = cleanupBudget(ctx);
		let changed = 0;
		for await (const invitation of ctx.db
			.query('invitations')
			.withIndex('by_status_and_expiresAt', (q) =>
				q.eq('status', 'pending').lte('expiresAt', now)
			)) {
			if (changed >= 100 || (await budget.exhausted())) {
				await ctx.scheduler.runAfter(0, internal.accounts.invitations.expire, {});
				return null;
			}
			await ctx.db.patch('invitations', invitation._id, {
				status: 'expired',
				deliveryGeneration: invitation.deliveryGeneration + 1
			});
			changed++;
		}
		for await (const invitation of ctx.db
			.query('invitations')
			.withIndex('by_deliveryStatus_and_deliveryStartedAt', (q) =>
				q.eq('deliveryStatus', 'sending').lte('deliveryStartedAt', now - STUCK_SEND_DELAY)
			)) {
			if (changed >= 100 || (await budget.exhausted())) {
				await ctx.scheduler.runAfter(0, internal.accounts.invitations.expire, {});
				return null;
			}
			await ctx.db.patch('invitations', invitation._id, { deliveryStatus: 'failed' });
			changed++;
		}
		return null;
	}
});

// The random email token permits a minimal preview, never membership access.
export const preview = query({
	args: { token: v.string() },
	returns: invitationPreview,
	handler: async (ctx, { token }) => {
		if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return { status: 'unavailable' as const };
		const invitation = await ctx.db
			.query('invitations')
			.withIndex('by_tokenHash', (q) => q.eq('tokenHash', invitationTokenHash(token)))
			.unique();
		if (!invitation) return { status: 'unavailable' as const };
		const company = await availableCompany(ctx, invitation.companyId);
		if (!company) return { status: 'unavailable' as const };
		if (invitation.status !== 'pending') return { status: invitation.status };
		return {
			status: 'available' as const,
			companyName: company.name,
			email: invitation.normalizedEmail,
			expiresAt: invitation.expiresAt
		};
	}
});

export const resolve = query({
	args: { token: v.string() },
	returns: invitationResolution,
	handler: async (ctx, { token }) => {
		if (!/^[A-Za-z0-9_-]{43}$/.test(token))
			return { status: 'unavailable' as const, companyName: null };
		const { identity, profile } = await requireAccount(ctx);
		const invitation = await ctx.db
			.query('invitations')
			.withIndex('by_tokenHash', (q) => q.eq('tokenHash', invitationTokenHash(token)))
			.unique();
		if (!invitation) return { status: 'unavailable' as const, companyName: null };
		if (invitation.normalizedEmail !== emailAddress(identity.email))
			return { status: 'wrong-email' as const, companyName: null };
		const company = await availableCompany(ctx, invitation.companyId);
		if (!company) return { status: 'unavailable' as const, companyName: null };
		const companyName = company.name;
		if (invitation.status === 'revoked') return { status: 'revoked' as const, companyName };
		const membership = await membershipForProfile(ctx, profile._id);
		const sameCompany = membership?.companyId === invitation.companyId;
		if (invitation.status === 'accepted')
			return {
				status: sameCompany ? ('already-member' as const) : ('accepted' as const),
				companyName
			};
		if (invitation.status === 'expired') return { status: 'expired' as const, companyName };
		if (membership)
			return {
				status: sameCompany ? ('already-member' as const) : ('other-company' as const),
				companyName,
				expiresAt: invitation.expiresAt
			};
		return {
			status: 'available' as const,
			invitationId: invitation._id,
			companyName,
			deliveryGeneration: invitation.deliveryGeneration,
			expiresAt: invitation.expiresAt
		};
	}
});
