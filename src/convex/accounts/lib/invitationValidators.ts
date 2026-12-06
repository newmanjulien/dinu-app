import { v, type Infer } from 'convex/values';

const invitationFields = v.object({
	companyId: v.id('companies'),
	normalizedEmail: v.string(),
	inviterProfileId: v.id('profiles'),
	tokenHash: v.string(),
	expiresAt: v.number(),
	// Inline sends and maintenance update only their matching generation.
	deliveryStatus: v.union(v.literal('sending'), v.literal('sent'), v.literal('failed')),
	deliveryGeneration: v.number(),
	deliveryStartedAt: v.number()
});
export const storedInvitation = v.union(
	invitationFields.extend({
		status: v.union(v.literal('pending'), v.literal('revoked'), v.literal('expired'))
	}),
	invitationFields.extend({
		status: v.literal('accepted'),
		acceptedByProfileId: v.id('profiles'),
		acceptedAt: v.number()
	})
);

export const invitationDelivery = v.object({
	email: v.string(),
	error: v.union(v.string(), v.null())
});
export type InvitationDelivery = Infer<typeof invitationDelivery>;

export const invitationPreview = v.union(
	v.object({
		status: v.literal('available'),
		companyName: v.string(),
		email: v.string(),
		expiresAt: v.number()
	}),
	v.object({
		status: v.union(
			v.literal('accepted'),
			v.literal('revoked'),
			v.literal('expired'),
			v.literal('unavailable')
		)
	})
);
export type InvitationPreview = Infer<typeof invitationPreview>;

export const invitationResolution = v.union(
	v.object({
		status: v.literal('available'),
		invitationId: v.id('invitations'),
		companyName: v.string(),
		deliveryGeneration: v.number(),
		expiresAt: v.number()
	}),
	v.object({
		status: v.union(v.literal('already-member'), v.literal('other-company')),
		companyName: v.string(),
		expiresAt: v.optional(v.number())
	}),
	v.object({
		status: v.union(
			v.literal('wrong-email'),
			v.literal('accepted'),
			v.literal('revoked'),
			v.literal('expired'),
			v.literal('unavailable')
		),
		companyName: v.union(v.string(), v.null())
	})
);
export type InvitationResolution = Infer<typeof invitationResolution>;
