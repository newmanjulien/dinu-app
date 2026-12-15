<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';
	import { useConvexClient } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api';
	import type { Id } from '../../../convex/_generated/dataModel';
	import type { DiscussionList } from '$lib/discussions/validators';
	import type { ContractSession } from '$lib/contracts/state/contract-session.svelte';
	import type { OperationStatus } from '$lib/workspace/chrome/operation-status';
	import {
		getDocumentResources,
		type ViewerBindings
	} from '$lib/document/runtime/resources.svelte';
	import { getDocumentSection } from '$lib/document/runtime/section.svelte';
	import { createDocumentWorkspace } from '$lib/document/runtime/workspace-factory';
	import {
		setDocumentWorkspace,
		type DocumentWorkspace
	} from '$lib/document/runtime/workspace-context';
	import { setInteractionOwner } from '$lib/ui/interactions';
	import { getWorkspaceRuntime } from '$lib/workspace/state/context.svelte';
	import { useViewerSession } from '$lib/workspace/state/viewer-session.svelte';
	import { recordDocumentInput } from '$lib/document/runtime/render-perf';
	import { sameSelection } from '$lib/playbook/model';
	import WorkspacePresentationReporter from '$lib/workspace/components/WorkspacePresentationReporter.svelte';
	import InteractionInputScope from '$lib/ui/InteractionInputScope.svelte';
	import DocumentViewerSlot from '$lib/document/components/viewer/DocumentViewerSlot.svelte';
	import BuyerLinkBar from '$lib/buyer/components/BuyerLinkBar.svelte';
	import Button from '$lib/ui/Button.svelte';
	import WorkspaceDocumentFeedback from '../../workspace/components/chrome/WorkspaceDocumentFeedback.svelte';
	import RepWorkspace from './RepWorkspace.svelte';
	import type { SavedRouteFrameState } from '../saved-route-frame';

	let {
		editor,
		mode = 'negotiate',
		onModeChange,
		interactionAdmitted = true,
		openingRevision,
		onVisible,
		onFailure,
		onRetry,
		onFrame
	}: {
		editor: ContractSession;
		mode?: 'negotiate' | 'comments';
		onModeChange?: (mode: 'negotiate' | 'comments') => void;
		interactionAdmitted?: boolean;
		openingRevision?: unknown;
		onVisible?: () => void;
		onFailure?: () => void;
		onRetry: () => void;
		onFrame?: (frame: SavedRouteFrameState) => () => void;
	} = $props();

	const runtime = getWorkspaceRuntime();
	const client = useConvexClient();
	const session = useViewerSession();
	const section = getDocumentSection();
	const resources = getDocumentResources();
	const resource = resources
		? untrack(() => resources.acquireContract(editor.readable!, editor.documentInput))
		: undefined;
	const attachment =
		resource && resources
			? untrack(() => resources.activate(resource, editor.renderChoices))
			: undefined;
	const workspace = setDocumentWorkspace(
		resource?.workspace ?? untrack(() => createDocumentWorkspace(editor.documentInput))
	);
	const interactionOwner = setInteractionOwner(resource?.owner ?? Symbol('saved-document'));
	const { source, viewer } = workspace;
	onDestroy(() => {
		releaseWarmDiscussions();
		attachment?.release();
	});

	let bindings = $state.raw<ViewerBindings>();
	let chrome = $state.raw<{
		feedback: OperationStatus | null;
		onDownload?: () => void;
		downloadReason: string | null;
	}>();
	let presentation = $state<'pending' | 'success' | 'error'>('pending');
	let commentsFrame = $state.raw<{ workspace: DocumentWorkspace; interactionOwner: symbol }>();

	const commentsActive = $derived(mode === 'comments' && Boolean(editor.buyerLink));
	const activeWorkspace = $derived(commentsActive ? commentsFrame?.workspace : workspace);
	const activeInteractionOwner = $derived(
		commentsActive ? commentsFrame?.interactionOwner : interactionOwner
	);

	let lastMode: 'negotiate' | 'comments' = 'negotiate';
	const scrollTopByMode = { negotiate: 0, comments: 0 };
	$effect.pre(() => {
		const nextMode: 'negotiate' | 'comments' = commentsActive ? 'comments' : 'negotiate';
		if (nextMode === lastMode) return;
		const previousMode = lastMode;
		lastMode = nextMode;
		const viewport = section?.viewport;
		if (!viewport) return;
		scrollTopByMode[previousMode] = viewport.scrollTop;
		const targetTop = scrollTopByMode[nextMode];
		let cancelled = false;
		void tick().then(() => {
			if (!cancelled && viewport.isConnected) viewport.scrollTop = targetTop;
		});
		return () => {
			cancelled = true;
		};
	});

	$effect(() =>
		onFrame?.({
			id: editor.id,
			workspace: activeWorkspace,
			interactionOwner: activeInteractionOwner,
			get onDownload() {
				return chrome?.onDownload;
			},
			get downloadReason() {
				return chrome?.downloadReason;
			}
		})
	);

	$effect(() => workspace.accept(editor.documentInput));
	$effect(() => attachment?.update(editor.renderChoices));

	let firstPagesSeen = $state(false);
	$effect(() => {
		const ready = viewer.firstPagesReady;
		if (ready && source.renderSource && ready.source === source.renderSource) firstPagesSeen = true;
	});

	const exactReadable = $derived(
		Boolean(
			viewer.exactDisplay &&
			source.renderSource &&
			viewer.exactDisplay.source === source.renderSource &&
			!viewer.exactDisplay.previewChanges.length &&
			sameSelection(viewer.exactDisplay.concessions, editor.renderChoices)
		)
	);
	let notified: unknown;
	$effect(() => {
		if (!editor.persistence && exactReadable && notified !== openingRevision) {
			notified = openingRevision;
			untrack(() => onVisible?.());
		}
	});

	type CommentsViewComponent = typeof import('./ContractCommentsView.svelte').default;
	let CommentsView = $state.raw<CommentsViewComponent>();
	let commentsOpened = $state(false);
	let commentsLoading: Promise<void> | undefined;
	let commentsFailed = $state(false);
	let warmedDiscussions = $state.raw<DiscussionList>();
	let stopWarmDiscussions: (() => void) | undefined;
	let warmDiscussionsTimer: ReturnType<typeof setTimeout> | undefined;
	function releaseWarmDiscussions() {
		clearTimeout(warmDiscussionsTimer);
		warmDiscussionsTimer = undefined;
		stopWarmDiscussions?.();
		stopWarmDiscussions = undefined;
	}
	function warmCommentsDiscussions() {
		if (
			stopWarmDiscussions ||
			warmedDiscussions !== undefined ||
			commentsOpened ||
			runtime.paused ||
			!editor.buyerLink
		)
			return;
		try {
			const sub = client.onUpdate(
				api.discussions.discussions.list,
				{ access: { kind: 'seller', id: editor.id as Id<'contracts'> } },
				(snapshot) => {
					warmedDiscussions = snapshot;
					releaseWarmDiscussions();
				},
				() => {
					releaseWarmDiscussions();
				}
			);
			stopWarmDiscussions = sub;
			const cached = sub.getCurrentValue?.();
			if (cached !== undefined) {
				warmedDiscussions = cached;
				releaseWarmDiscussions();
				return;
			}
			warmDiscussionsTimer = setTimeout(releaseWarmDiscussions, 10_000);
		} catch {
			/* Optional warmup only. */
		}
	}
	function loadCommentsView() {
		warmCommentsDiscussions();
		if (CommentsView || commentsLoading) return;
		commentsFailed = false;
		commentsLoading = import('./ContractCommentsView.svelte')
			.then((mod) => {
				CommentsView = mod.default;
			})
			.catch(() => {
				commentsFailed = true;
			})
			.finally(() => {
				commentsLoading = undefined;
			});
	}
	$effect(() => {
		if (!editor.buyerLink || runtime.paused) {
			releaseWarmDiscussions();
			warmedDiscussions = undefined;
			if (!editor.buyerLink) commentsOpened = false;
			return;
		}
		if (commentsActive) {
			commentsOpened = true;
			loadCommentsView();
		}
	});
	$effect(() => {
		if (commentsOpened && CommentsView && stopWarmDiscussions) {
			void tick().then(releaseWarmDiscussions);
		}
	});

	const showBuyerLinkBar = $derived(
		interactionAdmitted &&
			!runtime.paused &&
			firstPagesSeen &&
			Boolean(editor.persistence) &&
			!editor.persistence?.deleted &&
			(!editor.persistence?.workBlock || Boolean(editor.buyerLink))
	);
	const hasPendingChangesForBuyer = $derived(
		Boolean(editor.buyerLink && !sameSelection(editor.renderChoices, editor.buyerLink.concessions))
	);
	const EMPTY_REVIEW_TAGS: readonly never[] = Object.freeze([]);
	const rejectSelect = () => false;
	const viewerBindings: ViewerBindings = {
		reserveReviewGutter: true,
		get panelContent() {
			return bindings?.panelContent ?? emptyPanel;
		},
		get footerContent() {
			return bindings?.footerContent;
		},
		get failure() {
			return bindings?.failure;
		},
		get onRetry() {
			return bindings?.onRetry;
		},
		get hasPanel() {
			return bindings?.hasPanel;
		},
		get selectedAnnotationId() {
			return bindings?.selectedAnnotationId;
		},
		get reviewTags() {
			return interactionAdmitted ? bindings?.reviewTags : EMPTY_REVIEW_TAGS;
		},
		get reviewNavigation() {
			return bindings?.reviewNavigation;
		},
		get onReviewDecision() {
			return bindings?.onReviewDecision;
		},
		get selectedConcessions() {
			return bindings?.selectedConcessions ?? editor.renderChoices;
		},
		get allowPlaybookNavigation() {
			return bindings?.allowPlaybookNavigation;
		},
		get playbookNavigationReady() {
			return bindings?.playbookNavigationReady;
		},
		get onRemoveConcession() {
			return bindings?.onRemoveConcession;
		},
		get panelTarget() {
			return bindings?.panelTarget;
		},
		get onSelect() {
			return bindings?.onSelect ?? rejectSelect;
		},
		get onDocumentBackground() {
			return bindings?.onDocumentBackground;
		},
		get active() {
			return !runtime.paused;
		},
		get foreground() {
			return interactionAdmitted;
		},
		get prepare() {
			return !runtime.paused && editor.definitionsReady;
		},
		get interactive() {
			return interactionAdmitted && !session.blocked && editor.definitionsReady;
		},
		get annotationsVisible() {
			return interactionAdmitted;
		},
		onPresentation: (outcome) => {
			presentation = outcome;
			bindings?.onPresentation?.(outcome);
		}
	};
	function registerBindings(value: ViewerBindings) {
		bindings = value;
		return () => {
			if (bindings === value) bindings = undefined;
		};
	}
	function registerChrome(value: NonNullable<typeof chrome>) {
		chrome = value;
		return () => {
			if (chrome === value) chrome = undefined;
		};
	}
</script>

{#snippet emptyPanel()}{/snippet}
{#if editor.persistence}
	<RepWorkspace
		{editor}
		active={!commentsActive}
		{interactionAdmitted}
		{openingRevision}
		{onVisible}
		{onFailure}
		{onRetry}
		onBindings={registerBindings}
		onChrome={registerChrome}
	/>
{:else}
	<WorkspacePresentationReporter
		active={interactionAdmitted && !runtime.paused}
		outcome={presentation}
		revision={openingRevision}
	/>
{/if}
{#if interactionAdmitted && !runtime.paused}
	<WorkspaceDocumentFeedback workspace={activeWorkspace} feedback={chrome?.feedback ?? null} />
{/if}
<InteractionInputScope
	capture={(event) => {
		if (event.type === 'click') recordDocumentInput(event);
	}}
>
	<main
		class="[--document-section-bottom-padding:64px] [--workspace-loading-inset:calc(var(--spacing)*30)] min-[1000px]:[--workspace-loading-inset:calc(var(--spacing)*22)]"
		onclickcapture={recordDocumentInput}
		aria-label="Contract document"
	>
		<!-- INVARIANT: ContractCommentsView is lazy-mounted on first `commentsOpened` and intentionally
		     retained offscreen while inactive for 0 ms tab toggling. Do not unmount on tab switch. -->
		{#if commentsOpened && editor.buyerLink && CommentsView}
			<div
				class={!commentsActive
					? 'pointer-events-none invisible fixed top-0 left-[-100000px] w-full [contain:layout_paint]'
					: ''}
				inert={!commentsActive}
				aria-hidden={!commentsActive}
			>
				<CommentsView
					{editor}
					buyerLink={editor.buyerLink}
					initialDiscussions={warmedDiscussions}
					active={commentsActive && !runtime.paused}
					paused={runtime.paused}
					{interactionAdmitted}
					hasPendingChanges={hasPendingChangesForBuyer}
					onFrame={(next) => {
						commentsFrame = next;
						return () => {
							if (commentsFrame === next) commentsFrame = undefined;
						};
					}}
				/>
			</div>
		{/if}
		{#if commentsActive && editor.buyerLink}
			{#if !CommentsView}
				{#if commentsFailed}
					<div role="alert" class="p-8 text-center text-sm">
						<p>We couldn’t load the comments view.</p>
						<Button variant="secondary" class="mt-4" onclick={loadCommentsView}>Try again</Button>
					</div>
				{:else}
					<div role="status" class="sr-only">Loading comments</div>
				{/if}
			{/if}
		{:else}
			<DocumentViewerSlot {attachment} entry={resource} bindings={viewerBindings} />
		{/if}
	</main>
</InteractionInputScope>

{#if showBuyerLinkBar}
	<BuyerLinkBar
		id={editor.id as Id<'contracts'>}
		buyerLink={editor.buyerLink}
		hasUnreadComment={editor.hasUnreadComment}
		{mode}
		{onModeChange}
		onPreloadComments={loadCommentsView}
		disabled={Boolean(editor.persistence?.workBlock)}
	/>
{/if}
