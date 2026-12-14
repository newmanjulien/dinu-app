<script lang="ts">
	import SavedDocumentFrame from '../../../../src/lib/contracts/components/SavedDocumentFrame.svelte';
	import type { ContractSession } from '../../../../src/lib/contracts/state/contract-session.svelte';
	import type { ContractBuyerLink } from '../../../../src/lib/contracts/saved';
	import { setDocumentSection } from '../../../../src/lib/document/runtime/section.svelte';

	let {
		editor,
		interactionAdmitted
	}: {
		editor: {
			id: string;
			readable: unknown;
			documentInput: unknown;
			renderChoices: Record<string, string>;
			definitionsReady: boolean;
			persistence: { deleted: boolean; workBlock: string | null } | undefined;
			buyerLink: ContractBuyerLink | null | undefined;
			hasUnreadComment: boolean;
		};
		interactionAdmitted: boolean;
	} = $props();
	setDocumentSection({
		identity: Symbol('test-section'),
		viewport: undefined,
		active: true
	});
</script>

<SavedDocumentFrame
	editor={editor as unknown as ContractSession}
	{interactionAdmitted}
	onRetry={() => {}}
/>
