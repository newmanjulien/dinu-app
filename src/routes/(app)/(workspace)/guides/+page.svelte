<script lang="ts">
	import { useViewer } from '$lib/workspace/state/viewer-session.svelte';
	import WorkspacePresentationReporter from '$lib/workspace/components/WorkspacePresentationReporter.svelte';
	import GuidesLayout from './GuidesLayout.svelte';

	const viewer = useViewer();
</script>

<WorkspacePresentationReporter outcome="success" />
<GuidesLayout role={viewer().membership.role} />
