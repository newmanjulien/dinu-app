<script lang="ts">
	import type { ViewerBindings } from '$lib/document/runtime/resources.svelte';
	let { bindings }: { bindings: ViewerBindings; [key: string]: unknown } = $props();
</script>

{@render bindings.footerContent?.()}
