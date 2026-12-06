<script lang="ts">
	import type { WorkspaceLoadingProps } from '$lib/workspace/loading';
	import IntegrationCatalogLayout from '$lib/integrations/components/IntegrationCatalogLayout.svelte';
	let {}: WorkspaceLoadingProps = $props();
</script>

<IntegrationCatalogLayout />
