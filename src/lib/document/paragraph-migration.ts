import type { SourceBlock, SourceTable } from './source/source-model';

type Paragraph = Extract<SourceBlock, { kind: 'paragraph' }>;
export type PriorBlock =
	| SourceTable
	| (Omit<Paragraph, 'kind' | 'role'> & {
			kind: 'paragraph' | 'heading';
			role?: Paragraph['role'];
			level?: number;
	  });

/** Migration boundary only. Ordinary readers accept the canonical paragraph model. */
export function normalizeParagraphBlocks(blocks: readonly PriorBlock[]): SourceBlock[] {
	return blocks.map((block) => {
		if (block.kind === 'table') return block;
		const { level: _level, ...source } = block;
		return {
			...source,
			kind: 'paragraph',
			role: block.role ?? (block.kind === 'heading' ? 'heading' : 'body'),
			...(block.kind === 'heading' && block.numbering
				? { numbering: { ...block.numbering, continueSequence: false as const } }
				: {})
		};
	});
}
