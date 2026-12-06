import { v } from 'convex/values';
import { contractCleanupPhase } from '../../contracts/lib/cleanupValidators';

// The company worker and schema share this complete ordered phase list.
export const companyCleanupPhases = [
	'invitations',
	'hubspot',
	'deliveries',
	'pendingUploads',
	'contractJobs',
	'contracts',
	'operationReceipts',
	'exports',
	'templateData',
	'csmBookings',
	'memberships',
	'company'
] as const;

const ownership = {
	generation: v.number(),
	jobId: v.optional(v.id('_scheduled_functions')),
	// Absent only while an account job is held for operator ownership recovery.
	dueAt: v.optional(v.number())
};
export const cleanupJob = v.union(
	v.object({
		...ownership,
		kind: v.literal('contract'),
		companyId: v.id('companies'),
		contractId: v.id('contracts'),
		phase: contractCleanupPhase,
		cursor: v.optional(v.string())
	}),
	v.object({
		...ownership,
		kind: v.literal('company'),
		companyId: v.id('companies'),
		phase: v.union(...companyCleanupPhases.map((phase) => v.literal(phase)))
	}),
	v.object({
		...ownership,
		kind: v.literal('account'),
		tombstoneId: v.id('deletionTombstones'),
		profileId: v.id('profiles'),
		successorCursor: v.union(v.string(), v.null())
	})
);
// INVARIANT: Completed cleanup removes its job, never its identity fence.
export const deletionTombstone = v.object({
	kind: v.union(v.literal('user'), v.literal('company')),
	key: v.string(),
	deletedAt: v.number(),
	recoveryCompanyId: v.optional(v.id('companies'))
});
export function accountDeletionKey(issuer: string, clerkId: string) {
	return JSON.stringify([issuer, clerkId]);
}
