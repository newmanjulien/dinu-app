<script lang="ts">
	import { useWorkspacePresentation } from '$lib/workspace/state/presentation.svelte';
	import WorkspacePresentationReporter from '$lib/workspace/components/WorkspacePresentationReporter.svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import {
		getWorkspaceRuntime,
		getWorkspaceDestinations
	} from '$lib/workspace/state/context.svelte';
	import { loadComponent } from '$lib/data/state/component-loader.svelte';
	import { useViewerSession } from '$lib/workspace/state/viewer-session.svelte';
	import HubSpotDealPicker from '../../integrations/components/HubSpotDealPicker.svelte';
	import TextInput from '$lib/ui/TextInput.svelte';
	import { onDestroy, untrack, tick } from 'svelte';
	import { loadContractCreation } from '$lib/workspace/destination-code';
	import { useHubSpotDeals } from '$lib/integrations/state/hubspot-deals.svelte';
	import { getTemplateSource } from '$lib/playbook/state/template-source.svelte';
	import ModalShell from '$lib/ui/ModalShell.svelte';
	import Button from '$lib/ui/Button.svelte';
	import type { ContractCreationInput } from '$lib/contracts/saved';
	import type { Id } from '../../../convex/_generated/dataModel';
	let {
		onOpen,
		onCreate = () => {},
		onPrepareSaved,
		previewFailed = false,
		previewRetrying = false,
		previewReloadRecommended = false,
		onRetryPreview = () => {}
	}: {
		onOpen: (id: Id<'contracts'>) => Promise<boolean>;
		onCreate?: () => void;
		onPrepareSaved: (id: Id<'contracts'>) => void;
		previewFailed?: boolean;
		previewRetrying?: boolean;
		previewReloadRecommended?: boolean;
		onRetryPreview?: () => void;
	} = $props();
	const runtime = getWorkspaceRuntime();
	const presentation = useWorkspacePresentation();
	const session = useViewerSession();
	const hubspot = useHubSpotDeals();
	const templateSource = getTemplateSource();
	const connection = hubspot.connection;
	const destinations = getWorkspaceDestinations();
	const releaseSource = destinations?.retain('/contracts/new');
	// Provider demand belongs to this admitted mounted form, never speculative destination intent.
	const releaseOpening = hubspot.retainOpening();
	onDestroy(() => {
		releaseOpening();
		releaseSource?.();
	});
	const creation = loadComponent(
		loadContractCreation,
		() => true,
		() => session.transportGeneration
	);
	const ContractCreation = $derived(creation.component);
	let controller = $state<{ submit: (input?: ContractCreationInput) => Promise<void> }>();
	let createdId = $state<Id<'contracts'> | null>(null);
	let busy = $state(false);
	let locked = $state(false);
	let selectedDeal = $state<{ id: string; name: string } | null>(null);
	let error = $state<string | null>(null);
	let deleted = $state(false);
	let dialogOpen = $state(false);
	$effect(() => {
		if (busy) return destinations?.holdForeground();
	});
	let dealsPending = $state(true);
	let selectionEligible = $state(false);
	type Mode = 'manual' | 'deal';
	const modeFor = (value: typeof connection.data): Mode | undefined =>
		!value
			? undefined
			: value.status === 'uninstalled' || value.status === 'uninstalling'
				? 'manual'
				: 'deal';
	const currentMode = $derived(
		!connection.isLoading && !connection.error ? modeFor(connection.data) : undefined
	);
	let formMode = $state<Mode | undefined>(untrack(() => modeFor(hubspot.displayConnection)));
	let name = $state('');
	let validation = $state<string | null>(null);
	let nameInput = $state<HTMLInputElement>();
	let dealPanel = $state<HTMLDivElement>();
	const focused: Partial<Record<Mode, HTMLElement>> = {};
	const formId = $props.id();
	$effect(() => {
		const next = modeFor(hubspot.displayConnection);
		if (!next || locked || createdId || deleted) return;
		untrack(() => {
			formMode = next;
		});
	});
	$effect(() => {
		if (!formMode || !dialogOpen) return;
		// The mounted picker acquires its exact IDs in this flush before temporary
		// opening ownership releases; searches then own only their actual candidates.
		void tick().then(() => releaseOpening?.());
	});
	$effect(() => {
		if (!dialogOpen || !formMode) return;
		const mode = formMode;
		void tick().then(() => {
			const previous = focused[mode];
			const target =
				previous?.isConnected && !previous.matches(':disabled')
					? previous
					: mode === 'manual'
						? nameInput
						: dealPanel?.querySelector<HTMLInputElement>('input');
			target?.focus({ preventScroll: true });
		});
	});
	const existingAttempt = $derived(deleted || Boolean(createdId) || locked);
	const canSubmit = $derived(
		!busy &&
			Boolean(controller) &&
			(existingAttempt ||
				Boolean(
					currentMode &&
					currentMode === formMode &&
					(formMode === 'manual' ||
						(selectedDeal &&
							selectionEligible &&
							connection.data?.status === 'connected' &&
							connection.data.configured))
				))
	);
	const presentationOutcome = $derived(
		busy
			? 'pending'
			: creation.failed || error || connection.error
				? 'error'
				: dialogOpen && controller && currentMode && (currentMode === 'manual' || !dealsPending)
					? 'success'
					: 'pending'
	);
	beforeNavigate((navigation) => {
		if (session.closing) return;
		if (session.blocked && !navigation.willUnload) {
			navigation.cancel();
			return;
		}
		if (busy && navigation.to?.url.pathname !== `/contracts/${createdId}`) navigation.cancel();
	});
	async function cancel() {
		if (busy) return;
		try {
			await goto('/contracts');
		} catch {
			error = 'We couldn’t return to Contracts. Try again.';
		}
	}
	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!canSubmit || session.blocked || session.closing) return;
		if (deleted) return cancel();
		if (createdId || locked) return controller?.submit();
		if (formMode === 'manual' && currentMode === 'manual') {
			if (!name.trim()) {
				validation = 'Enter a contract name.';
				nameInput?.focus();
				return;
			}
			validation = null;
			return controller?.submit({ kind: 'manual', name: name.trim() });
		}
		if (
			formMode === 'deal' &&
			currentMode === 'deal' &&
			selectedDeal &&
			selectionEligible &&
			connection.data?.status === 'connected' &&
			connection.data.configured &&
			connection.data.connectionId
		)
			await controller?.submit({
				kind: 'deal',
				dealId: selectedDeal.id,
				connectionId: connection.data.connectionId
			});
	}
</script>

{#snippet creationError()}
	{#if creation.failed || error}
		<p role="alert" class="mt-3 text-sm text-danger">
			{creation.failed ? 'We couldn’t load contract creation. Try again.' : error}
		</p>
	{/if}
{/snippet}

{#if ContractCreation}
	<ContractCreation
		bind:this={controller}
		bind:createdId
		bind:busy
		bind:locked
		bind:error
		bind:deleted
		{onOpen}
		{onCreate}
		{onPrepareSaved}
		onDealConflict={(dealId) => {
			if (selectedDeal?.id === dealId) selectedDeal = null;
		}}
	/>
{/if}
<WorkspacePresentationReporter active={!runtime.paused} outcome={presentationOutcome} />
<ModalShell
	open={!runtime.paused}
	title={formMode === 'manual'
		? 'Name your contract'
		: formMode === 'deal'
			? 'Choose a HubSpot deal'
			: 'Create a contract'}
	onOpen={() => (dialogOpen = true)}
	onClose={() => void cancel()}
	dismissible={!busy}
	showCloseButton={false}
	closeOnBackdrop={false}
>
	<form id={formId} onsubmit={(event) => void submit(event)}>
		<div
			hidden={formMode !== 'manual'}
			inert={formMode !== 'manual'}
			onfocusin={(event) => {
				if (event.target instanceof HTMLElement) focused.manual = event.target;
			}}
		>
			<label class="mb-2 block text-sm" for={`${formId}-name`}>Contract name</label>
			<TextInput
				bind:element={nameInput}
				id={`${formId}-name`}
				bind:value={name}
				oninput={() => (validation = null)}
				disabled={busy || existingAttempt}
				maxlength={200}
				autocomplete="organization"
				aria-invalid={Boolean(validation)}
			/>
			{#if validation}<p role="alert" class="mt-3 text-sm text-danger">{validation}</p>{/if}
		</div>
		<div
			bind:this={dealPanel}
			hidden={formMode !== 'deal'}
			inert={formMode !== 'deal'}
			onfocusin={(event) => {
				if (event.target instanceof HTMLElement) focused.deal = event.target;
			}}
		>
			<HubSpotDealPicker
				bind:selected={selectedDeal}
				bind:pending={dealsPending}
				bind:selectionEligible
				active={formMode === 'deal'}
				disabled={busy || existingAttempt}
			/>
		</div>
		{#if connection.error || connection.retrying}<p role="alert" class="mt-3 text-sm text-danger">
				We couldn’t check your HubSpot installation.
				<button
					type="button"
					class="cursor-pointer underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
					disabled={connection.retrying}
					onclick={() => connection.retry?.()}
					>{connection.retrying ? 'Trying again…' : 'Try again'}</button
				>
			</p>{/if}
		{@render creationError()}
		{#if previewFailed || previewRetrying}
			<p role="alert" class="mt-3 text-sm text-danger">
				We couldn’t load the contract wording.
				{#if previewReloadRecommended && !previewRetrying}
					<button
						type="button"
						class="cursor-pointer underline"
						onclick={() => window.location.reload()}>Reload page</button
					>
				{:else}
					<button
						type="button"
						class="cursor-pointer underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
						disabled={previewRetrying}
						onclick={() => {
							if (templateSource.read.error) templateSource.read.retry();
							onRetryPreview();
						}}>{previewRetrying ? 'Trying again…' : 'Try again'}</button
					>
				{/if}
			</p>
		{/if}
		{#if creation.failed || creation.retrying}
			{#if creation.reloadRecommended && !creation.retrying}
				<button
					type="button"
					class="mt-2 cursor-pointer text-sm underline"
					onclick={() => window.location.reload()}>Reload page</button
				>
			{:else}
				<button
					type="button"
					class="mt-2 cursor-pointer text-sm underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
					disabled={creation.retrying}
					onclick={() => {
						presentation?.restart();
						creation.retry();
					}}>{creation.retrying ? 'Trying again…' : 'Try again'}</button
				>
			{/if}
		{/if}
	</form>
	{#snippet footer()}<div class="ml-auto flex gap-2">
			<Button variant="secondary" disabled={busy} onclick={() => void cancel()}>Cancel</Button>
			<Button type="submit" form={formId} disabled={!canSubmit}>
				{busy
					? createdId
						? 'Opening…'
						: 'Creating…'
					: deleted
						? 'Back to Contracts'
						: createdId
							? 'Open contract'
							: locked
								? 'Retry creation'
								: 'Create contract'}
			</Button>
		</div>{/snippet}
</ModalShell>
