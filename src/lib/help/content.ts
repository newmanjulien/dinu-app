import type { HighlightKind } from '$lib/document/highlights/theme';

export type TemplateHelpVariant = 'template' | 'buyer-template';
export type WorkspaceHelpVariant = 'contract' | 'contract-comments' | TemplateHelpVariant;
export type BuyerLinkHelpVariant = 'buyer-link-buyer';
export type HelpVariant = WorkspaceHelpVariant | BuyerLinkHelpVariant;

export type HelpHighlightKind = Extract<
	HighlightKind,
	'instruction' | 'explanation' | 'comment' | 'authoring-selection'
>;

export type HelpContent = {
	title: string;
	intro: string;
	steps: {
		title: string;
		description: string;
		adminNote?: string;
		highlight?: { text: string; kind: HelpHighlightKind };
	}[];
};

export const helpContent = {
	'buyer-link-buyer': {
		title: 'How to review this contract',
		intro:
			'Clay sent you this contract. It has annotations and you can also exchange comments with Julien',
		steps: [
			{
				title: 'Understand a clause',
				highlight: { text: 'Green clauses have annotations.', kind: 'explanation' },
				description:
					'Green clauses have annotations. Select one to understand the business logic behind the clause.'
			},
			{
				title: 'Ask questions',
				highlight: { text: 'Add comments by highlighting a clause', kind: 'comment' },
				description:
					'Add comments by highlighting a clause so you can easily ask questions or flag concerns.'
			},
			{
				title: 'Get answers',
				description: 'Julien at Clay will see your comments and answer.'
			}
		]
	},
	'contract-comments': {
		title: 'How comments work',
		intro: 'Exchange comments with your buyer directly on this contract.',
		steps: [
			{
				title: 'Leave a comment',
				highlight: { text: 'Highlight a clause', kind: 'comment' },
				description: 'Highlight a clause to leave a comment for the buyer.'
			},
			{
				title: 'Buyers answer',
				description: 'Buyers can see your comments, answer and leave their own comments.'
			}
		]
	},
	contract: {
		title: 'How Dinu works',
		intro: 'Dinu helps you understand, negotiate and close sales contracts.',
		steps: [
			{
				title: 'Open a clause',
				highlight: { text: 'Blue clauses have instructions.', kind: 'instruction' },
				description:
					'Blue clauses have instructions. Select one to read the instructions for that clause.'
			},
			{
				title: 'Understand the clause',
				description:
					'Clauses are explained in plain English and include tips for negotiating with buyers.'
			},
			{
				title: 'Negotiate safely',
				description: 'Automatically apply concessions to the clauses you can negotiate.',
				adminNote: 'Concessions are automatically approved because you’re an admin.'
			}
		]
	},
	'buyer-template': {
		title: 'Add and edit buyer explanations',
		intro: 'Help buyers understand your contract with explanations written just for them.',
		steps: [
			{
				title: 'Select template wording',
				description: 'Select the text you want to explain to buyers.'
			},
			{
				title: 'Write an explanation',
				highlight: { text: 'Green clauses have explanations.', kind: 'explanation' },
				description:
					'Choose Add explanation, write your explanation, then Save. Green clauses have explanations. Select one to edit it.'
			}
		]
	},
	template: {
		title: 'Add and edit instructions',
		intro: 'Add summaries, negotiation guidance, and approved concessions for your reps.',
		steps: [
			{
				title: 'Select template wording',
				highlight: { text: 'Select the text', kind: 'authoring-selection' },
				description:
					'Select the text your reps need help understanding or negotiating, or drag a gap between paragraphs to add guidance or a new clause there.'
			},
			{
				title: 'Add instructions and guidance',
				description:
					'Choose Add instructions to add a plain English summary, talk tracks, objection handling, negotiation tips, and approval rules.'
			},
			{
				title: 'Include approved concessions',
				description:
					'Open Preferred concessions or Rare concessions inside the instructions box to add pre-approved changes reps can apply, then Save.'
			}
		]
	}
} satisfies Record<HelpVariant, HelpContent>;
