import { apiError } from '../../platform/lib/apiErrors';
import { v, type Infer } from 'convex/values';
import { vWorkId } from '@convex-dev/workpool';
import { normalizedEmailAddress } from '../../../lib/utils/email-address';

export function emailAddress(input: string) {
	const email = normalizedEmailAddress(input);
	if (email === null) throw apiError('VALIDATION', 'Enter a valid email address.');
	return email;
}

const outcomeDetails = v.object({ error: v.optional(v.string()) });
export const emailOutcome = v.union(
	outcomeDetails.extend({
		status: v.union(v.literal('sent'), v.literal('uncertain'), v.literal('skipped'))
	}),
	outcomeDetails.extend({ status: v.literal('failed'), retryable: v.optional(v.boolean()) })
);
export type EmailOutcome = Infer<typeof emailOutcome>;
export const emailAttempt = v.object({ id: v.id('emailDeliveries'), attempt: v.number() });
export const emailRecipients = v.object({ recipientEmail: v.string(), cc: v.array(v.string()) });

export const approvalEmailEvent = v.object({
	kind: v.literal('approval'),
	contractId: v.id('contracts'),
	generation: v.number(),
	title: v.string(),
	pendingCount: v.number(),
	reviewedCount: v.number(),
	notRequiredCount: v.number()
});

export const decisionEmailEvent = v.object({
	kind: v.literal('decision'),
	contractId: v.id('contracts'),
	generation: v.number(),
	title: v.string(),
	reviewerId: v.id('profiles'),
	approvedCount: v.number(),
	rejectedCount: v.number()
});

export const emailEvent = v.union(approvalEmailEvent, decisionEmailEvent);
export type EmailEvent = Infer<typeof emailEvent>;
export const emailDispatch = emailAttempt.extend({ execution: v.string() });
export const emailSendGate = v.union(
	v.object({ status: v.literal('ready'), event: emailEvent, recipients: emailRecipients }),
	v.object({ status: v.literal('deferred') }),
	v.null()
);
export const emailWorkResult = v.union(
	emailOutcome,
	v.object({ status: v.literal('deferred') }),
	v.null()
);

const dispatching = emailRecipients.extend({ kind: v.literal('dispatching') });
const terminalState = outcomeDetails.extend({
	completedAt: v.number(),
	dispatch: v.optional(dispatching)
});

export const emailState = v.union(
	v.object({
		kind: v.literal('sending'),
		dispatch: v.union(v.object({ kind: v.literal('pending') }), dispatching)
	}),
	terminalState.extend({
		kind: v.union(v.literal('sent'), v.literal('skipped'))
	}),
	terminalState.extend({ kind: v.literal('failed'), retryable: v.boolean() }),
	// Eligibility permits an explicit approval retry after its cooldown. It does
	// not prove non-delivery and must never authorize automatic replay.
	terminalState.extend({ kind: v.literal('uncertain'), retryEligible: v.boolean() })
);

export const emailDelivery = v.object({
	companyId: v.id('companies'),
	contractId: v.id('contracts'),
	event: emailEvent,
	attempt: v.number(),
	state: emailState,
	dueAt: v.optional(v.number()),
	execution: v.object({
		token: v.string(),
		workId: v.optional(vWorkId),
		quotaReadyAt: v.optional(v.number())
	})
});
