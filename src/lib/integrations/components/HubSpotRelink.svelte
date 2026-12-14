<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { useConvexClient } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api';
	import type { Id } from '../../../convex/_generated/dataModel';
	import type { Infer } from 'convex/values';
	import type { hubspotLink } from '../../../convex/hubspot/lib/validators';
	import { useViewer, useViewerSession } from '$lib/workspace/state/viewer-session.svelte';
	import ModalShell from '$lib/ui/ModalShell.svelte';
	import Button from '$lib/ui/Button.svelte';
	import HubSpotDealPicker from './HubSpotDealPicker.svelte';
	import { apiErrorMessage } from '$lib/data/convex-error';
	import {
		isHubSpotDealConflict,
		isHubSpotInstallationRetired
	} from '$lib/integrations/hubspot-refusals';
	import { useHubSpotDeals } from '$lib/integrations/state/hubspot-deals.svelte';
	let {
		contractId,
		link,
		onClose
	}: { contractId: Id<'contracts'>; link?: Infer<typeof hubspotLink>; onClose: () => void } =
		$props();
	const client = useConvexClient(),
		viewer = useViewer(),
		session = useViewerSession();
	let mounted = true;
	onDestroy(() => {
		mounted = false;
	});
	const expectedGeneration = untrack(() => link?.generation ?? null);
	const connection = useHubSpotDeals().connection;
	const currentLink = $derived(
		Boolean(
			link &&
			link.connectionId === connection.data?.connectionId &&
			link.accountId === connection.data?.accountId
		)
	);
	let selected = $state<{ id: string; name: string } | null>(null),
		busy = $state(false),
		error = $state<string | null>(null);
	let request = $state.raw<{
		operationId: string;
		dealId: string;
		expectedConnectionId: Id<'hubspotConnections'>;
	} | null>(null);
	let selectionEligible = $state(false);
	let deleted = $state(false);
	const canSubmit = $derived(
		!busy && !deleted && Boolean(request || (selected && selectionEligible))
	);
	async function submit() {
		if (!mounted || !canSubmit) return;
		const generation = session.transportGeneration;
		const membershipId = viewer().membership.id;
		if (!request) {
			const expectedConnectionId = connection.data?.connectionId;
			if (!selected || !selectionEligible || !expectedConnectionId) return;
			request = { operationId: crypto.randomUUID(), dealId: selected.id, expectedConnectionId };
		}
		const currentRequest = request;
		busy = true;
		error = null;
		try {
			const result = await client.action(api.hubspot.deals.link, {
				membershipId,
				contractId,
				expectedGeneration,
				...currentRequest
			});
			if (
				!mounted ||
				session.transportGeneration !== generation ||
				viewer().membership.id !== membershipId
			)
				return;
			if (result.status === 'deleted') {
				deleted = true;
				error = 'This contract was deleted. Close this dialog to continue.';
				return;
			}
			onClose();
		} catch (cause) {
			if (
				!mounted ||
				session.transportGeneration !== generation ||
				viewer().membership.id !== membershipId
			)
				return;
			if (
				request === currentRequest &&
				(isHubSpotDealConflict(cause) || isHubSpotInstallationRetired(cause))
			) {
				if (selected?.id === currentRequest.dealId) selected = null;
				request = null;
			}
			error = apiErrorMessage(cause, 'We couldn’t update this HubSpot link. Try again.');
		} finally {
			if (mounted) busy = false;
		}
	}
</script>

<ModalShell
	open
	title={currentLink ? 'Link another deal' : 'Link a HubSpot deal'}
	{onClose}
	dismissible={!busy}
>
	<p class="mb-4 text-sm text-ink-muted">
		Your contract will be renamed to match the selected deal’s name. Future activity will sync to
		that deal.
	</p>
	<HubSpotDealPicker
		bind:selected
		bind:selectionEligible
		{contractId}
		disabled={busy || Boolean(request) || deleted}
	/>
	{#if error}<p role="alert" class="mt-3 text-sm text-danger">{error}</p>{/if}
	{#snippet footer()}<div class="ml-auto flex gap-2">
			<Button variant="secondary" disabled={busy} onclick={onClose}
				>{deleted ? 'Close' : 'Cancel'}</Button
			><Button disabled={!canSubmit} onclick={() => void submit()}
				>{busy ? 'Linking…' : 'Link deal'}</Button
			>
		</div>{/snippet}
</ModalShell>
