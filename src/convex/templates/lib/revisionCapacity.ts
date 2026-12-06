import type { HistoricalItem } from '../../playbook/lib/itemRevisions';
import { snapshotItem } from '../../playbook/lib/itemRevisions';

const encoder = new TextEncoder();

/** Exact historical JSON contribution, independent of mutable markers and replay metadata. */
export function revisionJsonBytes(item: HistoricalItem) {
	return encoder.encode(JSON.stringify(snapshotItem(item))).byteLength;
}

/** Source contributes its own brackets; retain the rest of the empty snapshot envelope. */
const SNAPSHOT_ENVELOPE_BYTES = encoder.encode('{"blocks":[],"items":[]}').byteLength - 2;
export function snapshotJsonBytes(
	blocksJsonBytes: number,
	revisionBytes: number,
	itemCount: number
) {
	return blocksJsonBytes + revisionBytes + Math.max(0, itemCount - 1) + SNAPSHOT_ENVELOPE_BYTES;
}

// The current model's smallest numeric pattern costs 17 native bytes / 11 JSON bytes.
// JSON escaping only increases this witness. Separately reserve fixed native wrappers:
// revision ID/time and a mutable owner, or head IDs/time and two 200-unit replay strings
// (at most 600 UTF-8 bytes each). Packed geometry is bounded by the business JSON.
export function revisionReadBytes(revisionBytes: number, itemCount: number) {
	return Math.ceil((revisionBytes * 17) / 11) + itemCount * 128;
}
export function headReadBytes(revisionBytes: number, itemCount: number) {
	return Math.ceil((revisionBytes * 17) / 11) + itemCount * 1536;
}
