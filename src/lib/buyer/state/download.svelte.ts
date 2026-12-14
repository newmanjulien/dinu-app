import { contractName } from '$lib/contracts/filename';
import { downloadWord } from '$lib/document/export/download';
import type { SourceBlock } from '$lib/document/source/source-model';
import { toAppliedOverlayItems } from '$lib/playbook/document-overlay';
import type { ConcessionSelection } from '$lib/playbook/model';

type AppliedOverlay = Parameters<typeof toAppliedOverlayItems>[0][number];
type WordExporter = {
	composeExport: typeof import('$lib/document/export/content').composeExport;
	generateWord: typeof import('$lib/document/export/word').generateWord;
};

const loadWordExporter = async (): Promise<WordExporter> => {
	const [{ composeExport }, { generateWord }] = await Promise.all([
		import('$lib/document/export/content'),
		import('$lib/document/export/word')
	]);
	return { composeExport, generateWord };
};

export type DownloadDocument = {
	readonly displayIdentity: string;
	readonly title: string;
	readonly blocks: readonly SourceBlock[];
	readonly appliedOverlays: readonly AppliedOverlay[];
	readonly concessions: ConcessionSelection;
};

type DownloadState = {
	readonly allowed: boolean;
	readonly foreground: boolean;
	readonly connected: boolean;
	readonly displayed?: DownloadDocument;
};

/** Local Word export belongs to the attached route, independently of its viewer. */
export class BuyerDownload {
	error = $state<string | null>(null);
	private pending = $state.raw<symbol>();
	private alive = true;

	constructor(
		private state: DownloadState,
		private loadExporter: () => Promise<WordExporter> = loadWordExporter
	) {}

	get reason() {
		return this.pending
			? 'Preparing Word document…'
			: !this.state.connected
				? 'Reconnect to download.'
				: !this.state.allowed || !this.state.displayed
					? 'Downloading is unavailable. You can still review the contract.'
					: null;
	}

	private owns(attempt: symbol) {
		return this.alive && this.state.allowed && this.state.foreground && this.pending === attempt;
	}

	async start() {
		if (!this.alive || !this.state.foreground || this.reason) return;
		const displayed = this.state.displayed;
		if (!displayed) return;
		const attempt = (this.pending = Symbol('buyer-download'));
		this.error = null;
		try {
			const { composeExport, generateWord } = await this.loadExporter();
			if (
				!this.owns(attempt) ||
				!this.state.connected ||
				this.state.displayed?.displayIdentity !== displayed.displayIdentity
			)
				return;
			const title = contractName(displayed.title);
			const items = toAppliedOverlayItems(displayed.appliedOverlays);
			const blob = generateWord(
				composeExport({
					blocks: displayed.blocks,
					items,
					concessions: displayed.concessions
				}),
				title
			);
			downloadWord(blob, `${title}.docx`);
		} catch {
			if (this.owns(attempt)) this.error = 'We couldn’t download the displayed contract. Try again.';
		} finally {
			if (this.pending === attempt) this.pending = undefined;
		}
	}

	reset() {
		this.pending = undefined;
		this.error = null;
	}

	destroy() {
		this.alive = false;
		this.reset();
	}
}
