import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { apiError } from '../platform/lib/apiErrors';
import { type Infer } from 'convex/values';
import { action } from '../_generated/server';
import { internal } from '../_generated/api';
import { contractName } from '../../lib/contracts/filename';
import { composeExport } from '../../lib/document/export/content';
import { toAppliedOverlayItems } from '../../lib/playbook/document-overlay';
import { DOCX_MIME, generateWordBytes } from '../../lib/document/export/word';
import { wordExportRequest } from './lib/validators';
import { wordExportResult } from '../contracts/lib/savedValidators';
import { preflightDeal } from '../hubspot/lib/dealHealth';
import { requireRateLimit } from '../platform/lib/rateLimits';
import { discardUpload, storePendingFile } from '../platform/lib/storage';

export const generate = action({
	args: wordExportRequest.fields,
	returns: wordExportResult,
	handler: async (ctx, args): Promise<Infer<typeof wordExportResult>> => {
		const prepared = await ctx.runQuery(internal.exports.contracts.prepare, args);
		if (prepared.kind === 'existing') {
			if (prepared.downloadExpiresAt <= Date.now())
				throw apiError('CONFLICT', 'This download attempt expired. Start a new download.');
			return { url: prepared.url, filename: prepared.filename };
		}
		await requireRateLimit(
			ctx,
			'wordExportSeller',
			prepared.companyId,
			'Too many Word downloads. Wait a moment and try again.'
		);
		await preflightDeal(
			ctx,
			{ membershipId: args.membershipId, contractId: args.contractId },
			prepared.destination
		);

		const items = toAppliedOverlayItems(prepared.appliedOverlays);
		const bytes = generateWordBytes(
			composeExport({
				blocks: prepared.blocks,
				items,
				concessions: prepared.concessions
			}),
			contractName(prepared.title)
		);
		const fileId = await storePendingFile(ctx, new Blob([bytes], { type: DOCX_MIME }), {
			kind: 'company',
			companyId: prepared.companyId
		});
		try {
			return await ctx.runMutation(internal.exports.contracts.commit, {
				...args,
				fileId,
				size: bytes.byteLength,
				sha256: bytesToHex(sha256(bytes)),
				expectedTemplateVersionId: prepared.templateVersionId,
				expectedStateRevision: prepared.stateRevision,
				expectedTitle: prepared.title,
				expectedDestination: prepared.destination
			});
		} catch (error) {
			await discardUpload(ctx, fileId);
			throw error;
		}
	}
});
