import type { SourceIndex } from '../../../lib/document/source/source-index';
import {
	certifyValidationFacts,
	decodeValidationFacts,
	VALIDATION_CODEC_VERSION
} from '../../../lib/document/source/validation-codec';
import { validateReferenceFacts } from '../../../lib/document/source/validation-source';
import type { Doc, Id } from '../../_generated/dataModel';
import { type MutationCtx, type QueryCtx } from '../../_generated/server';
import { assertStorageCapacity, documentBytes } from '../../platform/lib/storageCapacity';
import { templateRejected } from './capacity';

const CHUNK_BYTES = 768 * 1024;
export function readValidationCertificate(
	ctx: QueryCtx,
	companyId: Id<'companies'>,
	templateSourceId: Id<'templateSources'>
) {
	return ctx.db
		.query('templateSourceCertificates')
		.withIndex('by_companyId_and_templateSourceId', (q) =>
			q.eq('companyId', companyId).eq('templateSourceId', templateSourceId)
		)
		.unique();
}
/** Bulk acceptance only. Certified once against the fully validated source. */
export async function writeValidationFacts(
	ctx: MutationCtx,
	args: {
		companyId: Id<'companies'>;
		templateSourceId: Id<'templateSources'>;
		fingerprint: string;
		index: SourceIndex;
	}
) {
	const data = certifyValidationFacts(args.index);
	const chunks = Math.ceil(data.byteLength / CHUNK_BYTES);
	const templateSource = await ctx.db.get('templateSources', args.templateSourceId);
	if (
		!templateSource ||
		templateSource.companyId !== args.companyId ||
		templateSource.state === 'deleting' ||
		templateSource.fingerprint !== args.fingerprint ||
		templateSource.blockCount !== args.index.orderedBlocks.length
	)
		throw templateRejected('Source validation storage is unavailable.');
	const existing = await readValidationCertificate(ctx, args.companyId, args.templateSourceId);
	const old = existing?.chunkIds ?? [];
	const chunkIds: Id<'templateSourceValidationChunks'>[] = [];
	let readBytes = 0;
	for (let order = 0; order < chunks; order++) {
		const row = {
			companyId: args.companyId,
			templateSourceId: args.templateSourceId,
			order,
			data: data.slice(order * CHUNK_BYTES, (order + 1) * CHUNK_BYTES)
		};
		await assertStorageCapacity(ctx, {
			documents: 1,
			bytes: documentBytes(row),
			queries: 1,
			readDocuments: 1
		});
		let id: Id<'templateSourceValidationChunks'>;
		if (old[order]) {
			id = old[order];
			await ctx.db.replace('templateSourceValidationChunks', id, row);
		} else id = await ctx.db.insert('templateSourceValidationChunks', row);
		chunkIds.push(id);
		readBytes += documentBytes({ ...row, _id: id, _creationTime: 0 });
	}
	for (const row of old.slice(chunks)) {
		await assertStorageCapacity(ctx, { documents: 1 });
		await ctx.db.delete('templateSourceValidationChunks', row);
	}
	const certificate = {
		companyId: args.companyId,
		templateSourceId: args.templateSourceId,
		format: VALIDATION_CODEC_VERSION,
		fingerprint: args.fingerprint,
		chunkCount: chunks,
		chunkIds,
		dataBytes: data.byteLength,
		readBytes
	};
	await assertStorageCapacity(ctx, { documents: 1, bytes: documentBytes(certificate) });
	if (existing) {
		await ctx.db.replace('templateSourceCertificates', existing._id, certificate);
		return { ...certificate, _id: existing._id, _creationTime: existing._creationTime };
	}
	const id = await ctx.db.insert('templateSourceCertificates', certificate);
	return { ...certificate, _id: id, _creationTime: 0 };
}

export function validationCertified(
	templateSource: Doc<'templateSources'>,
	facts: Doc<'templateSourceCertificates'> | null,
	version?: Doc<'templateVersions'>
) {
	return Boolean(
		facts &&
		facts.companyId === templateSource.companyId &&
		facts.templateSourceId === templateSource._id &&
		facts.format === VALIDATION_CODEC_VERSION &&
		facts.fingerprint === templateSource.fingerprint &&
		Number.isSafeInteger(facts.chunkCount) &&
		facts.chunkCount > 0 &&
		facts.chunkCount <= 4096 &&
		facts.chunkIds.length === facts.chunkCount &&
		Number.isSafeInteger(facts.dataBytes) &&
		facts.dataBytes > 0 &&
		Number.isSafeInteger(facts.readBytes) &&
		facts.readBytes > 0 &&
		(!version ||
			(version.validation.format === VALIDATION_CODEC_VERSION &&
				version.validation.fingerprint === templateSource.fingerprint &&
				Number.isSafeInteger(version.revisionBytes) &&
				version.revisionBytes >= 0))
	);
}

/** No source prose, canonical serialization or hashing occurs on ordinary saves. */
export async function readValidationFacts(
	ctx: QueryCtx,
	templateSource: Doc<'templateSources'>,
	certificate: Doc<'templateSourceCertificates'>
) {
	if (!validationCertified(templateSource, certificate))
		throw templateRejected('The template source needs authoring certification.');
	const rows = await ctx.db
		.query('templateSourceValidationChunks')
		.withIndex('by_companyId_and_templateSourceId_and_order', (q) =>
			q.eq('companyId', templateSource.companyId).eq('templateSourceId', templateSource._id)
		)
		.take(certificate.chunkCount + 1);
	const bytes = new Uint8Array(certificate.dataBytes);
	let cursor = 0;
	for (const [order, row] of rows.entries()) {
		if (
			row.order !== order ||
			row._id !== certificate.chunkIds[order] ||
			row.templateSourceId !== templateSource._id ||
			row.companyId !== templateSource.companyId ||
			cursor + row.data.byteLength > bytes.length
		)
			throw templateRejected('Source validation storage is incomplete.');
		bytes.set(new Uint8Array(row.data), cursor);
		cursor += row.data.byteLength;
	}
	if (rows.length !== certificate.chunkCount || cursor !== bytes.length)
		throw templateRejected('Source validation storage is incomplete.');
	const decoded = decodeValidationFacts(bytes.buffer);
	if (decoded.index.orderedBlocks.length !== templateSource.blockCount)
		throw templateRejected('Source validation storage is incomplete.');
	return {
		index: decoded.index,
		validateReference: (ref: Parameters<typeof validateReferenceFacts>[1]) =>
			validateReferenceFacts(decoded.references, ref)
	};
}
