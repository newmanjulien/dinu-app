import { v } from 'convex/values';
import { VALIDATION_CODEC_VERSION } from '../../lib/document/source/validation-codec';
import { validateDocumentSource } from '../../lib/document/source/validate-source';
import { internal } from '../_generated/api';
import { internalMutation } from '../_generated/server';
import { requireCompany } from '../accounts/lib/auth';
import { assertStorageCapacity, documentBytes } from '../platform/lib/storageCapacity';
import { currentPointer } from './lib/pointer';
import { readTemplateSource } from './lib/sourceStorage';
import {
	readValidationCertificate,
	validationCertified,
	writeValidationFacts
} from './lib/validation';
import { authoringReadCapacity, templateReadCapacity } from './lib/versionPolicy';

/** Bounded recovery sweep for active current versions whose initial certification job was missed. */
export const recover = internalMutation({
	args: { cursor: v.optional(v.string()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		const page = await ctx.db
			.query('templateVersions')
			.withIndex('by_validation_format', (q) => q.eq('validation.format', 0))
			.paginate({
				cursor: args.cursor ?? null,
				numItems: 25,
				maximumRowsRead: 25,
				maximumBytesRead: 1024 * 1024
			});
		for (const version of page.page) {
			const pointer = await currentPointer(ctx, version.companyId);
			if (pointer?.versionId !== version._id) continue;
			await ctx.scheduler.runAfter(0, internal.templates.authoringValidation.certify, {
				companyId: version.companyId,
				versionId: version._id
			});
		}
		if (!page.isDone)
			await ctx.scheduler.runAfter(0, internal.templates.authoringValidation.recover, {
				cursor: page.continueCursor
			});
		return null;
	}
});

/** One-time source persistence is separate from the native source/import write budget. */
export const certify = internalMutation({
	args: { companyId: v.id('companies'), versionId: v.id('templateVersions') },
	returns: v.null(),
	handler: async (ctx, { companyId, versionId }) => {
		const company = await requireCompany(ctx, companyId),
			pointer = await currentPointer(ctx, companyId);
		if (pointer?.versionId !== versionId || !company.templateSourceId) return null;
		const version = await ctx.db.get('templateVersions', versionId),
			templateSource = await ctx.db.get('templateSources', company.templateSourceId);
		if (
			!version ||
			!templateSource ||
			version.companyId !== companyId ||
			templateSource.companyId !== companyId ||
			version.templateSourceId !== templateSource._id ||
			templateSource.state !== 'active'
		)
			return null;
		let certificate = await readValidationCertificate(ctx, companyId, templateSource._id);
		if (validationCertified(templateSource, certificate, version)) return null;
		// Only the canonical bulk writer supplies this full-source/body audit proof.
		if (
			version.validation.format !== 0 ||
			version.validation.fingerprint !== templateSource.fingerprint
		)
			return null;
		if (!validationCertified(templateSource, certificate)) {
			const source = await readTemplateSource(ctx, templateSource._id, companyId, templateSource, {
				verifyFingerprint: true
			});
			certificate = await writeValidationFacts(ctx, {
				companyId,
				templateSourceId: templateSource._id,
				fingerprint: templateSource.fingerprint,
				index: validateDocumentSource(source.blocks).index
			});
		}
		authoringReadCapacity(version, templateSource, certificate);
		templateReadCapacity(version, templateSource);
		const validation = {
			format: VALIDATION_CODEC_VERSION,
			fingerprint: templateSource.fingerprint
		} as const;
		const next = { ...version, validation };
		await assertStorageCapacity(ctx, { documents: 1, bytes: documentBytes(next) });
		await ctx.db.patch('templateVersions', versionId, { validation });
		return null;
	}
});
