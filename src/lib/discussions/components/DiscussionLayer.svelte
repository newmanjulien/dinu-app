<script lang="ts">
	import { untrack } from 'svelte';
	import { loadComponent } from '$lib/data/state/component-loader.svelte';
	import PendingInteraction from '$lib/ui/PendingInteraction.svelte';
	import type { DocumentHighlightController } from '$lib/document/highlights/controller';
	import type { DiscussionStore } from '../state/discussion-store.svelte';
	import type DiscussionPanels from './DiscussionPanels.svelte';
	let {
		session,
		highlights,
		documentRoot,
		layout,
		renderRevision,
		domRevision,
		active = true,
		obscured = false,
		onActivate
	}: {
		session: DiscussionStore;
		highlights?: DocumentHighlightController;
		documentRoot?: HTMLElement | null;
		layout?: HTMLElement | null;
		renderRevision: unknown;
		domRevision: unknown;
		active?: boolean;
		obscured?: boolean;
		onActivate?: () => void;
	} = $props();
	type Activation = {
		id: string;
		restoreToDocument: boolean;
		session: DiscussionStore;
		policy: number;
		render: unknown;
	};
	let pending = $state.raw<Activation>();
	let panels = $state<DiscussionPanels>();
	let selection = $state.raw<{
		render: unknown;
		session: DiscussionStore;
		policy: number;
	}>();
	let pointer = $state<number | null>(null);
	const selectionAllowed = $derived(active && session.active && !obscured && !session.readOnly);
	const selectionCurrent = $derived(
		selectionAllowed &&
			selection?.render === renderRevision &&
			selection?.session === session &&
			selection?.policy === session.policyVersion
	);
	function current(request: Activation) {
		return (
			active &&
			session.active &&
			request.session === session &&
			request.policy === session.policyVersion &&
			request.render === renderRevision &&
			(request.id === 'composer'
				? Boolean(session.composer)
				: session.threads.some((thread) => thread.id === request.id))
		);
	}
	$effect(() => {
		if (pending && !current(pending)) pending = undefined;
	});
	const demand = $derived(
		Boolean(
			active &&
			session.active &&
			documentRoot &&
			layout &&
			(session.threads.length ||
				session.composer ||
				(session.authorized && session.readOnly && session.perspective() === 'buyer') ||
				selectionCurrent ||
				pending)
		)
	);
	const lazy = loadComponent(
		() => import('./DiscussionPanels.svelte'),
		() => demand,
		() => session
	);
	const Panels = $derived(lazy.component);
	export function activate(id: string, restoreToDocument = false) {
		const request = {
			id,
			restoreToDocument,
			session,
			policy: session.policyVersion,
			render: renderRevision
		};
		if (!current(request)) return;
		if (panels) panels.activate(id, restoreToDocument);
		else pending = request;
	}
	$effect(() => {
		const request = pending,
			implementation = panels;
		if (!request || !implementation || !current(request)) return;
		untrack(() => {
			pending = undefined;
			implementation.activate(request.id, request.restoreToDocument);
		});
	});
	function updateSelection() {
		if (pointer !== null) return;
		const native = window.getSelection();
		const range = native?.rangeCount ? native.getRangeAt(0) : undefined;
		selection =
			selectionAllowed &&
			native &&
			!native.isCollapsed &&
			range &&
			documentRoot?.contains(range.startContainer) &&
			documentRoot.contains(range.endContainer)
				? { render: renderRevision, session, policy: session.policyVersion }
				: undefined;
	}
	let observedPolicy = untrack(() => session.policyVersion);
	let observedSession = untrack(() => session);
	$effect(() => {
		if (Panels) return;
		const policy = session.policyVersion,
			owner = session;
		if (policy !== observedPolicy || owner !== observedSession) {
			observedPolicy = policy;
			observedSession = owner;
			selection = undefined;
			pointer = null;
			window.getSelection()?.removeAllRanges();
		}
	});
	$effect(() => {
		if (Panels || selectionAllowed) return;
		selection = undefined;
		pointer = null;
		const native = window.getSelection();
		const range = native?.rangeCount ? native.getRangeAt(0) : undefined;
		if (
			range &&
			documentRoot?.contains(range.startContainer) &&
			documentRoot.contains(range.endContainer)
		)
			native?.removeAllRanges();
	});
	$effect(() => {
		if (Panels || !selectionAllowed || !documentRoot) return;
		const down = (event: PointerEvent) => {
			if (event.isPrimary && event.button === 0 && documentRoot?.contains(event.target as Node)) {
				pointer = event.pointerId;
				selection = undefined;
			}
		};
		const up = (event: PointerEvent) => {
			if (pointer === event.pointerId) {
				pointer = null;
				updateSelection();
			}
		};
		const cancel = () => {
			pointer = null;
			selection = undefined;
		};
		document.addEventListener('selectionchange', updateSelection);
		document.addEventListener('pointerdown', down);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', cancel);
		window.addEventListener('blur', cancel);
		untrack(updateSelection);
		return () => {
			document.removeEventListener('selectionchange', updateSelection);
			document.removeEventListener('pointerdown', down);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', cancel);
			window.removeEventListener('blur', cancel);
		};
	});
</script>

{#if Panels}
	<Panels
		bind:this={panels}
		{session}
		{highlights}
		{documentRoot}
		{layout}
		{renderRevision}
		{domRevision}
		{active}
		{obscured}
		readInitialSelection={selectionCurrent}
		initialSelectionPointer={pointer}
		{onActivate}
	/>
{:else if demand}
	<PendingInteraction
		active={selectionCurrent || Boolean(pending)}
		reference={documentRoot ?? undefined}
		preserveSelection
		failed={lazy.failed}
		retrying={lazy.retrying}
		reloadRecommended={lazy.reloadRecommended}
		label="Discussions"
		onRetry={lazy.retry}
		onClose={(reason) => {
			pending = undefined;
			selection = undefined;
			if (reason !== 'outside-pointer') window.getSelection()?.removeAllRanges();
		}}
	/>
	{#if lazy.failed && !selectionCurrent && !pending}
		<div role="alert" class="px-4 py-2 text-xs text-danger">
			Discussions are unavailable.
			<button type="button" class="underline" disabled={lazy.retrying} onclick={lazy.retry}
				>Retry</button
			>
		</div>
	{/if}
{/if}
