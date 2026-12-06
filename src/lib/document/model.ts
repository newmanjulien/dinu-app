export type { SourceBlock } from './source/source-model';
export type InlineAtom = import('./source/source-model').ReplacementInline;
export type DocumentView = 'effective' | 'redline';
export interface ResolvedRun {
	text: string;
	source?: import('./source/source-model').SourceRange;
	sourceKind?: 'text' | 'reference' | 'number';
	generated?: 'replacement' | 'number' | 'separator' | 'empty-hit-target';
	revision?: 'removed' | 'added';
	/** Visual provenance only; generated text is never source-selectable. */
	visualSource?: import('./source/source-model').SourceTarget;
	/** Discussion address stays invariant between readable redlines and effective text. */
	discussion?: {
		origin: NonNullable<ResolvedRun['generatedOrigin']>;
		offset: number;
		atomic?: true;
	};
	generatedOffset?: number;
	generatedOrigin?: { itemId: string; concessionId: string; changeIndex: number };
	annotations?: import('../playbook/document-overlay').AnnotationMembership[];
}
export type ResolvedBlock =
	| {
			kind: 'paragraph';
			role: import('./source/source-model').ParagraphRole;
			anchor?: string;
			/** Legal depth is independent of the flat presentation role. */
			numberingDepth?: number;
			continueNumbering?: false;
			blockKey: string;
			content: ResolvedRun[];
			/** Exact source-owned boundaries physically hosted after this output block. */
			boundariesAfter?: readonly import('./source/source-index').StructuralBoundary[];
	  }
	| import('./source/source-model').SourceTable;
