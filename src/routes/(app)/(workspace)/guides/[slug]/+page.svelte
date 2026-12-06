<script lang="ts">
	import { page } from '$app/state';
	import { getPageMetadata } from '$lib/workspace/state/page-metadata.svelte';
	import { useViewer, useViewerSession } from '$lib/workspace/state/viewer-session.svelte';
	import WorkspacePresentationReporter from '$lib/workspace/components/WorkspacePresentationReporter.svelte';
	import WorkspaceRedirect from '$lib/workspace/components/WorkspaceRedirect.svelte';
	import GuideArticleLayout from './GuideArticleLayout.svelte';
	import { findGuideForRole } from '$lib/guides';
	import type { PageProps } from './$types';

	let { params }: PageProps = $props();
	const viewer = useViewer();
	const session = useViewerSession();
	const metadata = getPageMetadata();

	const role = $derived(viewer().membership.role);
	const guide = $derived(findGuideForRole(role, params.slug));

	$effect(() => {
		if (!guide) return;
		return metadata.register(guide.title, page.route.id, page.url.pathname);
	});
</script>

{#if guide}
	<WorkspacePresentationReporter outcome="success" revision={guide.slug} />
	{#key guide.slug}
		<GuideArticleLayout {guide} />
	{/key}
{:else}
	<WorkspaceRedirect
		to="/guides"
		label="Opening guides"
		errorMessage="We couldn’t open guides. Please try again."
		disabled={session.blocked || session.closing}
	/>
{/if}
