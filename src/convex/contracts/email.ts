import type { Infer } from 'convex/values';
import { internalAction } from '../_generated/server';
import { internal } from '../_generated/api';
import { emailDispatch, emailWorkResult, emailSendGate } from '../email/lib/validators';
import { configuration, send as sendEmail, failure, diagnostics } from '../email/lib/loops';
import { contractNotification } from '../email/lib/notifications';

export const send = internalAction({
	args: emailDispatch.fields,
	returns: emailWorkResult,
	handler: async (ctx, args): Promise<Infer<typeof emailWorkResult>> => {
		// A failed/ambiguous claim leaves no authority to POST; completion resolves the attempt.
		const claim: Infer<typeof emailSendGate> = await ctx.runMutation(
			internal.email.deliveries.claimForDispatch,
			args
		);
		if (!claim || claim.status === 'deferred') return claim;
		let started = false;
		try {
			const config = configuration(claim.event.kind);
			const mail = contractNotification(config.appUrl, claim.event);
			started = true;
			const outcome = await sendEmail(config, args, mail, claim.recipients);
			console.info('email_delivery', {
				id: args.id,
				attempt: args.attempt,
				status: outcome.status
			});
			return outcome;
		} catch (cause) {
			const outcome = failure(cause, started);
			console.warn('email_delivery', {
				id: args.id,
				attempt: args.attempt,
				status: outcome.status,
				...diagnostics(cause)
			});
			return outcome;
		}
	}
});
