<script lang="ts">
	import type { PageProps } from './$types';
	import ContractSettings from './ContractSettings.svelte';
	let { params }: PageProps = $props();
</script>

{#key params.id}
	<ContractSettings id={params.id} />
{/key}
