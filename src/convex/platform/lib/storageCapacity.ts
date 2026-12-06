import { getDocumentSize, type Value } from 'convex/values';
import { MAX_STORAGE_DOCUMENT_BYTES } from '../../../lib/document/source/storage-limits';
import type { MutationCtx } from '../../_generated/server';
import { templateRejected } from '../../templates/lib/capacity';
const RESERVE_BYTES = 65_536;

export function documentBytes(document: Record<string, Value | undefined>) {
	const bytes = getDocumentSize(
		Object.fromEntries(
			Object.entries(document).filter((entry): entry is [string, Value] => entry[1] !== undefined)
		)
	);
	if (bytes > MAX_STORAGE_DOCUMENT_BYTES)
		throw templateRejected('A template storage document exceeds supported size.');
	return bytes;
}
/** Each write group checks what remains after all preceding caller work. */
export async function assertStorageCapacity(
	ctx: MutationCtx,
	work: {
		documents?: number;
		bytes?: number;
		queries?: number;
		readDocuments?: number;
		readBytes?: number;
	}
) {
	const metrics = await ctx.meta.getTransactionMetrics();
	if (
		metrics.documentsWritten.remaining < (work.documents ?? 0) + 2 ||
		metrics.bytesWritten.remaining < (work.bytes ?? 0) + RESERVE_BYTES ||
		metrics.databaseQueries.remaining < (work.queries ?? 0) ||
		metrics.documentsRead.remaining < (work.readDocuments ?? 0) ||
		metrics.bytesRead.remaining < (work.readBytes ?? 0) + RESERVE_BYTES
	)
		throw templateRejected(
			'Template snapshot exceeds transaction capacity. Reduce the template size.'
		);
}
