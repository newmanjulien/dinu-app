<script lang="ts">
	import { untrack } from 'svelte';
	import type { ContractBuyerLink } from '../../../../src/lib/contracts/saved';
	import type { ContractSession } from '../../../../src/lib/contracts/state/contract-session.svelte';
	import {
		InteractionController,
		setInteractionController
	} from '../../../../src/lib/ui/interactions';
	import {
		setViewer,
		setViewerSession,
		type Viewer
	} from '../../../../src/lib/workspace/state/viewer-session.svelte';
	import ContractCommentsView from '../../../../src/lib/contracts/components/ContractCommentsView.svelte';

	let {
		editor,
		buyerLink,
		viewer,
		session
	}: {
		editor: ContractSession;
		buyerLink: ContractBuyerLink;
		viewer: Viewer;
		session: Parameters<typeof setViewerSession>[0];
	} = $props();

	setInteractionController(new InteractionController());
	setViewer(() => viewer);
	untrack(() => setViewerSession(session));
</script>

<ContractCommentsView {editor} {buyerLink} active interactionAdmitted />
