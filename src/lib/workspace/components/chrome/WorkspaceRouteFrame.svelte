<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { DocumentWorkspace } from '$lib/document/runtime/workspace-context';
	import type { HelpSession } from '$lib/help/session.svelte';
	import type { TemplateHelpVariant } from '$lib/help/content';
	import type { TemplateAudience } from '$lib/playbook/model';
	import DocumentHeading from '$lib/document/components/render/DocumentHeading.svelte';
	import DocumentSection from '$lib/document/components/render/DocumentSection.svelte';
	import WorkspaceChrome from './WorkspaceChrome.svelte';

	let {
		kind,
		audience = 'rep',
		contractMode = 'negotiate',
		helpVariant,
		helpReady = false,
		help,
		helpHosted = false,
		active = true,
		workspace,
		interactionOwner,
		settingsHref,
		onDownload,
		downloadReason,
		error,
		retrying = false,
		reloadRecommended = false,
		onRetry,
		viewport = $bindable(),
		children
	}: {
		kind: 'saved' | 'template';
		audience?: TemplateAudience;
		contractMode?: 'negotiate' | 'comments';
		helpVariant?: TemplateHelpVariant;
		helpReady?: boolean;
		help?: HelpSession;
		helpHosted?: boolean;
		active?: boolean;
		workspace?: DocumentWorkspace;
		interactionOwner?: symbol;
		settingsHref?: string;
		onDownload?: () => void;
		downloadReason?: string | null;
		error?: string;
		retrying?: boolean;
		reloadRecommended?: boolean;
		onRetry?: () => void;
		viewport?: HTMLDivElement;
		children: Snippet;
	} = $props();
</script>

{#if active && (help || helpVariant)}
	<WorkspaceChrome
		{kind}
		{helpVariant}
		{helpReady}
		{help}
		{helpHosted}
		{workspace}
		{interactionOwner}
		{settingsHref}
		{onDownload}
		{downloadReason}
	/>
{/if}
<DocumentSection {active} bind:viewport>
	{#snippet heading()}
		<DocumentHeading {kind} {audience} {contractMode} />
		{#if error || retrying}<div
				role="alert"
				class="mx-auto max-w-3xl px-6 py-3 text-center text-sm text-danger"
			>
				<p>{error}</p>
				{#if reloadRecommended && !retrying}<button
						type="button"
						class="mt-2 cursor-pointer underline"
						onclick={() => window.location.reload()}>Reload page</button
					>{:else if onRetry}<button
						type="button"
						class="mt-2 cursor-pointer underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
						disabled={retrying}
						onclick={onRetry}>{retrying ? 'Trying again…' : 'Try again'}</button
					>{/if}
			</div>{/if}
	{/snippet}
	{@render children()}
</DocumentSection>
