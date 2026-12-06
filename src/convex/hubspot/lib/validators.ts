import { v } from 'convex/values';

export const hubspotDestination = v.object({
	connectionId: v.id('hubspotConnections'),
	accountId: v.string(),
	dealId: v.string(),
	generation: v.number()
});
export const hubspotLink = hubspotDestination.extend({
	availability: v.union(v.literal('available'), v.literal('unavailable'))
});
export const hubspotKind = v.union(
	v.literal('created'),
	v.literal('applied'),
	v.literal('requested'),
	v.literal('approved'),
	v.literal('declined'),
	v.literal('downloaded')
);
export const quoteSettings = v.object({
	enabled: v.boolean(),
	epoch: v.number(),
	installedAt: v.number(),
	installerId: v.id('profiles')
});

// INVARIANT: This version survives uninstall and fences every pending OAuth callback.
export const hubspotLifecycle = v.object({
	version: v.number(),
	removalId: v.optional(v.id('hubspotRemovals'))
});

export const hubspotConnection = v.object({
	companyId: v.id('companies'),
	accountId: v.string(),
	scopes: v.array(v.string()),
	installerId: v.id('profiles'),
	installedAt: v.number(),
	quotes: v.optional(quoteSettings),
	status: v.union(v.literal('connected'), v.literal('reconnect'), v.literal('retiring'))
});
export const hubspotOAuthState = v.object({
	companyId: v.id('companies'),
	membershipId: v.id('memberships'),
	profileId: v.id('profiles'),
	hash: v.string(),
	purpose: v.union(v.literal('base'), v.literal('quotes')),
	quoteEpoch: v.optional(v.number()),
	expectedConnectionId: v.optional(v.id('hubspotConnections')),
	expectedAccountId: v.optional(v.string()),
	generation: v.number(),
	lifecycleVersion: v.number(),
	expiresAt: v.number(),
	claimed: v.boolean()
});
export const hubspotEvent = v.object({
	companyId: v.id('companies'),
	contractId: v.id('contracts'),
	key: v.string(),
	kind: hubspotKind,
	destination: hubspotDestination,
	title: v.string(),
	actor: v.object({ name: v.string(), email: v.string() }),
	occurredAt: v.number(),
	detail: v.string(),
	attemptId: v.optional(v.id('wordExports')),
	status: v.union(
		v.literal('pending'),
		v.literal('working'),
		v.literal('blocked'),
		v.literal('paused'),
		v.literal('uncertain'),
		v.literal('attention'),
		v.literal('retired'),
		v.literal('sent')
	),
	dueAt: v.number(),
	tries: v.number(),
	claim: v.optional(v.string()),
	leaseUntil: v.optional(v.number()),
	dispatch: v.optional(v.union(v.literal('file'), v.literal('note'))),
	dispatchedAt: v.optional(v.number()),
	dispatchId: v.optional(v.string()),
	operatorObservation: v.optional(v.boolean()),
	observation: v.optional(
		v.object({
			dispatchId: v.string(),
			kind: v.union(v.literal('note'), v.literal('file')),
			pass: v.string(),
			page: v.number(),
			after: v.optional(v.string()),
			next: v.optional(v.string()),
			ids: v.array(v.string()),
			position: v.number(),
			unresolved: v.number()
		})
	),
	attachmentUntil: v.optional(v.number()),
	linkUnavailable: v.optional(v.boolean()),
	fileId: v.optional(v.string()),
	noteId: v.optional(v.string()),
	diagnostic: v.optional(v.string()),
	workId: v.optional(v.string()),
	execution: v.optional(v.string())
});

export const hubspotRemovalOutcome = v.union(
	v.literal('pending'),
	v.literal('dispatched'),
	v.literal('confirmed'),
	v.literal('shared'),
	v.literal('attention'),
	v.literal('unknown')
);
// INVARIANT: Uncertain provider DELETE evidence survives tenant erasure without secrets or tenant IDs.
export const hubspotRemoval = v.object({
	companyId: v.optional(v.id('companies')),
	connectionId: v.optional(v.id('hubspotConnections')),
	actorId: v.optional(v.id('profiles')),
	accountId: v.string(),
	createdAt: v.number(),
	done: v.boolean(),
	dueAt: v.optional(v.number()),
	phase: v.union(v.literal('quotes'), v.literal('events'), v.literal('provider')),
	cursor: v.union(v.string(), v.null()),
	finishedAt: v.optional(v.number()),
	provider: hubspotRemovalOutcome,
	blocking: v.boolean(),
	detached: v.boolean(),
	dispatchedAt: v.optional(v.number()),
	deleteStartedAt: v.optional(v.number()),
	settledAt: v.optional(v.number()),
	diagnostic: v.optional(v.string()),
	workId: v.optional(v.string())
});
