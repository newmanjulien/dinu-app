/** UTF-8 JSON size for plain storage data, independent of native structured-clone overhead. */
export function jsonUtf8Bytes(value: unknown, known?: ReadonlyMap<object, number>): number {
	if (typeof value === 'string') {
		let bytes = 2;
		for (let i = 0; i < value.length; i++) {
			const c = value.charCodeAt(i);
			if (c === 34 || c === 92) bytes += 2;
			else if (c < 32) bytes += [8, 9, 10, 12, 13].includes(c) ? 2 : 6;
			else if (c < 128) bytes++;
			else if (c < 2048) bytes += 2;
			else if (
				c >= 0xd800 &&
				c <= 0xdbff &&
				value.charCodeAt(i + 1) >= 0xdc00 &&
				value.charCodeAt(i + 1) <= 0xdfff
			) {
				bytes += 4;
				i++;
			} else bytes += c >= 0xd800 && c <= 0xdfff ? 6 : 3;
		}
		return bytes;
	}
	if (value === null) return 4;
	if (typeof value === 'boolean') return value ? 4 : 5;
	if (typeof value === 'number') return Number.isFinite(value) ? String(value).length : 4;
	if (typeof value !== 'object') throw new TypeError('Storage requires plain JSON data.');
	const prototype = Object.getPrototypeOf(value);
	if (
		(!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) ||
		typeof (value as { toJSON?: unknown }).toJSON === 'function'
	)
		throw new TypeError('Storage requires plain JSON data.');
	const size = known?.get(value);
	if (size !== undefined) return size;
	if (Array.isArray(value)) {
		let bytes = 2 + Math.max(0, value.length - 1);
		for (let i = 0; i < value.length; i++)
			bytes += omitted(value[i]) ? 4 : jsonUtf8Bytes(value[i], known);
		return bytes;
	}
	const entries = Object.entries(value).filter(([, entry]) => !omitted(entry));
	return (
		2 +
		Math.max(0, entries.length - 1) +
		entries.reduce(
			(sum, [key, entry]) => sum + jsonUtf8Bytes(key) + 1 + jsonUtf8Bytes(entry, known),
			0
		)
	);
}

const omitted = (value: unknown) =>
	value === undefined || typeof value === 'function' || typeof value === 'symbol';

export const STORAGE_BYTE_FORMAT = 'json-utf8-v1';

/** Include the bytes field itself without repeatedly walking the immutable payload. */
function includeByteField(bytesWithZero: number): number {
	const base = bytesWithZero - 1;
	let bytes = bytesWithZero;
	for (;;) {
		const next = base + String(bytes).length;
		if (next === bytes) return bytes;
		bytes = next;
	}
}

export function storageRecordBytes(value: object, known?: ReadonlyMap<object, number>): number {
	return includeByteField(jsonUtf8Bytes({ ...value, bytes: 0 }, known));
}

/** A validated record's timestamp is the only changed JSON field besides its byte counter. */
export function retimeStorageRecord<T extends { bytes: number; usedAt: number }>(
	value: T,
	usedAt: number
): T {
	const bytesWithZero =
		value.bytes -
		String(value.bytes).length +
		1 -
		String(value.usedAt).length +
		String(usedAt).length;
	return { ...value, usedAt, bytes: includeByteField(bytesWithZero) };
}
