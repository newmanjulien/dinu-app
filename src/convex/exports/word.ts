'use node';

import { createHash } from 'node:crypto';
import { ConvexError, v, type Infer } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import { action, internalAction } from '../_generated/server';
import { internal } from '../_generated/api';
import { contractName } from '../../lib/contracts/filename';
import { composeExport } from '../../lib/server/docx/export/content';
import { toAppliedOverlayItems } from '../../lib/playbook/document-overlay';
import { generateWord } from '../../lib/server/docx/word';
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
				throw new ConvexError('This download attempt expired. Start a new download.');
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
			{ membershipId: args.membershipId, contractId: args.id },
			prepared.destination
		);

		const items = toAppliedOverlayItems(prepared.appliedOverlays);
		const blob = await generateWord(
			composeExport({
				blocks: prepared.blocks,
				items,
				concessions: prepared.concessions
			}),
			contractName(prepared.title)
		);
		const bytes = await blob.arrayBuffer();
		const fileId = await storePendingFile(ctx, blob, {
			kind: 'company',
			companyId: prepared.companyId
		});
		try {
			return await ctx.runMutation(internal.exports.contracts.commit, {
				...args,
				fileId,
				size: bytes.byteLength,
				sha256: createHash('sha256').update(new Uint8Array(bytes)).digest('hex'),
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

export const generateBuyer = internalAction({
	args: { token: v.string(), displayIdentity: v.string() },
	returns: v.object({ fileId: v.id('_storage'), filename: v.string() }),
	handler: async (ctx, args): Promise<{ fileId: Id<'_storage'>; filename: string }> => {
		const snapshot = await ctx.runQuery(internal.buyer.links.downloadSnapshot, args);
		const blocks =
			snapshot.kind === 'ready'
				? snapshot.blocks
				: await ctx.runQuery(internal.buyer.links.downloadBlocks, {
						token: args.token,
						templateVersionId: snapshot.templateVersionId
					});
		const title = contractName(snapshot.title);
		const items = toAppliedOverlayItems(snapshot.appliedOverlays);
		const blob = await generateWord(
			composeExport({
				blocks,
				items,
				concessions: snapshot.concessions
			}),
			title
		);
		const fileId = await storePendingFile(ctx, blob, {
			kind: 'company',
			companyId: snapshot.companyId
		});
		try {
			await ctx.runQuery(internal.buyer.links.authorizeDownload, args);
			return { fileId, filename: `${title}.docx` };
		} catch (error) {
			await discardUpload(ctx, fileId);
			throw error;
		}
	}
});
