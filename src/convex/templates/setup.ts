import { apiError } from '../platform/lib/apiErrors';
import { sha256 } from '@noble/hashes/sha2.js';
import { v, type Infer } from 'convex/values';
import {
	TEMPLATE_SOURCE_MAX_BLOCKS,
	TEMPLATE_SOURCE_MAX_BYTES,
	DOCX_MAX_BYTES,
	DOCX_PARSER_VERSION
} from '../../lib/document/source/import-limits';
import { sourceBlock } from '../../lib/document/source/source-validators';
import { validateDocumentSource } from '../../lib/document/source/validate-source';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import {
	httpAction,
	internalMutation,
	internalQuery,
	mutation,
	query,
	type QueryCtx
} from '../_generated/server';
import { requirePermission } from '../accounts/lib/auth';
import { templateSourceIntegrity, writeTemplateSourceChunks } from './lib/sourceStorage';
import { CLEANUP_DISCOVERY_PAGE_SIZE, cleanupBudget } from '../platform/lib/cleanup';
import { assertStorageCapacity, documentBytes } from '../platform/lib/storageCapacity';
import { currentPointer } from './lib/pointer';
import { writeValidationFacts } from './lib/validation';
import {
	adoptPendingFile,
	discardPendingFile,
	discardUpload,
	storePendingFile
} from '../platform/lib/storage';
import { bookingReceipt, ownedBooking, setupBooking, setupProgress } from '../csm/lib/bookings';
import { patchCompanySetup, type companySetup } from '../accounts/lib/setup';

import {
	SETUP_INTAKE_MAX_COUNT,
	SETUP_INTAKE_MAX_TEXT_LENGTH
} from '../../lib/templates/setup-intake';
import { DOCX_TYPE, issue, preparation, templateSetupStatus } from './lib/setupValidators';
import {
	uploadErrorMessage as message,
	readUploadBody,
	resolveUploadCors,
	uploadResponse,
	uploadPreflightResponse
} from '../platform/lib/uploadHttp';
import { consumeRateLimit } from '../platform/lib/rateLimits';

const UPLOAD_TTL = 90 * 24 * 60 * 60_000;
/** The company owns this source even when its uploader has left. Never scan upload history. */
export async function currentPendingTemplate(ctx: QueryCtx, company: Doc<'companies'>) {
	const setup = company.setup;
	if (!setup?.pendingTemplateSourceId) return null;
	const source = await ctx.db.get('templateSources', setup.pendingTemplateSourceId);
	if (
		!source ||
		source.companyId !== company._id ||
		source.source !== 'docx' ||
		source.state !== 'pending'
	)
		throw apiError('UNAVAILABLE', 'The pending upload is unavailable. Reload and try again.');
	return source;
}
export const status = query({
	args: { bookingId: v.optional(v.id('csmBookings')) },
	returns: templateSetupStatus,
	handler: async (ctx, { bookingId }): Promise<Infer<typeof templateSetupStatus>> => {
		const owner = await requirePermission(ctx, 'manageTemplate');
		const { company } = owner;
		if (company.templateSourceId)
			return { status: 'released', progress: { state: 'completed' }, receipt: null };
		const [booking, source, explicit] = await Promise.all([
			setupBooking(ctx, company._id),
			currentPendingTemplate(ctx, company),
			bookingId ? ownedBooking(ctx, owner, bookingId) : null
		]);
		const row = bookingId ? explicit : booking;
		const details = {
			progress: setupProgress(booking),
			receipt:
				row?.mode === 'setup' && row.profileId === owner.profile._id ? bookingReceipt(row) : null
		};
		const pending = source ? { filename: source.filename } : null;
		if (booking?.status === 'scheduled' || booking?.status === 'completed') {
			if (pending) return { ...details, status: 'waiting', pending };
			if (company.setup?.setupIntake?.step !== 'complete')
				return {
					...details,
					status: 'intake',
					step: company.setup?.setupIntake?.step === 'negotiation' ? 'negotiation' : 'team'
				};
			return { ...details, status: 'upload' };
		}
		return {
			...details,
			status: 'booking',
			pending
		};
	}
});

function validateCount(value: number | undefined, label: string) {
	if (value === undefined) return;
	if (!Number.isSafeInteger(value) || value < 0 || value > SETUP_INTAKE_MAX_COUNT)
		throw apiError('VALIDATION', `Enter a valid number of ${label}.`);
}

function normalizeOptionalText(value: string | undefined) {
	const trimmed = value?.trim();
	if (!trimmed) return undefined;
	if (trimmed.length > SETUP_INTAKE_MAX_TEXT_LENGTH)
		throw apiError(
			'PAYLOAD_TOO_LARGE',
			`Keep your answer to ${SETUP_INTAKE_MAX_TEXT_LENGTH.toLocaleString('en-US')} characters or fewer.`
		);
	return trimmed;
}

export const saveIntake = mutation({
	args: {
		membershipId: v.id('memberships'),
		step: v.union(v.literal('team'), v.literal('negotiation')),
		repCount: v.optional(v.number()),
		csmCount: v.optional(v.number()),
		acvBuckets: v.optional(v.string()),
		negotiationSystem: v.optional(v.string())
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const { company, profile } = await requirePermission(ctx, 'manageTemplate', args.membershipId);
		const setup = company.setup;
		if (company.templateSourceId || setup?.pendingTemplateSourceId) return null;
		if (setup?.setupIntake?.step === 'complete') return null;
		const booking = await setupBooking(ctx, company._id);
		if (booking?.status !== 'scheduled' && booking?.status !== 'completed')
			throw apiError('PRECONDITION', 'Confirm your setup call before continuing.');

		const now = Date.now();
		const existing = setup?.setupIntake;
		let setupIntake: NonNullable<Infer<typeof companySetup>['setupIntake']>;

		if (args.step === 'team') {
			if (existing?.step === 'negotiation') return null;
			validateCount(args.repCount, 'reps');
			validateCount(args.csmCount, 'CSMs');
			const acvBuckets = normalizeOptionalText(args.acvBuckets);
			setupIntake = {
				step: 'negotiation',
				...(args.repCount !== undefined ? { repCount: args.repCount } : {}),
				...(args.csmCount !== undefined ? { csmCount: args.csmCount } : {}),
				...(acvBuckets !== undefined ? { acvBuckets } : {}),
				updatedAt: now,
				submittedByProfileId: profile._id
			};
		} else {
			if (existing?.step !== 'negotiation')
				throw apiError('PRECONDITION', 'Complete the previous step before continuing.');
			const negotiationSystem = normalizeOptionalText(args.negotiationSystem);
			setupIntake = {
				step: 'complete',
				...(existing.repCount !== undefined ? { repCount: existing.repCount } : {}),
				...(existing.csmCount !== undefined ? { csmCount: existing.csmCount } : {}),
				...(existing.acvBuckets !== undefined ? { acvBuckets: existing.acvBuckets } : {}),
				...(negotiationSystem !== undefined ? { negotiationSystem } : {}),
				updatedAt: now,
				submittedByProfileId: profile._id
			};
		}

		await assertStorageCapacity(ctx, {
			documents: 1,
			bytes: documentBytes({
				...company,
				setup: { ...setup, setupIntake }
			})
		});
		await patchCompanySetup(ctx, company._id, { setupIntake });
		return null;
	}
});

async function uploadCompany(ctx: QueryCtx, membershipId: Id<'memberships'>) {
	const access = await requirePermission(ctx, 'manageTemplate', membershipId);
	const { company, companyId } = access;
	const [booking, pointer, versions, items, active, revisions, receipts] = await Promise.all([
		setupBooking(ctx, company._id),
		currentPointer(ctx, companyId),
		ctx.db
			.query('templateVersions')
			.withIndex('by_companyId', (q) => q.eq('companyId', companyId))
			.take(1),
		ctx.db
			.query('playbookItems')
			.withIndex('by_companyId_and_audience', (q) => q.eq('companyId', companyId))
			.take(1),
		ctx.db
			.query('templateSources')
			.withIndex('by_companyId_and_state', (q) =>
				q.eq('companyId', companyId).eq('state', 'active')
			)
			.first(),
		ctx.db
			.query('playbookItemRevisions')
			.withIndex('by_companyId', (q) => q.eq('companyId', companyId))
			.take(1),
		ctx.db
			.query('operationReceipts')
			.withIndex('by_companyId_and_templateItem_renderKey', (q) =>
				q.eq('companyId', companyId).gte('templateItem.renderKey', '')
			)
			.take(1)
	]);
	if (
		company.templateSourceId ||
		pointer ||
		versions.length ||
		items.length ||
		active ||
		revisions.length ||
		receipts.length
	)
		throw apiError(
			'CONFLICT',
			'This company already has a template source or an import in progress. Its template source cannot be replaced.'
		);
	if (booking?.status !== 'scheduled' && booking?.status !== 'completed')
		throw apiError('PRECONDITION', 'Confirm your setup call before uploading a template.');
	return { access, pending: await currentPendingTemplate(ctx, company) };
}
export const authorize = internalQuery({
	args: { membershipId: v.id('memberships') },
	returns: v.id('companies'),
	handler: async (ctx, { membershipId }) => {
		return (await uploadCompany(ctx, membershipId)).access.companyId;
	}
});
function reusable(
	pending: Awaited<ReturnType<typeof currentPendingTemplate>>,
	uploaderId: Id<'profiles'>,
	fileHash: string,
	now: number
) {
	return pending &&
		pending.uploaderId === uploaderId &&
		pending.fileHash === fileHash &&
		pending.parserVersion === DOCX_PARSER_VERSION &&
		pending.expiresAt > now
		? pending
		: null;
}
// Query-only fast path. Prepare independently rechecks reuse before adopting any bytes.
export const reuse = internalQuery({
	args: { membershipId: v.id('memberships'), fileHash: v.string(), now: v.number() },
	returns: v.union(v.null(), preparation),
	handler: async (ctx, { membershipId, fileHash, now }) => {
		const { access, pending } = await uploadCompany(ctx, membershipId);
		const existing = reusable(pending, access.profile._id, fileHash, now);
		return existing
			? {
					pendingTemplateSourceId: existing._id,
					blockCount: existing.blockCount,
					issues: existing.issues
				}
			: null;
	}
});
// Only the internal Node parser can provide these blocks.
export const prepare = internalMutation({
	args: {
		membershipId: v.id('memberships'),
		originalFileId: v.id('_storage'),
		filename: v.string(),
		fileHash: v.string(),
		blocks: v.array(sourceBlock),
		issues: v.array(issue)
	},
	returns: v.object({ pendingTemplateSourceId: v.id('templateSources') }),
	handler: async (ctx, args) => {
		const { access, pending } = await uploadCompany(ctx, args.membershipId);
		const { index } = validateDocumentSource(args.blocks);
		if (args.blocks.length > TEMPLATE_SOURCE_MAX_BLOCKS)
			throw apiError(
				'VALIDATION',
				'The prepared document failed validation. Select the DOCX again.'
			);
		const integrity = templateSourceIntegrity(args.blocks);
		if (
			integrity.blocksJsonBytes > TEMPLATE_SOURCE_MAX_BYTES ||
			args.issues.length > 600 ||
			args.issues.some(
				(i) =>
					i.severity === 'error' ||
					i.location.length > 1200 ||
					i.message.length > 1200 ||
					(i.context?.length ?? 0) > 1200
			)
		)
			throw apiError(
				'VALIDATION',
				'The prepared document failed validation. Select the DOCX again.'
			);
		const file = await ctx.db.system.get('_storage', args.originalFileId);
		if (
			!file ||
			file.size > DOCX_MAX_BYTES ||
			file.contentType !== DOCX_TYPE ||
			!/^[a-f0-9]{64}$/.test(args.fileHash) ||
			Array.from(
				Uint8Array.from(atob(file.sha256), (c) => c.charCodeAt(0)),
				(byte) => byte.toString(16).padStart(2, '0')
			).join('') !== args.fileHash
		)
			throw apiError('UNAVAILABLE', 'The uploaded Word file is unavailable. Select it again.');
		const now = Date.now();
		const existing = reusable(pending, access.profile._id, args.fileHash, now);
		if (existing && existing.fingerprint !== integrity.fingerprint)
			throw apiError('VALIDATION', 'The prepared document is inconsistent.');
		if (existing) {
			await discardPendingFile(ctx, args.originalFileId, {
				kind: 'company',
				companyId: access.companyId
			});
			return { pendingTemplateSourceId: existing._id };
		}
		await adoptPendingFile(ctx, args.originalFileId, {
			kind: 'company',
			companyId: access.companyId
		});
		const deleting = await ctx.db
			.query('templateSources')
			.withIndex('by_companyId_and_state', (q) =>
				q.eq('companyId', access.companyId).eq('state', 'deleting')
			)
			.take(16);
		if (deleting.length + Number(!!pending) >= 16)
			throw apiError('RATE_LIMITED', 'Too many unfinished uploads. Try again after they expire.');
		const uploadedAt = Date.now();
		const expiresAt = uploadedAt + UPLOAD_TTL;
		const pendingTemplateSource = {
			companyId: access.companyId,
			state: 'pending' as const,
			source: 'docx' as const,
			originalFileId: args.originalFileId,
			filename: args.filename,
			fileHash: args.fileHash,
			...integrity,
			parserVersion: DOCX_PARSER_VERSION,
			uploaderId: access.profile._id,
			uploadedAt,
			issues: args.issues,
			blockCount: args.blocks.length,
			chunkCount: 0,
			chunkReadBytes: 0,
			expiresAt
		};
		await assertStorageCapacity(ctx, {
			documents: 1,
			bytes: documentBytes(pendingTemplateSource)
		});
		const pendingTemplateSourceId = await ctx.db.insert('templateSources', pendingTemplateSource);
		const counters = await writeTemplateSourceChunks(ctx, {
			companyId: access.companyId,
			templateSourceId: pendingTemplateSourceId,
			blocks: args.blocks
		});
		await assertStorageCapacity(ctx, {
			documents: 1,
			bytes: documentBytes({ ...pendingTemplateSource, ...counters })
		});
		await ctx.db.patch('templateSources', pendingTemplateSourceId, counters);
		await writeValidationFacts(ctx, {
			companyId: access.companyId,
			templateSourceId: pendingTemplateSourceId,
			fingerprint: integrity.fingerprint,
			index
		});
		await patchCompanySetup(ctx, access.companyId, { pendingTemplateSourceId });
		if (pending) {
			await ctx.db.patch('templateSources', pending._id, {
				state: 'deleting',
				expiresAt: uploadedAt
			});
			await ctx.scheduler.runAfter(0, internal.templates.setup.expire, {
				templateSourceId: pending._id
			});
		}
		return { pendingTemplateSourceId };
	}
});

const TEMPLATE_UPLOAD_CORS = {
	allowHeaders: 'Authorization, Content-Type, X-Membership-Id, X-Filename'
};

function decodeFilenameHeader(raw: string | null): string | null {
	if (!raw) return null;
	try {
		const decoded = decodeURIComponent(raw);
		return /[\r\n\0]/.test(decoded) ? null : decoded;
	} catch {
		return null;
	}
}

export const upload = httpAction(async (ctx, request) => {
	const cors = resolveUploadCors(request, TEMPLATE_UPLOAD_CORS);
	if (!cors.ok) return cors.response;
	const response = (body: unknown, status = 200, extraHeaders?: Record<string, string>) =>
		uploadResponse(cors.headers, body, status, extraHeaders);
	let originalFileId: Id<'_storage'> | undefined;
	try {
		if (!(await ctx.auth.getUserIdentity())) return response({ error: 'Log in required.' }, 401);
		const rawMembershipId = request.headers.get('X-Membership-Id')?.trim() ?? '';
		const membershipId = (rawMembershipId || null) as Id<'memberships'> | null;
		if (!membershipId) return response({ error: 'Company access is required.' }, 403);
		const filename = decodeFilenameHeader(request.headers.get('X-Filename'));
		let companyId: Id<'companies'>;
		try {
			companyId = await ctx.runQuery(internal.templates.setup.authorize, { membershipId });
		} catch (error) {
			return response(
				{ error: message(error, 'Unable to upload for this company. Reload and try again.') },
				403
			);
		}
		const rate = await consumeRateLimit(ctx, 'templateUpload', companyId);
		if (!rate.ok)
			return response({ error: 'Too many template uploads. Wait a moment and try again.' }, 429, {
				'Retry-After': String(rate.retryAfterSeconds)
			});
		if (
			request.headers.get('content-type')?.split(';')[0].trim() !== DOCX_TYPE ||
			!filename ||
			!/\.docx$/i.test(filename) ||
			filename.length > 255
		)
			return response({ error: 'Choose a .docx Word document.' }, 400);
		if (Number(request.headers.get('content-length')) > DOCX_MAX_BYTES)
			return response({ error: 'Choose a DOCX no larger than 10 MB.' }, 413);
		const reader = request.body?.getReader();
		if (!reader) return response({ error: 'The Word file is empty.' }, 400);
		const hash = sha256.create();
		const body = await readUploadBody(reader, DOCX_MAX_BYTES, (chunk) => hash.update(chunk));
		if (!body) return response({ error: 'Choose a DOCX no larger than 10 MB.' }, 413);
		if (!body.size) return response({ error: 'The Word file is empty.' }, 400);
		const fileHash = Array.from(hash.digest(), (byte) => byte.toString(16).padStart(2, '0')).join(
			''
		);
		try {
			const existing = await ctx.runQuery(internal.templates.setup.reuse, {
				membershipId,
				fileHash,
				now: Date.now()
			});
			if (existing) return response(existing);
		} catch (error) {
			return response({ error: message(error, 'Unable to prepare this upload. Try again.') }, 409);
		}
		originalFileId = await storePendingFile(ctx, new Blob(body.chunks, { type: DOCX_TYPE }), {
			kind: 'company',
			companyId
		});
		try {
			const result = await ctx.runAction(internal.templates.sourceParser.prepare, {
				membershipId,
				originalFileId,
				filename,
				fileHash
			});
			if ('error' in result || result.pendingTemplateSourceId === null)
				await discardUpload(ctx, originalFileId);
			return 'error' in result ? response({ error: result.error }, 400) : response(result);
		} catch (error) {
			await discardUpload(ctx, originalFileId);
			return response({ error: message(error, 'Unable to prepare this upload. Try again.') }, 409);
		}
	} catch (error) {
		if (originalFileId) await discardUpload(ctx, originalFileId);
		console.error('Unable to prepare template source upload.', error);
		return response({ error: 'Unable to upload your template. Try again.' }, 500);
	}
});
export const preflight = httpAction(async (_ctx, request) =>
	uploadPreflightResponse(request, TEMPLATE_UPLOAD_CORS)
);

export const expire = internalMutation({
	args: { templateSourceId: v.id('templateSources') },
	returns: v.null(),
	handler: async (ctx, { templateSourceId }) => {
		const templateSource = await ctx.db.get('templateSources', templateSourceId);
		if (
			!templateSource ||
			templateSource.source !== 'docx' ||
			(templateSource.state !== 'pending' && templateSource.state !== 'deleting') ||
			typeof templateSource.expiresAt !== 'number' ||
			!Number.isFinite(templateSource.expiresAt) ||
			templateSource.expiresAt > Date.now()
		)
			return null;
		const company = await ctx.db.get('companies', templateSource.companyId);
		if (company?.templateSourceId === templateSourceId) return null;
		if (company && company.setup?.pendingTemplateSourceId === templateSourceId)
			await patchCompanySetup(ctx, company._id, { pendingTemplateSourceId: undefined });
		await ctx.db.patch('templateSources', templateSourceId, { state: 'deleting' });
		const { drain } = cleanupBudget(ctx);
		let drained = await drain(
			'templateSourceChunks',
			ctx.db
				.query('templateSourceChunks')
				.withIndex('by_companyId_and_templateSourceId_and_order', (q) =>
					q.eq('companyId', templateSource.companyId).eq('templateSourceId', templateSourceId)
				)
		);
		if (drained)
			drained = await drain(
				'templateSourceValidationChunks',
				ctx.db
					.query('templateSourceValidationChunks')
					.withIndex('by_companyId_and_templateSourceId_and_order', (q) =>
						q.eq('companyId', templateSource.companyId).eq('templateSourceId', templateSourceId)
					)
			);
		if (drained)
			drained = await drain(
				'templateSourceCertificates',
				ctx.db
					.query('templateSourceCertificates')
					.withIndex('by_companyId_and_templateSourceId', (q) =>
						q.eq('companyId', templateSource.companyId).eq('templateSourceId', templateSourceId)
					)
			);
		if (!drained)
			await ctx.scheduler.runAfter(0, internal.templates.setup.expire, { templateSourceId });
		else {
			await ctx.db.delete('templateSources', templateSourceId);
			await ctx.storage.delete(templateSource.originalFileId);
		}
		return null;
	}
});
export const expirePending = internalMutation({
	args: {
		state: v.optional(v.union(v.literal('pending'), v.literal('deleting'))),
		cutoff: v.optional(v.number()),
		cursor: v.optional(v.union(v.string(), v.null()))
	},
	returns: v.null(),
	handler: async (ctx, { state, cutoff: passedCutoff, cursor }) => {
		const cutoff = passedCutoff ?? Date.now();
		if (!state) {
			for (const state of ['pending', 'deleting'] as const) {
				const expired = await ctx.db
					.query('templateSources')
					.withIndex('by_state_and_expiresAt', (q) =>
						q.eq('state', state).gt('expiresAt', 0).lte('expiresAt', cutoff)
					)
					.first();
				if (expired)
					await ctx.scheduler.runAfter(0, internal.templates.setup.expirePending, {
						state,
						cutoff
					});
			}
			return null;
		}
		const result = await ctx.db
			.query('templateSources')
			.withIndex('by_state_and_expiresAt', (q) =>
				q.eq('state', state).gt('expiresAt', 0).lte('expiresAt', cutoff)
			)
			.paginate({
				cursor: cursor ?? null,
				numItems: CLEANUP_DISCOVERY_PAGE_SIZE,
				maximumRowsRead: CLEANUP_DISCOVERY_PAGE_SIZE,
				maximumBytesRead: 2 * 1024 * 1024
			});
		for (const templateSource of result.page)
			if (templateSource.source === 'docx')
				await ctx.scheduler.runAfter(0, internal.templates.setup.expire, {
					templateSourceId: templateSource._id
				});
		if (!result.isDone)
			await ctx.scheduler.runAfter(0, internal.templates.setup.expirePending, {
				state,
				cutoff,
				cursor: result.continueCursor
			});
		return null;
	}
});
