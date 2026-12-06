/** Read bounded UTF-8 without replacing invalid bytes or stripping a signed byte-order mark. */
export async function readTextBody(
	reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>,
	maxBytes: number
) {
	const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
	let size = 0;
	let text = '';
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			size += chunk.value.byteLength;
			if (size > maxBytes) {
				await reader.cancel().catch(() => {});
				return null;
			}
			text += decoder.decode(chunk.value, { stream: true });
		}
		return text + decoder.decode();
	} catch (error) {
		await reader.cancel().catch(() => {});
		throw error;
	} finally {
		reader.releaseLock();
	}
}
