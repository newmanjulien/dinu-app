import { getFunctionName } from 'convex/server';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation } from '../_generated/server';
import { recoveryRows, recoveryStates } from '../email/deliveries';
import { hubspotConfigured } from '../hubspot/lib/config';
import { DELETING_RECOVERY_DELAY } from '../accounts/lib/deletionPolicy';

/** Safety net for missed jobs. Due-row writes own normal scheduling. */
export const sweep = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		const now = Date.now();
		const probes = [
			// Local discovery is independent of the daily full-account audit. Only stale
			// pre-Clerk holds request a bounded provider check; all other pumps are mutations.
			{
				rows: ctx.db
					.query('companies')
					.withIndex('by_deletion_status_and_deletion_requestedAt', (q) =>
						q
							.eq('deletion.status', 'deleting')
							.lte('deletion.requestedAt', now - DELETING_RECOVERY_DELAY)
					),
				fn: internal.accounts.clerk.reconcileCompanies
			},
			{
				rows: ctx.db
					.query('cleanupJobs')
					.withIndex('by_dueAt', (q) => q.gte('dueAt', 0).lte('dueAt', now)),
				fn: internal.platform.cleanup.resume
			},
			{
				rows: ctx.db
					.query('deletionTombstones')
					.withIndex('by_recoveryCompanyId', (q) => q.gt('recoveryCompanyId', undefined)),
				fn: internal.platform.cleanup.resumeHeld
			},
			{
				rows: ctx.db
					.query('discussionCleanupJobs')
					.withIndex('by_dueAt', (q) => q.lte('dueAt', now)),
				fn: internal.discussions.invalidation.resume
			},
			{
				rows: ctx.db
					.query('templateVersions')
					.withIndex('by_validation_format', (q) => q.eq('validation.format', 0)),
				fn: internal.templates.authoringValidation.recover
			},
			{
				rows: ctx.db
					.query('hubspotRemovals')
					.withIndex('by_dueAt', (q) => q.gte('dueAt', 0).lte('dueAt', now)),
				fn: internal.hubspot.uninstall.resume
			},
			...(['queued', 'dispatched', 'verifying'] as const).map((state) => ({
				rows: ctx.db
					.query('hubspotQuotePushes')
					.withIndex('by_state_and_dueAt', (q) =>
						q.eq('state', state).gt('dueAt', 0).lte('dueAt', now)
					),
				fn: internal.hubspot.quotes.pump
			})),
			...(hubspotConfigured()
				? (['pending', 'uncertain', 'working', 'blocked'] as const).map((status) => ({
						rows: ctx.db
							.query('hubspotEvents')
							.withIndex('by_status_and_dueAt', (q) => q.eq('status', status).lte('dueAt', now)),
						fn: internal.hubspot.delivery.pump
					}))
				: [])
		];
		for (const state of recoveryStates) {
			try {
				if (await recoveryRows(ctx, state, now).first())
					await ctx.scheduler.runAfter(0, internal.email.deliveries.resume, { state });
			} catch (error) {
				console.error('Unable to discover due email recovery work', state, error);
			}
		}
		const scheduled = new Set<string>();
		for (const { rows, fn } of probes) {
			const name = getFunctionName(fn);
			if (scheduled.has(name)) continue;
			try {
				if (await rows.first()) {
					await ctx.scheduler.runAfter(0, fn, {});
					scheduled.add(name);
				}
			} catch (error) {
				console.error('Unable to discover due recovery work', name, error);
			}
		}
		return null;
	}
});
