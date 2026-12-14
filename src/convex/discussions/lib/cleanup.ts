import { apiError } from '../../platform/lib/apiErrors';
import { getConvexSize, type Value } from 'convex/values';
import { MAX_STORAGE_DOCUMENT_BYTES } from '../../../lib/document/source/storage-limits';
import type { ConcessionChangeSet } from '../../../lib/discussions/anchors';
import type { SerializedChangeSet } from './cleanupValidators';

const CHANGE_SET_MAX_BYTES = 256 * 1024;
const CHANGE_SET_MAX_ENTRIES = 4096;
// Leave room for job ownership, pending IDs and an opaque continuation cursor.
const CHANGE_SET_PROGRESS_RESERVE = 16 * 1024;

/** Each criterion is an independent invalidation predicate, so chunks preserve their union. */
export function chunkChangeSet(changes: ConcessionChangeSet): SerializedChangeSet[] {
	const empty = (): SerializedChangeSet => ({
		removedConcessions: [],
		textRanges: [],
		insertedAfterBlocks: [],
		insertedBoundaryOrdinals: [],
		splitBreaks: [],
		removedBlocks: [],
		toggledRemovedOrdinals: []
	});
	const chunks: SerializedChangeSet[] = [];
	let chunk = empty();
	const overhead = getConvexSize(chunk);
	let bytes = overhead;
	function add<T extends Value>(values: Iterable<T>, field: (chunk: SerializedChangeSet) => T[]) {
		for (const value of values) {
			const size = getConvexSize(value);
			if (size > MAX_STORAGE_DOCUMENT_BYTES - CHANGE_SET_PROGRESS_RESERVE)
				throw apiError(
					'PAYLOAD_TOO_LARGE',
					'This comment invalidation exceeds supported cleanup storage.'
				);
			if (
				bytes > overhead &&
				(bytes + size > CHANGE_SET_MAX_BYTES || field(chunk).length >= CHANGE_SET_MAX_ENTRIES)
			) {
				chunks.push(chunk);
				chunk = empty();
				bytes = overhead;
			}
			field(chunk).push(value);
			bytes += size;
		}
	}
	add(changes.removedConcessions, (c) => c.removedConcessions);
	add(changes.textRanges, (c) => c.textRanges);
	add(changes.insertedAfterBlocks, (c) => c.insertedAfterBlocks);
	add(changes.insertedBoundaryOrdinals, (c) => c.insertedBoundaryOrdinals);
	add(
		changes.splitBreaks.map(({ position, ordinal }) => ({ position, ordinal })),
		(c) => c.splitBreaks
	);
	add(changes.removedBlocks, (c) => c.removedBlocks);
	add(changes.toggledRemovedOrdinals, (c) => c.toggledRemovedOrdinals);
	if (bytes > overhead) chunks.push(chunk);
	return chunks;
}

export function parseChangeSet(changeSet: SerializedChangeSet): ConcessionChangeSet {
	return {
		removedConcessions: new Set(changeSet.removedConcessions),
		textRanges: changeSet.textRanges,
		insertedAfterBlocks: new Set(changeSet.insertedAfterBlocks),
		insertedBoundaryOrdinals: changeSet.insertedBoundaryOrdinals,
		splitBreaks: changeSet.splitBreaks,
		removedBlocks: new Set(changeSet.removedBlocks),
		toggledRemovedOrdinals: changeSet.toggledRemovedOrdinals
	};
}
