export const HIGHLIGHT_THEME = {
	instruction: {
		priority: 0,
		rectClass:
			'fill-highlight-instruction data-[trigger-state=hover]:fill-highlight-instruction-hover data-[trigger-state=selected]:fill-highlight-instruction-selected',
		bgClass: 'bg-highlight-instruction'
	},
	explanation: {
		priority: 0,
		rectClass:
			'fill-highlight-explanation data-[trigger-state=hover]:fill-highlight-explanation-hover data-[trigger-state=selected]:fill-highlight-explanation-selected',
		bgClass: 'bg-highlight-explanation'
	},
	comment: {
		priority: 1,
		rectClass:
			'fill-highlight-comment data-[trigger-state=hover]:fill-highlight-comment-hover data-[trigger-state=selected]:fill-highlight-comment-selected',
		bgClass: 'bg-highlight-comment'
	},
	'revision-added': {
		priority: 2,
		rectClass: 'fill-highlight-revision-added'
	},
	'revision-removed': {
		priority: 2,
		rectClass: 'fill-highlight-revision-removed'
	},
	'search-match': {
		priority: 3,
		rectClass: 'fill-highlight-search-match'
	},
	'search-active': {
		priority: 4,
		rectClass: 'fill-highlight-search-active'
	},
	'authoring-selection': {
		priority: 5,
		rectClass: 'fill-highlight-selection',
		bgClass: 'bg-highlight-selection'
	},
	'native-selection': {
		priority: 6,
		rectClass: 'fill-highlight-selection'
	}
} as const;

export type HighlightKind = keyof typeof HIGHLIGHT_THEME;
export type AttachmentHighlightKind = 'instruction' | 'explanation';
export function isAttachmentHighlightKind(kind: HighlightKind): kind is AttachmentHighlightKind {
	return kind === 'instruction' || kind === 'explanation';
}
