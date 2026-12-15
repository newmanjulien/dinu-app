<script lang="ts">
	import { useConvexClient } from 'convex-svelte';
	import { DiscussionStore } from '$lib/discussions/state/discussion-store.svelte';
	import { onDestroy, untrack } from 'svelte';
	import { LayoutProfiler } from '$lib/document/pagination/profiler';
	import LayoutProfileSurface from '$lib/document/components/layout/LayoutProfileSurface.svelte';
	import {
		DocumentLayoutProfiles,
		setDocumentLayoutProfiles
	} from '$lib/document/runtime/layout-context.svelte';
	import { createDocumentWorkspace } from '$lib/document/runtime/workspace-factory';
	import { setDocumentWorkspace } from '$lib/document/runtime/workspace-context';
	import {
		documentAnnotations,
		filterOverlappedExplanations,
		toAppliedOverlayItems
	} from '$lib/playbook/document-overlay';
	import { sameSelection } from '$lib/playbook/model';
	import { setInteractionOwner } from '$lib/ui/interactions';
	import { setAnnotationLabel } from '$lib/document/annotations/annotation-label';
	import DocumentViewer from '$lib/document/components/viewer/DocumentViewer.svelte';
	import BuyerDocumentFrame from './BuyerDocumentFrame.svelte';
	import DocumentTools from '$lib/document/components/tools/DocumentTools.svelte';
	import type { DocumentToolControls } from '$lib/document/components/tools/document-tools';
	import DocumentPanelCard from '$lib/document/components/layout/DocumentPanelCard.svelte';
	import DocumentPanelBody from '$lib/document/components/layout/DocumentPanelBody.svelte';
	import ClauseText from '$lib/playbook/components/ClauseText.svelte';
	import BoxDismissal from '$lib/playbook/components/BoxDismissal.svelte';
	import { getBuyerSession } from '../state/buyer-session.svelte';
	import type { BuyerDocumentContent, BuyerDocumentStore } from '../state/document-store.svelte';

	type Content = BuyerDocumentContent;
	let { contract }: { contract: BuyerDocumentStore } = $props();

	const generation = untrack(() => contract.generation);
	const content = $derived(contract.content!);
	const active = $derived(contract.allowed && contract.foreground && !contract.error);
	const prepare = $derived(contract.allowed);
	const failure = $derived(contract.error);
	const publicClient = useConvexClient();
	const buyerSession = getBuyerSession();
	const activity = buyerSession?.activity;
	const seller = buyerSession?.seller;
	const profiles = setDocumentLayoutProfiles(
		new DocumentLayoutProfiles(untrack(() => contract.scheduler))
	);
	profiles.install(LayoutProfiler);

	const overlayItems = $derived(toAppliedOverlayItems(content.appliedOverlays));
	const workspace = setDocumentWorkspace(
		createDocumentWorkspace(
			{
				kind: 'overlays',
				contract: true,
				blocks: { data: untrack(() => content.blocks) },
				overlays: untrack(() => overlayItems)
			},
			'effective'
		)
	);
	const explanations = $derived.by(() => {
		const compiled = workspace.source.compiled;
		if (!compiled) return [];
		return filterOverlappedExplanations(
			compiled.index,
			content.rawExplanations,
			overlayItems,
			content.concessions
		);
	});
	const summaries = $derived(
		explanations
			.filter((item) => item.explanation.trim())
			.map((item) => ({
				itemId: item.itemId,
				annotations: documentAnnotations({
					id: item.itemId,
					audience: 'buyer',
					trigger: item.trigger,
					concessions: []
				})
			}))
	);
	const owner = setInteractionOwner(Symbol('buyer-document'));
	setAnnotationLabel(() => 'explanation');

	let acceptedBlocks: Content['blocks'] | undefined = untrack(() => content.blocks);
	let acceptedOverlaysKey = untrack(() => JSON.stringify(content.appliedOverlays));
	let acceptedConcessionsKey = '';
	$effect(() => {
		const blocks = content.blocks,
			overlays = overlayItems,
			concessions = content.concessions;
		const overlaysKey = JSON.stringify(content.appliedOverlays);
		const concessionsKey = JSON.stringify(concessions);
		untrack(() => {
			if (blocks !== acceptedBlocks || overlaysKey !== acceptedOverlaysKey) {
				acceptedBlocks = blocks;
				acceptedOverlaysKey = overlaysKey;
				workspace.accept({
					kind: 'overlays',
					contract: true,
					blocks: { data: blocks },
					overlays
				});
				acceptedConcessionsKey = '';
			}
			if (concessionsKey !== acceptedConcessionsKey) {
				acceptedConcessionsKey = concessionsKey;
				workspace.source.setSelection(concessions);
			}
		});
	});

	const contentDisplayed = $derived.by(() => {
		const displayed = workspace.viewer.displayedSnapshot;
		return Boolean(
			active &&
			prepare &&
			!failure &&
			!workspace.source.issue &&
			workspace.viewer.pagesVisible &&
			workspace.viewer.layoutPrepared &&
			workspace.viewer.interactionEnabled &&
			displayed &&
			displayed === workspace.renderer.snapshot &&
			displayed.source === workspace.source.renderSource &&
			sameSelection(displayed.concessions, content.concessions)
		);
	});
	$effect(() => {
		if (contentDisplayed) return contract.bindDisplay(generation, content);
	});

	const bindTools = (tools: DocumentToolControls) => contract.bindTools(generation, tools);
	let discussions = $state.raw<DiscussionStore>();
	const contentRevision = $derived(content.contentRevision);
	$effect(() => {
		void content.templateVersionId;
		const current = untrack(
			() =>
				new DiscussionStore(
					publicClient,
					{ kind: 'buyer', token: contract.token },
					() => contentRevision,
					{
						policy: () => seller?.discussionPolicy ?? { readOnly: false, generation: 0 },
						buyerName: () => contract.buyerName,
						sessionToken: (signal) => seller?.sessionToken(signal) ?? Promise.resolve(null),
						seed: () => contract.discussionsSeed
					}
				)
		);
		discussions = current;
		return () => {
			current.destroy();
			if (discussions === current) discussions = undefined;
		};
	});
	$effect(() => {
		const current = discussions;
		const enabled = active && prepare;
		untrack(() => current?.setActive(enabled));
	});
	let selectedId = $state<string | null>(null);
	let selectedAnnotationId = $state<string | null>(null);
	const selected = $derived(explanations.find((i) => i.itemId === selectedId));
	let animateExplanationContent = $state(false);
	function close(restore = true) {
		const focus = restore ? workspace.viewer.captureAnnotationFocus?.() : undefined;
		animateExplanationContent = false;
		selectedId = null;
		selectedAnnotationId = null;
		if (focus) focus();
	}
	$effect(() => {
		if (!active) untrack(() => close(false));
	});
	$effect(() => {
		if (selectedId && !selected) {
			animateExplanationContent = false;
			selectedId = null;
			selectedAnnotationId = null;
		}
	});
	$effect(() => {
		if (workspace.source.issue) contract.fail(generation, 'source');
		else if (workspace.renderer.error) contract.fail(generation, 'preparation');
	});
	const renderFailure = $derived(failure ? { message: failure } : undefined);
	onDestroy(() => {
		workspace.renderer.destroy();
		workspace.source.destroy();
	});
</script>

<LayoutProfileSurface bind:surface={profiles.surface} />
<BoxDismissal
	{owner}
	active={active && Boolean(selected)}
	onDismiss={(restore) => close(restore)}
/>
{#snippet panelContent()}
	{#if selected?.explanation.trim()}
		<DocumentPanelCard label="Clause explanation">
			<DocumentPanelBody>
				{#key selected.itemId}
					<ClauseText text={selected.explanation} animateContent={animateExplanationContent} />
				{/key}
			</DocumentPanelBody>
		</DocumentPanelCard>
	{/if}
{/snippet}
<BuyerDocumentFrame>
	<DocumentTools
		active={active && prepare}
		help={contract.help}
		helpHosted
		helpReady={workspace.viewer.interactionEnabled}
		onTools={bindTools}
	/>
	{#if workspace.source.issue}
		<p role="alert" class="p-8 text-center text-sm">
			This contract is unavailable. Ask your rep for help.
		</p>
	{:else}
		<DocumentViewer
			{discussions}
			{active}
			{prepare}
			priority={contract.priority}
			retained
			failure={renderFailure}
			onPresentation={(outcome) =>
				untrack(() =>
					contract.present(
						generation,
						outcome === 'success' &&
							(!workspace.viewer.interactionEnabled || !workspace.renderer.snapshot?.pages.length)
							? 'pending'
							: outcome
					)
				)}
			onFailure={() => contract.fail(generation, 'page-mount')}
			onRetry={() => contract.retry()}
			{panelContent}
			annotationItems={summaries}
			selectedConcessions={content.concessions}
			hasPanel={Boolean(selected)}
			{selectedAnnotationId}
			panelTarget={selected?.trigger.target}
			onSelect={(itemId, annotationId) => {
				if (!active || !explanations.find((i) => i.itemId === itemId)?.explanation.trim())
					return false;
				const changed = selectedId !== itemId;
				animateExplanationContent = Boolean(selected) && changed;
				selectedId = itemId;
				selectedAnnotationId = annotationId;
				if (changed) activity?.clauseOpened(contract.token, itemId);
				return true;
			}}
			onDocumentBackground={() => close(false)}
		/>
	{/if}
</BuyerDocumentFrame>
