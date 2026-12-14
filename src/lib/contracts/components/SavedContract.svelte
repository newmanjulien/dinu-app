<script lang="ts">
	import { useWorkspacePresentation } from '$lib/workspace/state/presentation.svelte';
	import WorkspacePresentationReporter from '$lib/workspace/components/WorkspacePresentationReporter.svelte';
	import { onDestroy, untrack } from 'svelte';
	import { ReadAttempt } from '$lib/data/attempt';
	import { useViewerSession } from '$lib/workspace/state/viewer-session.svelte';
	import { getWorkspaceRuntime } from '$lib/workspace/state/context.svelte';
	import { getContractStore } from '$lib/contracts/state/contract-store.svelte';
	import { creationPhase } from '$lib/contracts/creation-perf';
	import { recordColdStart } from '$lib/document/runtime/render-perf';
	import DocumentSkeleton from '$lib/document/components/skeletons/DocumentSkeleton.svelte';
	import Button from '$lib/ui/Button.svelte';
	import SavedDocumentFrame from './SavedDocumentFrame.svelte';
	import type { SavedRouteFrameState } from '../saved-route-frame';
	let {
		id,
		mode = 'negotiate',
		onModeChange,
		interactionAdmitted = true,
		onVisible,
		onFailure,
		onFrame
	}: {
		id: string;
		mode?: 'negotiate' | 'comments';
		onModeChange?: (mode: 'negotiate' | 'comments') => void;
		interactionAdmitted?: boolean;
		onVisible?: () => void;
		onFailure?: () => void;
		onFrame: (frame: SavedRouteFrameState) => () => void;
	} = $props();
	const mountedId = untrack(() => id);
	const sessions = getContractStore();
	const acquired = untrack(() => sessions.acquire(mountedId));
	const editor = acquired.editor;
	const account = useViewerSession();
	const runtime = getWorkspaceRuntime();
	const presentation = useWorkspacePresentation();
	let opening = $state.raw<{
		token: symbol;
		deadline: ReadAttempt;
		outcome: 'pending' | 'visible' | 'failed';
	}>();
	let openingError = $state(false);
	let retryAttempt = $state(0);
	let visibleReported = false;
	let failureReported = false;
	let active = true;
	onDestroy(() => {
		active = false;
		acquired.release();
	});
	$effect(() => {
		const ready = sessions.accessAvailable && !runtime.paused;
		const generation = account.transportGeneration;
		void retryAttempt;
		untrack(() => {
			openingError = false;
			opening = ready
				? {
						token: Symbol('contract-opening'),
						deadline: new ReadAttempt(15_000),
						outcome: 'pending'
					}
				: undefined;
		});
		const current = untrack(() => opening);
		if (!current) return;
		current.deadline.signal.addEventListener(
			'abort',
			() => {
				if (
					!active ||
					opening?.token !== current.token ||
					account.transportGeneration !== generation
				)
					return;
				openingError = true;
				failure(current.token);
			},
			{ once: true }
		);
		return () => current.deadline.complete();
	});
	$effect(() => {
		if (
			opening?.outcome !== 'pending' ||
			openingError ||
			editor.error ||
			editor.viewError ||
			editor.initializing
		)
			return;
		if (!editor.snapshot || !editor.metadata || !editor.persistence) return;
		untrack(() => {
			creationPhase('snapshot-ready');
			recordColdStart('contract-data-ready');
		});
	});
	$effect(() => {
		if (editor.error || editor.viewError || editor.metadata === null || runtime.error) {
			const token = opening?.token;
			if (token) untrack(() => failure(token));
		}
	});
	function visible(token: symbol) {
		if (!active || opening?.token !== token || opening.outcome !== 'pending') return;
		opening.deadline.complete();
		opening = { ...opening, outcome: 'visible' };
		if (!visibleReported) {
			visibleReported = true;
			onVisible?.();
		}
	}
	function failure(token: symbol) {
		if (!active || opening?.token !== token || opening.outcome !== 'pending') return;
		opening.deadline.complete();
		opening = { ...opening, outcome: 'failed' };
		if (!failureReported) {
			failureReported = true;
			onFailure?.();
		}
	}
	const retrying = $derived(editor.retrying || runtime.retrying);
	const reloadRecommended = $derived(
		Boolean(runtime.error) && runtime.reloadRecommended && !editor.error && !openingError
	);
	function retry() {
		if (retrying) return;
		presentation?.restart();
		if (runtime.error) runtime.retry();
		retryAttempt++;
		editor.retry();
	}
</script>

{#if editor.readable && runtime.hostReady}
	<div inert={!interactionAdmitted || account.blocked}>
		<SavedDocumentFrame
			openingRevision={opening?.token}
			{editor}
			{mode}
			{onModeChange}
			{interactionAdmitted}
			{onFrame}
			onRetry={retry}
			onVisible={() => {
				if (opening) visible(opening.token);
			}}
			onFailure={() => {
				if (opening) failure(opening.token);
			}}
		/>
	</div>
	{#if openingError || editor.error || editor.viewError || runtime.error || retrying}<p
			role="alert"
			class="p-4 text-center text-[13px] text-ink-muted"
		>
			We couldn’t refresh this contract.
			{#if reloadRecommended && !retrying}<button
					type="button"
					class="cursor-pointer underline"
					onclick={() => window.location.reload()}>Reload page</button
				>{:else}<button
					type="button"
					class="cursor-pointer underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
					disabled={retrying}
					onclick={retry}>{retrying ? 'Trying again…' : 'Try again'}</button
				>{/if}
		</p>{/if}
{:else if openingError || editor.error || editor.viewError || editor.metadata === null || runtime.error || retrying}
	<WorkspacePresentationReporter
		active={interactionAdmitted && !runtime.paused}
		outcome={retrying ? 'pending' : 'error'}
		revision={opening?.token}
	/>
	<main class="mx-auto max-w-2xl px-6 py-12 text-center text-[13px] leading-5">
		{#if editor.metadata === null}
			<h1 class="text-[13.5px] font-medium">Contract not found</h1>
			<p class="mt-2 text-ink-muted">This contract may have been deleted.</p>
		{:else}
			<p role="alert" class="text-[13.5px] font-medium">We couldn’t load this contract.</p>
			{#if reloadRecommended && !retrying}
				<Button variant="secondary" class="mt-4" onclick={() => window.location.reload()}
					>Reload page</Button
				>
			{:else}
				<Button variant="secondary" class="mt-4" disabled={retrying} onclick={retry}
					>{retrying ? 'Trying again…' : 'Try again'}</Button
				>
			{/if}
		{/if}
		<a href="/contracts" class="mt-6 block underline">Back to Contracts</a>
	</main>
{:else}<WorkspacePresentationReporter
		active={interactionAdmitted && !runtime.paused}
		outcome="pending"
		revision={opening?.token}
	/><DocumentSkeleton reserveReviewGutter label="Loading contract" />{/if}
