<script lang="ts">
	import BuyerLinkBar from '../../../../src/lib/buyer/components/BuyerLinkBar.svelte';
	import {
		setViewer,
		type Viewer
	} from '../../../../src/lib/workspace/state/viewer-session.svelte';
	import {
		setContractStore,
		type ContractStore
	} from '../../../../src/lib/contracts/state/contract-store.svelte';
	import { setBuyerLinkCopyFeedback } from '../../../../src/lib/buyer/state/copy-feedback.svelte';
	import type { ContractBuyerLink } from '../../../../src/lib/contracts/saved';
	import type { Id } from '../../../../src/convex/_generated/dataModel';

	let {
		state
	}: {
		state: {
			buyerLink: ContractBuyerLink | null | undefined;
			hasUnreadComment: boolean;
			mode: 'negotiate' | 'comments';
		};
	} = $props();
	setViewer(() => ({ membership: { id: 'member-a' } }) as Viewer);
	setContractStore({} as ContractStore);
	setBuyerLinkCopyFeedback();
</script>

<BuyerLinkBar
	id={'contract-a' as Id<'contracts'>}
	buyerLink={state.buyerLink}
	hasUnreadComment={state.hasUnreadComment}
	mode={state.mode}
	onModeChange={(next) => (state.mode = next)}
/>
