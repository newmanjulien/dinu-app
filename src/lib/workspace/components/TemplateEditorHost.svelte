<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { afterNavigate, onNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import LoadingState from '$lib/ui/LoadingState.svelte';
	import DocumentBottomBar from '$lib/document/components/layout/DocumentBottomBar.svelte';
	import DocumentSkeleton from '$lib/document/components/skeletons/DocumentSkeleton.svelte';
	import SegmentedToggle, {
		type SegmentedToggleOption
	} from '$lib/document/components/tools/SegmentedToggle.svelte';
	import WorkspaceRouteFrame from '$lib/workspace/components/chrome/WorkspaceRouteFrame.svelte';
	import type { TemplateRouteFrameState } from '$lib/templates/route-frame';
	import { loadDocumentSearch } from '$lib/document/components/tools/document-tools';
	import { getTemplateAuthoringSession } from '$lib/playbook/state/template-authoring-session.svelte';
	import type { TemplateAudience } from '$lib/playbook/model';
	import { useViewer, useViewerSession } from '../state/viewer-session.svelte';
	import { getWorkspaceDestinations, getWorkspaceRuntime } from '../state/context.svelte';
	import { loadComponent } from '../../data/state/component-loader.svelte';
	import { loadTemplateWorkspace } from '../destination-code';
	import WorkspacePresentationReporter from './WorkspacePresentationReporter.svelte';

	let {
		admitted,
		deletionPending,
		hostReady,
		hostError,
		onRetryHost
	}: {
		admitted: boolean;
		deletionPending: boolean;
		hostReady: boolean;
		hostError: string;
		onRetryHost: () => void;
	} = $props();

	const session = useViewerSession();
	const viewer = useViewer();
	const runtime = getWorkspaceRuntime();
	const destinations = getWorkspaceDestinations();
	const repAuthoring = getTemplateAuthoringSession('rep');
	const buyerAuthoring = getTemplateAuthoringSession('buyer');

	const template = loadComponent(
		loadTemplateWorkspace,
		() => admitted && !deletionPending,
		() => session.transportGeneration
	);
	const TemplateWorkspace = $derived(template.component);
	let templateFrame = $state.raw<TemplateRouteFrameState>();
	let templateAudience = $state<TemplateAudience>('rep');
	let firstPagesSeen = $state(false);
	const activeTemplateFrame = $derived(
		templateFrame?.audience === templateAudience ? templateFrame : undefined
	);

	$effect(() => {
		if (admitted && !deletionPending) void loadDocumentSearch().catch(() => {});
	});
	// Acquire useful reads before the lazy workspace mounts; its own demand survives Settings.
	$effect(() => {
		if (
			!admitted ||
			deletionPending ||
			session.blocked ||
			session.closing ||
			!viewer().permissions.manageTemplate
		)
			return;
		const audience = templateAudience;
		const authoring = audience === 'buyer' ? buyerAuthoring : repAuthoring;
		return untrack(() => destinations?.retain('/template', audience) ?? authoring.retainReads());
	});

	let warmLease: { audience: TemplateAudience; release: () => void } | undefined;
	function clearWarmLease() {
		warmLease?.release();
		warmLease = undefined;
	}
	function warmAudience(target: TemplateAudience) {
		if (
			!admitted ||
			deletionPending ||
			session.blocked ||
			session.closing ||
			!viewer().permissions.manageTemplate ||
			target === templateAudience
		)
			return;
		// The coordinator owns temporary intent; useful structures remain membership-owned.
		const release = destinations?.prepare('/template', target);
		if (!release) return;
		if (warmLease?.release !== release) clearWarmLease();
		warmLease = { audience: target, release };
	}
	$effect(() => {
		const active =
			admitted &&
			!deletionPending &&
			!session.blocked &&
			!session.closing &&
			viewer().permissions.manageTemplate;
		const current = templateAudience;
		untrack(() => {
			if (!active || warmLease?.audience === current) clearWarmLease();
		});
	});
	onDestroy(clearWarmLease);

	let templateMounted = $state(false);
	let templateDetour = $state(false);
	onNavigate(({ to }) => {
		if (
			to?.route.id === '/(app)/(workspace)/settings' &&
			templateMounted &&
			(deletionPending || templateDetour)
		)
			templateDetour = true;
	});
	afterNavigate(({ to }) => {
		// Clear only after commit: Settings must retain its owner while returning to Template.
		if (to?.route.id !== '/(app)/(workspace)/settings') templateDetour = false;
	});
	$effect(() => {
		if (admitted && TemplateWorkspace && hostReady && !deletionPending) templateMounted = true;
		else if (!admitted && !(page.route.id === '/(app)/(workspace)/settings' && templateDetour)) {
			templateMounted = false;
			templateAudience = 'rep';
			firstPagesSeen = false;
		}
	});

	$effect(() => {
		const workspace = activeTemplateFrame?.workspace;
		const ready = workspace?.viewer.firstPagesReady;
		if (ready && workspace?.source.renderSource && ready.source === workspace.source.renderSource) {
			firstPagesSeen = true;
		}
	});

	// Audience changes keep the section viewport; actual wording still reconciles in the renderer.
	function selectAudience(next: TemplateAudience) {
		if (next === templateAudience) return;
		const switchAudience = () => {
			templateAudience = next;
		};
		if (activeTemplateFrame) activeTemplateFrame.requestSwitch(switchAudience);
		else switchAudience();
	}

	const audienceOptions = $derived<SegmentedToggleOption<TemplateAudience>[]>([
		{
			value: 'rep',
			label: 'Reps',
			dot:
				templateAudience !== 'rep' && repAuthoring.needsAttention
					? { tone: 'danger', srLabel: ' (needs attention)' }
					: undefined,
			onPreload: () => warmAudience('rep')
		},
		{
			value: 'buyer',
			label: 'Buyers',
			dot:
				templateAudience !== 'buyer' && buyerAuthoring.needsAttention
					? { tone: 'danger', srLabel: ' (needs attention)' }
					: undefined,
			onPreload: () => warmAudience('buyer')
		}
	]);

	const showTemplateBar = $derived(
		admitted &&
			!deletionPending &&
			!runtime.paused &&
			firstPagesSeen &&
			viewer().permissions.manageTemplate
	);
</script>

{#if (templateMounted && TemplateWorkspace) || (admitted && !deletionPending)}
	<div hidden={!admitted} inert={!admitted}>
		<WorkspaceRouteFrame
			kind="template"
			audience={templateAudience}
			helpVariant={templateAudience === 'buyer' ? 'buyer-template' : 'template'}
			helpReady={activeTemplateFrame?.workspace.viewer.layoutPrepared ?? false}
			active={admitted &&
				viewer().permissions.manageTemplate &&
				(activeTemplateFrame?.available ?? true)}
			workspace={activeTemplateFrame?.workspace}
			interactionOwner={activeTemplateFrame?.interactionOwner}
		>
			{#if templateMounted && TemplateWorkspace}
				<TemplateWorkspace
					audience={templateAudience}
					active={admitted}
					onFrame={(next) => {
						templateFrame = next;
						return () => {
							if (templateFrame === next) templateFrame = undefined;
						};
					}}
				/>
			{:else if template.failed || hostError || template.retrying || runtime.retrying}
				{@const retrying = template.retrying || runtime.retrying}
				{@const reloadRecommended = template.reloadRecommended || runtime.reloadRecommended}
				<WorkspacePresentationReporter outcome={retrying ? 'pending' : 'error'} />
				<LoadingState layout="workspace">
					<p role="alert" class="text-[13.5px] font-medium">
						{template.failed || template.retrying
							? 'Unable to load the template editor.'
							: hostError}
					</p>
					{#if reloadRecommended && !retrying}
						<button
							type="button"
							class="cursor-pointer text-[13px] underline"
							onclick={() => window.location.reload()}>Reload page</button
						>
					{:else}
						<button
							type="button"
							class="cursor-pointer text-[13px] underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
							disabled={retrying}
							onclick={() => {
								template.retry();
								onRetryHost();
							}}>{retrying ? 'Trying again…' : 'Try again'}</button
						>
					{/if}
				</LoadingState>
			{:else}
				<WorkspacePresentationReporter outcome="pending" />
				<DocumentSkeleton template label="Loading template editor" />
			{/if}
		</WorkspaceRouteFrame>
	</div>
	{#if showTemplateBar}
		<DocumentBottomBar
			label="Template audience"
			interactionOwner={activeTemplateFrame?.interactionOwner}
		>
			<SegmentedToggle
				label="Template view"
				value={templateAudience}
				options={audienceOptions}
				onChange={selectAudience}
			/>
		</DocumentBottomBar>
	{/if}
{/if}
