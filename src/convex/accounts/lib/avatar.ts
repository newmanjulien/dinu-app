export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
export const AVATAR_ERROR = 'Choose an image of 2 MB or less (JPEG, PNG, WebP, GIF or AVIF).';

/** The stored MIME type comes from bytes, never the client's filename or Content-Type. */
export function avatarContentType(bytes: Uint8Array) {
	const matches = (offset: number, signature: readonly number[]) =>
		signature.every((byte, i) => bytes[offset + i] === byte);
	const text = (offset: number, value: string) =>
		matches(
			offset,
			Array.from(value, (c) => c.charCodeAt(0))
		);
	if (bytes.length >= 3 && matches(0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
	if (matches(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
	if (bytes.length >= 12 && text(0, 'RIFF') && text(8, 'WEBP')) return 'image/webp';
	if (text(0, 'GIF87a') || text(0, 'GIF89a')) return 'image/gif';
	if (bytes.length >= 16 && text(4, 'ftyp')) {
		const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
		if (size >= 16 && size <= bytes.length && size % 4 === 0) {
			if (text(8, 'avif') || text(8, 'avis')) return 'image/avif';
			// Skip the minor version at offset 12; AVIF may appear among compatible brands.
			for (let offset = 16; offset < size; offset += 4)
				if (text(offset, 'avif') || text(offset, 'avis')) return 'image/avif';
		}
	}
	return null;
}
