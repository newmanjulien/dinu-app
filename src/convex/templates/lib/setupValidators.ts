import { v } from 'convex/values';
import { bookingProgress, bookingView } from '../../csm/lib/bookingValidators';
export const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const issue = v.object({
	severity: v.union(v.literal('warning'), v.literal('error')),
	location: v.string(),
	message: v.string(),
	context: v.optional(v.string())
});
export const preparation = v.object({
	pendingTemplateSourceId: v.union(v.id('templateSources'), v.null()),
	blockCount: v.number(),
	issues: v.array(issue)
});

export const pendingTemplateMetadata = v.object({
	pendingTemplateSourceId: v.id('templateSources'),
	filename: v.string(),
	uploadedAt: v.number(),
	expiresAt: v.number(),
	issues: v.array(issue)
});
export const setupIntakeStep = v.union(v.literal('negotiation'), v.literal('complete'));
export const storedSetupIntake = v.object({
	step: setupIntakeStep,
	repCount: v.optional(v.number()),
	csmCount: v.optional(v.number()),
	acvBuckets: v.optional(v.string()),
	negotiationSystem: v.optional(v.string()),
	updatedAt: v.number(),
	submittedByProfileId: v.id('profiles')
});
const customerPendingTemplate = v.object({ filename: v.string() });
const bookingDetails = { progress: bookingProgress, receipt: v.union(bookingView, v.null()) };
export const templateSetupStatus = v.union(
	v.object({ ...bookingDetails, status: v.literal('released') }),
	v.object({
		...bookingDetails,
		status: v.literal('intake'),
		step: v.union(v.literal('team'), v.literal('negotiation'))
	}),
	v.object({ ...bookingDetails, status: v.literal('upload') }),
	v.object({ ...bookingDetails, status: v.literal('waiting'), pending: customerPendingTemplate }),
	v.object({
		...bookingDetails,
		status: v.literal('booking'),
		pending: v.union(customerPendingTemplate, v.null())
	})
);
