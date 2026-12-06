<script lang="ts">
	import { optimisticCollapsed } from '../state/ui-preferences.svelte';
	import { useUiPreferences } from '$lib/workspace/state/ui-preferences.svelte';
	const uiPreferences = useUiPreferences();
	import { onDestroy, type Snippet } from 'svelte';
	import { page } from '$app/state';
	import { useConvexClient } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api.js';
	import NoticeBar from '$lib/workspace/components/chrome/NoticeBar.svelte';
	import CsmSetupCallBar from '$lib/csm/components/CsmSetupCallBar.svelte';
	import { useSetupCallRefresh } from '$lib/csm/state/setup-call.svelte';
	import WorkspaceSaveStatus from '$lib/workspace/components/chrome/WorkspaceSaveStatus.svelte';
	import AppStatus from '$lib/workspace/components/chrome/AppStatus.svelte';
	import WorkspaceStatus from '$lib/workspace/components/chrome/WorkspaceStatus.svelte';
	import { getBuyerLinkCopyFeedback } from '$lib/buyer/state/copy-feedback.svelte';
	import { setIntegrationFeedback } from '$lib/integrations/state/feedback.svelte';
	import { useHubSpotDeals } from '$lib/integrations/state/hubspot-deals.svelte';
	import { getWorkspaceFeedback } from '$lib/workspace/state/chrome/workspace-feedback.svelte';
	import { getTemplateAuthoringSession } from '$lib/playbook/state/template-authoring-session.svelte';
	import { getHeaderContent } from '$lib/workspace/state/chrome/header-content.svelte';
	import { useWorkspacePresentation } from '../state/presentation.svelte';
	import { loadComponent } from '../../data/state/component-loader.svelte';
	import { useViewer, useViewerSession } from '../state/viewer-session.svelte';
	import { supportSection } from '$lib/csm/support';
	import { useCompanySetup } from '$lib/workspace/state/company-setup/company-setup.svelte';
	import { useWorkspaceLiveServices } from '../state/live.svelte';
	let { children }: { children: Snippet } = $props();
	const services = useWorkspaceLiveServices();
	const header = getHeaderContent();
	const feedback = getWorkspaceFeedback();
	const copies = getBuyerLinkCopyFeedback();
	const integrations = setIntegrationFeedback();
	const authoring = getTemplateAuthoringSession('rep');
	const buyerAuthoring = getTemplateAuthoringSession('buyer');
	let completionNotice = $state<string | null>(null);
	let completionTimer: ReturnType<typeof setTimeout> | undefined;
	let previousRepCompletion = authoring.completion;
	let previousBuyerCompletion = buyerAuthoring.completion;
	$effect(() => {
		const rep = authoring.completion;
		const buyer = buyerAuthoring.completion;
		if (rep === previousRepCompletion && buyer === previousBuyerCompletion) return;
		const changed =
			buyer && buyer !== previousBuyerCompletion
				? { audience: 'buyer' as const, kind: buyer.kind }
				: rep && rep !== previousRepCompletion
					? { audience: 'rep' as const, kind: rep.kind }
					: null;
		previousRepCompletion = rep;
		previousBuyerCompletion = buyer;
		clearTimeout(completionTimer);
		const notice = changed
			? changed.kind === 'deleted'
				? changed.audience === 'buyer'
					? 'Explanation deleted'
					: 'Instructions deleted'
				: changed.audience === 'buyer'
					? 'Explanation saved'
					: 'Instructions saved'
			: null;
		completionNotice = notice;
		if (notice) completionTimer = setTimeout(() => (completionNotice = null), 2500);
	});
	const saveAttention = $derived(
		Boolean(feedback.attention.length || authoring.needsAttention || buyerAuthoring.needsAttention)
	);
	const saveCompletion = $derived(Boolean(completionNotice && !saveAttention));
	const saveLabel = $derived(
		(buyerAuthoring.needsAttention ? buyerAuthoring.status : null) ??
			(authoring.needsAttention ? authoring.status : null) ??
			feedback.label ??
			completionNotice
	);
	const statusNotice = $derived(
		copies.notice
			? { message: copies.notice.message, urgent: copies.notice.kind === 'error' }
			: integrations.confirmation
				? { message: integrations.confirmation.message }
				: null
	);
	const hubspot = useHubSpotDeals().connection;
	const confirmationAnnouncements = $derived(
		copies.notice || integrations.confirmation ? [copies.notice, integrations.confirmation] : null
	);
	$effect(() => {
		integrations.observe(hubspot.error || hubspot.isLoading ? undefined : hubspot.data);
	});
	onDestroy(() => {
		clearTimeout(completionTimer);
		integrations.destroy();
	});
	const client = useConvexClient();
	const viewer = useViewer();
	const session = useViewerSession();
	const csmAccess = $derived(
		viewer().permissions.manageTemplate &&
			!session.blocked &&
			!session.closing &&
			!viewer().company.deletion
	);
	const setupPending = $derived(csmAccess && !viewer().templateReady);
	const supportAvailable = $derived(csmAccess && viewer().templateReady);
	const section = $derived(supportAvailable ? supportSection(page.route.id) : undefined);
	useSetupCallRefresh(() => setupPending && page.url.pathname === '/template/setup');
	const presentation = useWorkspacePresentation()!;
	const setup = useCompanySetup();
	const supportIdentity = $derived(
		supportAvailable && session.preparedSessionId
			? JSON.stringify([
					session.preparedSessionId,
					session.transportGeneration,
					viewer().profile.id,
					viewer().membership.id,
					viewer().company.id
				])
			: undefined
	);
	const widget = loadComponent(
		() => import('$lib/csm/components/CsmWidget.svelte'),
		() => Boolean(supportIdentity && section) && presentation.canStart(),
		() => presentation.painted
	);
	const CsmWidget = $derived(widget.component);
	let mountedSupportIdentity = $state<string>();
	const preferencesNeeded = $derived(
		Boolean(
			supportIdentity &&
			(mountedSupportIdentity === supportIdentity || (section && presentation.canStart()))
		)
	);
	$effect(() => {
		if (preferencesNeeded) return uiPreferences.retain();
	});
	$effect(() => {
		if (!supportIdentity) mountedSupportIdentity = undefined;
		else if (CsmWidget && section && presentation.canStart())
			mountedSupportIdentity = supportIdentity;
	});
	$effect(() => {
		const chrome = { notice, status };
		services.chrome = chrome;
		return () => {
			if (services.chrome === chrome) services.chrome = undefined;
		};
	});
</script>

{#snippet notice()}
	{@const hold = viewer().company.deletion}
	{#if hold && hold.status !== 'inProgress'}
		{@const canResolve = hold.status === 'deleting' && hold.ownedByViewer}
		<NoticeBar
			action={canResolve && page.url.pathname !== '/settings'
				? { label: 'Open Settings', href: '/settings' }
				: undefined}
		>
			{#if canResolve}
				Company activity is paused while account deletion finishes. Retry or cancel deletion in
				Settings.
			{:else}
				This company is being deleted and workspace activity is paused.
			{/if}
		</NoticeBar>
	{/if}
	{#if setupPending}
		<CsmSetupCallBar call={viewer().company.setupCall} />
	{/if}
{/snippet}
{#snippet status()}
	<WorkspaceStatus announcement={confirmationAnnouncements}>
		{#if header.content}{@render header.content()}{/if}
		<div
			class={`flex w-fit max-w-[min(640px,calc(100vw-32px))] flex-col gap-2 max-[999px]:w-full ${header.content ? 'ml-auto max-w-[calc(100vw-486px)] max-[999px]:max-w-none' : ''}`}
		>
			<AppStatus
				notice={statusNotice}
				{saveAttention}
				{saveCompletion}
				feedback={feedback.document?.feedback}
				renderError={feedback.document?.renderError}
				sourceStale={feedback.document?.sourceStale}
				onRetryRender={feedback.document?.onRetryRender}
			>
				{#snippet saveFeedback()}<WorkspaceSaveStatus
						label={saveLabel}
						urgent={saveAttention}
					/>{/snippet}
			</AppStatus>
		</div>
	</WorkspaceStatus>
{/snippet}
{@render children()}
{#if CsmWidget && supportIdentity && (mountedSupportIdentity === supportIdentity || (section && presentation.canStart()))}
	{#key supportIdentity}
		<CsmWidget
			membershipId={viewer().membership.id}
			{section}
			setupComplete={setup.complete}
			collapsed={uiPreferences.data?.supportWidgetCollapsed ?? false}
			onCollapsedChange={(membershipId, collapsed) =>
				client.mutation(
					api.accounts.memberships.setSupportWidgetCollapsed,
					{
						membershipId,
						collapsed
					},
					{ optimisticUpdate: (store) => optimisticCollapsed(store, collapsed) }
				)}
			canStart={() => Boolean(supportIdentity && section) && presentation.canStart()}
		/>
	{/key}
{/if}
