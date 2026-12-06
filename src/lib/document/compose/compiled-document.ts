import type { SourceBlock } from '../source/source-model';
import { validateDocumentSource } from '../source/validate-source';
import { immutableDocumentSource, type ImmutableDocumentSource } from '../source/immutable-source';

/** Immutable source semantics only. Never owns layout, view intent, or DOM state. */
export class CompiledDocument {
	readonly index;
	readonly validateReference;
	readonly blocks: readonly SourceBlock[];
	readonly source: ImmutableDocumentSource;
	constructor(blocks: readonly SourceBlock[]) {
		this.source = immutableDocumentSource(blocks);
		this.blocks = this.source.blocks;
		const validated = validateDocumentSource(this.blocks);
		this.index = validated.index;
		this.validateReference = validated.validateReference;
	}
}

/** Weak ownership: retained canonical arrays reuse compilation without retaining old prose. */
export class DocumentCompiler {
	readonly #documents = new WeakMap<readonly SourceBlock[], CompiledDocument>();
	#builds = 0;
	get builds() {
		return this.#builds;
	}
	compile(blocks: readonly SourceBlock[]) {
		const source = immutableDocumentSource(blocks);
		const known = this.#documents.get(source.blocks);
		if (known) return known;
		const document = new CompiledDocument(source.blocks);
		this.#documents.set(source.blocks, document);
		this.#builds++;
		return document;
	}
}
