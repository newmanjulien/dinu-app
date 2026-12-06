type HintDefinition = {
	text: string;
};

export const hints = {
	sellerCommentName: {
		text: 'Add your name in Settings so buyers see it instead of your email.'
	},
	concessionAutoApproved: {
		text: 'This option applies immediately to the current contract.'
	},
	concessionApprovalRequired: {
		text: 'This option stays pending until you submit it for approval and an admin approves it.'
	},
	concessionWithinAuthority: {
		text: 'You have authority to apply this option immediately.'
	}
} satisfies Record<string, HintDefinition>;

export type HintId = keyof typeof hints;
