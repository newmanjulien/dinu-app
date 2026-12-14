<script lang="ts">
	import { untrack } from 'svelte';
	import BuyerContractPage from '../../../../src/lib/buyer/components/BuyerContractPage.svelte';
	import {
		setBuyerSession,
		type BuyerHostComponent
	} from '../../../../src/lib/buyer/state/buyer-session.svelte';
	import type { BuyerDocumentStore } from '../../../../src/lib/buyer/state/document-store.svelte';

	let { contract, host }: { contract: BuyerDocumentStore; host?: BuyerHostComponent } = $props();
	setBuyerSession({ document: untrack(() => contract) });
</script>

<BuyerContractPage {host} />
