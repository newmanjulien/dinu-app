// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuyerDownload, type DownloadDocument } from '../../../src/lib/buyer/state/download.svelte';
import { composeExport } from '../../../src/lib/document/export/content';
import { downloadWord } from '../../../src/lib/document/export/download';
import { DOCX_MIME, generateWord } from '../../../src/lib/document/export/word';
import { elements, readDocx, textContent } from '../../backend/exports/docx';
import { deferred } from '../../support/transport';

vi.mock('../../../src/lib/document/export/download', () => ({ downloadWord: vi.fn() }));

afterEach(() => {
	vi.restoreAllMocks();
	vi.mocked(downloadWord).mockClear();
});

function doc(overrides?: Partial<DownloadDocument>): DownloadDocument {
	return {
		displayIdentity: 'a'.repeat(64),
		title: 'Café',
		blocks: [
			{
				kind: 'paragraph',
				blockKey: 'b1',
				order: 0,
				role: 'body',
				content: [{ kind: 'text', sourceKey: 't1', text: 'Synthetic contract.' }]
			}
		],
		appliedOverlays: [],
		concessions: {},
		...overrides
	};
}

function fixture() {
	const state = {
		allowed: true,
		foreground: true,
		connected: true,
		displayed: doc() as DownloadDocument | undefined
	};
	const generate = vi.fn(generateWord);
	const loaded = deferred<{ composeExport: typeof composeExport; generateWord: typeof generateWord }>();
	const loadExporter = vi.fn(() => loaded.promise);
	return {
		state,
		generate,
		loaded,
		loadExporter,
		download: new BuyerDownload(state, loadExporter)
	};
}

describe('buyer download ownership', () => {
	it('generates a real DOCX locally once and triggers download with the contract filename', async () => {
		const f = fixture();
		const pending = f.download.start();
		await f.download.start();
		expect(f.loadExporter).toHaveBeenCalledTimes(1);
		f.loaded.resolve({ composeExport, generateWord: f.generate });
		await pending;
		expect(f.generate).toHaveBeenCalledTimes(1);
		expect(downloadWord).toHaveBeenCalledTimes(1);
		const [blob, filename] = vi.mocked(downloadWord).mock.calls[0];
		expect(filename).toBe('Café - Contract.docx');
		expect(blob.type).toBe(DOCX_MIME);
		const bytes = new Uint8Array(
			await new Promise<ArrayBuffer>((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = () => resolve(reader.result as ArrayBuffer);
				reader.onerror = () => reject(reader.error);
				reader.readAsArrayBuffer(blob);
			})
		);
		const parts = await readDocx(bytes);
		expect(elements(parts['word/document.xml'], 'w:t').map(textContent)).toEqual([
			'Synthetic contract.'
		]);
		f.download.destroy();
	});

	it.each([
		'new display',
		'background',
		'disconnected',
		'permission lost',
		'destroyed',
		'reset'
	] as const)('ignores a completed export after %s', async (change) => {
		const f = fixture();
		const pending = f.download.start();
		if (change === 'new display') f.state.displayed = doc({ displayIdentity: 'b'.repeat(64) });
		if (change === 'background') f.state.foreground = false;
		if (change === 'disconnected') f.state.connected = false;
		if (change === 'permission lost') f.state.allowed = false;
		if (change === 'destroyed') f.download.destroy();
		if (change === 'reset') f.download.reset();
		f.loaded.resolve({ composeExport, generateWord: f.generate });
		await pending;
		expect(f.generate).not.toHaveBeenCalled();
		expect(downloadWord).not.toHaveBeenCalled();
		f.download.destroy();
	});

	it('reports generation failures and allows a fresh retry', async () => {
		const f = fixture();
		const pending = f.download.start();
		f.loaded.reject(new Error('boom'));
		await pending;
		expect(f.download.error).toContain('couldn’t download');
		expect(downloadWord).not.toHaveBeenCalled();
		f.loadExporter.mockResolvedValueOnce({ composeExport, generateWord: f.generate });
		await f.download.start();
		expect(downloadWord).toHaveBeenCalledWith(expect.any(Blob), 'Café - Contract.docx');
		expect(f.download.error).toBeNull();
		f.download.destroy();
	});
});
