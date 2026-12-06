import { templateAudience, templateItem } from '../lib/playbook/validators';
import { VALIDATION_CODEC_VERSION } from '../lib/document/source/validation-codec';
import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';
import { sourceBlock } from '../lib/document/source/source-validators';
import { storedTemplateSource } from './templates/lib/sourceValidators';
import { companySetup } from './accounts/lib/setup';
import { storedContract, contractBuyerRefresh } from './contracts/lib/validators';
import { companyDeletionHold } from './accounts/lib/deletionValidators';
import { cleanupJob, deletionTombstone } from './platform/lib/cleanupValidators';
import { emailDelivery } from './email/lib/validators';
import { storedInvitation } from './accounts/lib/invitationValidators';
import {
	hubspotLink,
	hubspotConnection,
	hubspotOAuthState,
	hubspotEvent,
	hubspotRemoval,
	hubspotLifecycle
} from './hubspot/lib/validators';
import { role } from './accounts/lib/permissions';
import { helpPreferences } from './accounts/lib/views';
import { legacyHelpPreferences } from './accounts/lib/preferences';
import { operationReceipt } from './platform/lib/operationReceiptValidators';
import { storedWordExport } from './exports/lib/validators';
import { quotePush } from './hubspot/lib/quoteValidators';
import { buyerLink } from './buyer/lib/validators';
import { storedThread, storedMessage } from './discussions/lib/validators';
import { discussionCleanupJob } from './discussions/lib/cleanupValidators';
import { activityOpening, activityReceipt } from './buyer/lib/activityValidators';
import { storedBooking } from './csm/lib/bookingValidators';
import { storedAvailabilityCache } from './csm/lib/availability';
import { storedTemplateItem } from './playbook/lib/validators';
import { pendingUploadOwner } from './platform/lib/storage';

/** Domain map: docs/data-model.md. Child company IDs support authorization and bounded cleanup. */
export default defineSchema({
	// HubSpot integration lifecycle and provider work.
	hubspotQuotePushes: defineTable(quotePush)
		.index('by_companyId', ['companyId'])
		.index('by_contractId', ['contractId'])
		.index('by_contractId_and_state', ['contractId', 'state'])
		.index('by_canonicalKey_and_state', ['canonicalKey', 'state'])
		.index('by_destination_connectionId', ['destination.connectionId'])
		.index('by_state_and_dueAt', ['state', 'dueAt'])
		.index('by_payloadExpiresAt', ['payloadExpiresAt']),
	hubspotCredentials: defineTable({
		companyId: v.id('companies'),
		connectionId: v.id('hubspotConnections'),
		generation: v.number(),
		accessToken: v.string(),
		refreshToken: v.string(),
		expiresAt: v.number(),
		refreshClaim: v.optional(v.string()),
		refreshUntil: v.optional(v.number())
	})
		.index('by_connectionId', ['connectionId'])
		.index('by_companyId', ['companyId']),
	hubspotConnections: defineTable(hubspotConnection)
		.index('by_companyId', ['companyId'])
		.index('by_accountId_and_status', ['accountId', 'status']),
	hubspotRemovals: defineTable(hubspotRemoval)
		.index('by_companyId', ['companyId'])
		.index('by_connectionId', ['connectionId'])
		.index('by_accountId_and_blocking', ['accountId', 'blocking'])
		.index('by_dueAt', ['dueAt']),
	hubspotOAuthStates: defineTable(hubspotOAuthState)
		.index('by_hash', ['hash'])
		.index('by_expiresAt', ['expiresAt'])
		.index('by_companyId', ['companyId']),
	hubspotEvents: defineTable(hubspotEvent)
		.index('by_attemptId', ['attemptId'])
		.index('by_companyId', ['companyId'])
		.index('by_destination_connectionId', ['destination.connectionId'])
		.index('by_key', ['key'])
		.index('by_status_and_dueAt', ['status', 'dueAt']),
	// INVARIANT: Creation retries cannot resurrect deleted entities. Template-item fences live
	// for the company lifetime; other receipts expire after 24h, including after contract deletion.
	operationReceipts: defineTable(operationReceipt)
		.index('by_key', ['key'])
		.index('by_companyId', ['companyId'])
		.index('by_companyId_and_templateItem_renderKey', ['companyId', 'templateItem.renderKey'])
		.index('by_expiresAt', ['expiresAt']),
	wordExports: defineTable(storedWordExport)
		.index('by_contractId', ['contractId'])
		.index('by_companyId', ['companyId'])
		.index('by_key', ['key'])
		.index('by_expiresAt', ['expiresAt']),

	// Accounts and companies
	profiles: defineTable({
		deletedAt: v.optional(v.number()),
		identity: v.string(),
		issuer: v.string(),
		clerkId: v.string(),
		email: v.string(),
		name: v.string(),
		avatarId: v.optional(v.id('_storage'))
	})
		.index('by_identity', ['identity'])
		.index('by_email', ['email'])
		.index('by_issuer_and_clerkId', ['issuer', 'clerkId']),
	// INVARIANT: Personal preferences follow the profile and stay out of shared account reads.
	userPreferences: defineTable({
		profileId: v.id('profiles'),
		// TEMPORARY(help-preferences-rename): narrow to `helpPreferences` after the migration.
		helpPreferences: v.union(helpPreferences, legacyHelpPreferences),
		supportWidgetCollapsed: v.boolean()
	}).index('by_profileId', ['profileId']),
	// A missing owner permits operator recovery; a missing templateSource means setup is incomplete.
	companies: defineTable({
		hubspot: v.optional(hubspotLifecycle),
		ownerProfileId: v.optional(v.id('profiles')),
		approvalEmail: v.optional(v.string()),
		name: v.string(),
		avatarId: v.optional(v.id('_storage')),
		templateSourceId: v.optional(v.id('templateSources')),
		hasRepInstructions: v.boolean(),
		setup: v.optional(companySetup),
		deletion: v.optional(companyDeletionHold)
	})
		.index('by_ownerProfileId', ['ownerProfileId'])
		.index('by_deletion_issuer_and_deletion_clerkId', ['deletion.issuer', 'deletion.clerkId'])
		.index('by_deletion_status_and_deletion_requestedAt', [
			'deletion.status',
			'deletion.requestedAt'
		]),
	// One membership per profile, enforced by the indexed transactional join. Role belongs here.
	memberships: defineTable({
		profileId: v.id('profiles'),
		companyId: v.id('companies'),
		role,
		setupCompletedAt: v.optional(v.number())
	})
		.index('by_profileId', ['profileId'])
		.index('by_companyId', ['companyId']),
	// INVARIANT: Setup is company-scoped; support is profile-scoped. Active lookups include status.
	csmBookings: defineTable(storedBooking)
		.index('by_companyId_and_mode_and_status', ['companyId', 'mode', 'status'])
		.index('by_profileId_and_mode_and_status', ['profileId', 'mode', 'status'])
		.index('by_companyId_and_mode', ['companyId', 'mode'])
		.index('by_calUid', ['calUid'])
		.index('by_operationId', ['operationId'])
		.index('by_profileId', ['profileId']),
	// INVARIANT: One UTC calendar cache; generation-fenced refreshes never publish after lease loss.
	calAvailabilityCache: defineTable(storedAvailabilityCache).index('by_key', ['key']),
	// INVARIANT: Raw invitation tokens never enter durable work; expiry is materialized, not queried from time.
	invitations: defineTable(storedInvitation)
		.index('by_normalizedEmail_and_status_and_expiresAt', [
			'normalizedEmail',
			'status',
			'expiresAt'
		])
		.index('by_status_and_expiresAt', ['status', 'expiresAt'])
		.index('by_deliveryStatus_and_deliveryStartedAt', ['deliveryStatus', 'deliveryStartedAt'])
		.index('by_companyId_and_status', ['companyId', 'status'])
		.index('by_companyId_and_normalizedEmail_and_status', [
			'companyId',
			'normalizedEmail',
			'status'
		])
		.index('by_tokenHash', ['tokenHash']),

	// Template authoring and captured history
	templateSources: defineTable(storedTemplateSource)
		.index('by_companyId_and_state', ['companyId', 'state'])
		.index('by_state_and_expiresAt', ['state', 'expiresAt']),
	templateSourceChunks: defineTable({
		companyId: v.id('companies'),
		templateSourceId: v.id('templateSources'),
		order: v.number(),
		firstBlock: v.number(),
		blocks: v.array(sourceBlock)
	}).index('by_companyId_and_templateSourceId_and_order', [
		'companyId',
		'templateSourceId',
		'order'
	]),
	templateSourceCertificates: defineTable({
		companyId: v.id('companies'),
		templateSourceId: v.id('templateSources'),
		format: v.number(),
		fingerprint: v.string(),
		chunkCount: v.number(),
		chunkIds: v.array(v.id('templateSourceValidationChunks')),
		dataBytes: v.number(),
		readBytes: v.number()
	}).index('by_companyId_and_templateSourceId', ['companyId', 'templateSourceId']),
	templateSourceValidationChunks: defineTable({
		companyId: v.id('companies'),
		templateSourceId: v.id('templateSources'),
		order: v.number(),
		data: v.bytes()
	}).index('by_companyId_and_templateSourceId_and_order', [
		'companyId',
		'templateSourceId',
		'order'
	]),
	playbookItems: defineTable(storedTemplateItem).index('by_companyId_and_audience', [
		'companyId',
		'audience'
	]),
	// Historical item IDs remain valid after the live item is deleted.
	playbookItemRevisions: defineTable({
		companyId: v.id('companies'),
		itemCreatedAt: v.number(),
		contentRevision: v.number(),
		body: templateItem,
		// A mutable template version owns these revisions until a contract freezes it.
		mutableVersionId: v.optional(v.id('templateVersions'))
	}).index('by_companyId', ['companyId']),
	templateVersions: defineTable({
		companyId: v.id('companies'),
		templateSourceId: v.id('templateSources'),
		items: v.array(
			v.object({
				itemId: v.id('playbookItems'),
				revisionId: v.id('playbookItemRevisions'),
				audience: templateAudience
			})
		),
		// First contract capture freezes this version permanently, even if the contract is deleted.
		mutability: v.union(v.literal('mutable'), v.literal('frozen')),
		updatedAt: v.number(),
		// Derived admission accounting, maintained atomically when saving the version.
		blockCount: v.number(),
		itemCount: v.number(),
		// Exact sum of UTF-8 JSON historical item projections, without array punctuation.
		revisionBytes: v.number(),
		authoringGeneration: v.number(),
		structuralGeneration: v.number(),
		validation: v.object({
			format: v.union(v.literal(0), v.literal(VALIDATION_CODEC_VERSION)),
			fingerprint: v.string()
		})
	})
		.index('by_companyId', ['companyId'])
		.index('by_validation_format', ['validation.format']),

	// One pointer per company, enforced by the template version writer.
	currentTemplate: defineTable({
		companyId: v.id('companies'),
		versionId: v.id('templateVersions')
	}).index('by_companyId', ['companyId']),
	// Permanent buyer link with auto-synced approved-concessions view.
	buyerLinks: defineTable(buyerLink)
		.index('by_token', ['token'])
		.index('by_contractId', ['contractId']),
	buyerActivityOpenings: defineTable(activityOpening)
		.index('by_contractId_and_openingId', ['contractId', 'openingId'])
		.index('by_contractId_and_visitId_and_expiresAt', ['contractId', 'visitId', 'expiresAt'])
		.index('by_contractId_and_visitorKey_and_profileId_and_acceptedAt', [
			'contractId',
			'visitorKey',
			'profileId',
			'acceptedAt'
		])
		.index('by_contractId_and_profileId_and_acceptedAt', ['contractId', 'profileId', 'acceptedAt'])
		.index('by_profileId', ['profileId'])
		.index('by_expiresAt', ['expiresAt']),
	buyerActivityReceipts: defineTable(activityReceipt)
		.index('by_contractId_and_eventId', ['contractId', 'eventId'])
		.index('by_openingId_and_itemId', ['openingId', 'itemId'])
		.index('by_expiresAt', ['expiresAt']),
	// INVARIANT: Counter writes never invalidate cards or saved intent; retain zero counts until erasure.
	contractCounters: defineTable({
		companyId: v.id('companies'),
		contractId: v.id('contracts'),
		nextVisitorNumber: v.number(),
		threads: v.number(),
		messages: v.number(),
		bytes: v.number()
	}).index('by_contractId', ['contractId']),
	discussionThreads: defineTable(storedThread)
		.index('by_contractId', ['contractId'])
		.index('by_contractId_and_contentRevision', ['contractId', 'contentRevision'])
		.index('by_contractId_and_hasUnread', ['contractId', 'hasUnread']),
	discussionMessages: defineTable(storedMessage)
		.index('by_threadId_and_reply', ['threadId', 'reply'])
		.index('by_contractId', ['contractId']),
	// INVARIANT: Budget exhaustion retains scan/message progress independently of scheduler success.
	discussionCleanupJobs: defineTable(discussionCleanupJob)
		.index('by_contractId', ['contractId'])
		.index('by_dueAt', ['dueAt']),

	// Contracts
	contracts: defineTable(storedContract)
		.index('by_companyId', ['companyId'])
		.index('by_companyId_and_hubspot_connectionId_and_hubspot_dealId', [
			'companyId',
			'hubspot.connectionId',
			'hubspot.dealId'
		]),
	contractBuyerRefreshes: defineTable(contractBuyerRefresh).index('by_contractId', ['contractId']),
	// INVARIANT: Separate ~300 B cards avoid full concessions/review reads and buyer-comment vs. rep-save OCC.
	// Approval requests/completion and Quote commits write no cards; unread flips never write contracts.
	// Buyer-name refreshes do not change cards, preserving contracts.home subscriptions.
	contractDirectory: defineTable({
		contractId: v.id('contracts'),
		templateVersionId: v.id('templateVersions'),
		companyId: v.id('companies'),
		creatorId: v.id('profiles'),
		hubspot: v.optional(hubspotLink),
		title: v.string(),
		savedAt: v.number(),
		createdAt: v.number(),
		hasUnreadComment: v.boolean(),
		buyerLinkToken: v.optional(v.string()),
		buyerLinkCreatorId: v.optional(v.id('profiles'))
	})
		.index('by_contractId', ['contractId'])
		.index('by_companyId_and_creatorId_and_createdAt', ['companyId', 'creatorId', 'createdAt'])
		.index('by_companyId_and_buyerLinkCreatorId', ['companyId', 'buyerLinkCreatorId'])
		.index('by_companyId_and_hasUnreadComment_and_savedAt_and_createdAt', [
			'companyId',
			'hasUnreadComment',
			'savedAt',
			'createdAt'
		])
		.searchIndex('search_title', {
			searchField: 'title',
			filterFields: ['companyId']
		}),

	// INVARIANT: Contract-only mail; work/attempt fences prevent callback replay, uncertainty never auto-resends.
	emailDeliveries: defineTable(emailDelivery)
		.index('by_companyId', ['companyId'])
		.index('by_contractId', ['contractId'])
		.index('by_state_kind_and_dueAt', ['state.kind', 'dueAt']),

	// Account and storage maintenance
	// INVARIANT: Active deletion work is durable, generation fenced and independently recoverable.
	cleanupJobs: defineTable(cleanupJob)
		.index('by_contractId', ['contractId'])
		.index('by_companyId_and_kind', ['companyId', 'kind'])
		.index('by_tombstoneId', ['tombstoneId'])
		.index('by_dueAt', ['dueAt']),
	deletionTombstones: defineTable(deletionTombstone)
		.index('by_kind_and_key', ['kind', 'key'])
		.index('by_recoveryCompanyId', ['recoveryCompanyId']),
	// INVARIANT: Commit consumes the claim atomically; adopted files have one lifecycle owner.
	pendingUploads: defineTable({
		fileId: v.id('_storage'),
		expiresAt: v.number(),
		owner: pendingUploadOwner
	})
		.index('by_fileId', ['fileId'])
		.index('by_expiresAt', ['expiresAt'])
		.index('by_owner_companyId', ['owner.companyId'])
		.index('by_owner_profileId', ['owner.profileId'])
});
