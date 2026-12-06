<script lang="ts">
	import type { WorkspaceLoadingProps } from '$lib/workspace/loading';
	import { page } from '$app/state';
	import IntegrationDetailsLayout from '$lib/integrations/components/IntegrationDetailsLayout.svelte';
	import { findIntegrationDetails } from '$lib/integrations/catalog';
	let {}: WorkspaceLoadingProps = $props();
	const integration = $derived(findIntegrationDetails(page.params.slug ?? ''));
</script>

<IntegrationDetailsLayout {integration} />
