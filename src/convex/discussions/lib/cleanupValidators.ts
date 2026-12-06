import { v, type Infer } from 'convex/values';

const serializedChangeSet = v.object({
	removedConcessions: v.array(v.string()),
	textRanges: v.array(v.object({ start: v.number(), end: v.number() })),
	insertedAfterBlocks: v.array(v.string()),
	insertedBoundaryOrdinals: v.array(v.number()),
	splitBreaks: v.array(v.object({ position: v.number(), ordinal: v.number() })),
	removedBlocks: v.array(v.string()),
	toggledRemovedOrdinals: v.array(v.number())
});
export type SerializedChangeSet = Infer<typeof serializedChangeSet>;

export const discussionCleanupJob = v.object({
	companyId: v.id('companies'),
	contractId: v.id('contracts'),
	invalidation: v.optional(
		v.object({
			maxContentRevision: v.number(),
			changeSet: serializedChangeSet,
			cursor: v.union(v.string(), v.null()),
			done: v.boolean()
		})
	),
	threadIds: v.array(v.id('discussionThreads')),
	generation: v.number(),
	jobId: v.optional(v.id('_scheduled_functions')),
	dueAt: v.number()
});
