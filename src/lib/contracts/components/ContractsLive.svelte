<script lang="ts">
	import { onMount, onDestroy, untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { navigating } from '$app/state';
	import { useConvexClient } from 'convex-svelte';
	import type { ConvexClient } from 'convex/browser';
	import { api } from '../../../convex/_generated/api';
	import { useViewer, useViewerSession } from '$lib/workspace/state/viewer-session.svelte';
	import { useAccountContext } from '$lib/auth/state/account-context.svelte';
	import {
		useWorkspaceLiveServices,
		type WorkspaceActions
	} from '$lib/workspace/state/live.svelte';
	import { getWorkspaceDestinations } from '$lib/workspace/state/context.svelte';
	import { useReadPaginatedQuery } from '$lib/data/state/read-paginated-query.svelte';
	import { useCompanySetup } from '$lib/workspace/state/company-setup/company-setup.svelte';
	import { setInteractionOwner } from '$lib/ui/interactions';
	import { getContractSnapshotCache } from '$lib/contracts/snapshot-cache';
	import type { createVisibleContractWarming } from '$lib/contracts/state/visible-contracts.svelte';
	import { useWorkspacePresentation } from '$lib/workspace/state/presentation.svelte';
	import { loadModule } from '$lib/data/state/component-loader.svelte';
	import type { Action } from 'svelte/action';
	import type { SavedContractCard } from '$lib/contracts/card';
	import { getWorkspaceFeedback } from '$lib/workspace/state/chrome/workspace-feedback.svelte';
	import { getBuyerLinkCopyFeedback } from '$lib/buyer/state/copy-feedback.svelte';
	import { BuyerLinkController } from '$lib/buyer/state/links.svelte';
	import LinkActivityPanel from '$lib/buyer/components/LinkActivityPanel.svelte';
	import type {
		BuyerLinkActions,
		BuyerLinkAuthority,
		BuyerActivityPanelProps
	} from '$lib/buyer/card-actions';
	import type { Id } from '../../../convex/_generated/dataModel';
	import type { ContractsLive } from '../live';
	import { recordStartup } from '$lib/data/startup/perf';
	import Button from '$lib/ui/Button.svelte';
	import PlusIcon from 'phosphor-svelte/lib/PlusIcon';
	import { useContractsSearch } from '../state/search.svelte';

	// This route contributes scoped services. Cards render only in the persistent frame.
	setInteractionOwner(Symbol('contracts'));
	const viewer = useViewer();
	const session = useViewerSession();
	const owner = useAccountContext()!;
	const services = useWorkspaceLiveServices();
	const destinations = getWorkspaceDestinations();
	const contractsSearch = useContractsSearch()!;
	const searchState = $derived(contractsSearch.current);
	const search = $derived(searchState?.value ?? '');
	const query = $derived(searchState?.query ?? '');
	const settled = $derived(search.trim() === query);
	const setup = useCompanySetup();
	const client = useConvexClient();
	const cache = getContractSnapshotCache(client);
	const feedback = getWorkspaceFeedback();
	const copies = getBuyerLinkCopyFeedback();
	const generation = () => session.transportGeneration;
	let alive = true;
	const canAct = () =>
		alive &&
		owner.workspace?.home === contribution &&
		Boolean(owner.workspace?.capabilities.navigate && !viewer().company.deletion);
	const presentation = useWorkspacePresentation()!;
	let warming = $state.raw<ReturnType<typeof createVisibleContractWarming>>();
	let visibleLimit = $state(4);
	let expandedBrowse = $state(false);
	let presentationPending = $state(true);
	const warmingCode = loadModule(
		() => import('$lib/contracts/state/visible-contracts.svelte'),
		() => canAct() && !presentationPending && presentation.canStart(),
		() => owner.workspace
	);
	$effect(() => {
		const handle = owner.workspace;
		const code = warmingCode.module;
		if (!handle || !code || !destinations || !canAct()) return;
		const current = untrack(() =>
			code.createVisibleContractWarming({
				destinations,
				current: () => owner.workspace === handle && canAct(),
				canStart: () => !navigating.to && presentation.canStart()
			})
		);
		untrack(() => (warming = current));
		return () => {
			current.destroy();
			if (untrack(() => warming) === current) warming = undefined;
		};
	});
	const observe: Action<HTMLElement, SavedContractCard> = (node, card) => {
		let attached: typeof warming;
		let observation: ReturnType<Action<HTMLElement, SavedContractCard>>;
		const stop = $effect.root(() => {
			$effect(() => {
				const current = warming;
				untrack(() => {
					attached = current;
					observation = current?.observe(node, card);
				});
				return () => {
					observation?.destroy?.();
					observation = undefined;
				};
			});
		});
		return {
			update(next) {
				card = next;
				if (attached === warming) observation?.update?.(next);
			},
			destroy: stop
		};
	};
	let activeQuery = $state<string>();
	$effect(() => {
		if (settled) activeQuery = query;
	});
	const browse = useReadPaginatedQuery(
		api.contracts.contracts.browse,
		() =>
			!canAct() || activeQuery === undefined || (!activeQuery && !expandedBrowse)
				? 'skip'
				: { search: activeQuery },
		{ initialNumItems: 24 },
		generation
	);
	$effect(() => {
		if (
			canAct() &&
			settled &&
			activeQuery === search.trim() &&
			browse.current &&
			browse.status === 'CanLoadMore' &&
			!browse.error &&
			browse.results.length < visibleLimit
		)
			browse.loadMore(24);
	});
	function createController(
		id: Id<'contracts'>,
		token: () => string | null | undefined,
		authority: BuyerLinkAuthority,
		operationCurrent: () => boolean,
		onDispatch?: () => void
	) {
		const handle = owner.workspace;
		if (!handle || !authority.current() || !operationCurrent()) return;
		const current = () => owner.workspace === handle && authority.current() && operationCurrent();
		function invoke<T>(operation: (actions: WorkspaceActions) => T): T {
			if (!current()) throw new Error('Link operation retired.');
			const result = handle!.withActions(operation);
			if (result === undefined) throw new Error('Link operation retired.');
			return result;
		}
		// Every read/action/reservation crosses the captured bridge again after awaits.
		const scopedClient: Pick<ConvexClient, 'query' | 'action' | 'connectionState'> = {
			query: (query, args) => invoke(({ client }) => client.query(query, args)),
			action: (action, args) =>
				invoke(({ client }) => {
					onDispatch?.();
					return client.action(action, args);
				}),
			connectionState: () => invoke(({ client }) => client.connectionState())
		};
		return handle.withActions(
			() =>
				new BuyerLinkController(
					scopedClient,
					{ reserveForLink: (id) => invoke(({ editors }) => editors.reserveForLink(id)) },
					handle.viewer.membership.id,
					id,
					authority.copied,
					token,
					current
				)
		);
	}
	function captureLinkAuthority(): BuyerLinkAuthority | undefined {
		const handle = owner.workspace;
		if (!handle || !canAct() || navigating.to) return;
		const capturedGeneration = handle.identity.generation;
		const current = () =>
			canAct() &&
			!navigating.to &&
			owner.workspace === handle &&
			generation() === capturedGeneration;
		return handle.withActions(() => ({
			current,
			copied: (created: boolean) => {
				if (current()) handle.withActions(() => copies.show(created));
			},
			showError: (message: string) => {
				if (current()) handle.withActions(() => copies.showError(message));
			}
		}));
	}
	const cardActions: BuyerLinkActions = {
		capture: captureLinkAuthority,
		activityPanel,
		createController
	};

	type SetupLink = {
		id: Id<'contracts'>;
		controller: BuyerLinkController;
		authority: BuyerLinkAuthority;
		dispatched: boolean;
		current(): boolean;
	};
	let setupLinks = $state.raw<SetupLink>();
	let setupOperation = $state.raw<{ entry: SetupLink; dispatched: boolean; current(): boolean }>();
	let setupRevision = 0;
	const canCreateSetupLink = () => {
		const progress = setup.live.currentData;
		return (
			canAct() &&
			!navigating.to &&
			!setup.complete &&
			progress?.complete === false &&
			progress.nextStep === 'buyer-link' &&
			Boolean(progress.contractId)
		);
	};
	function retireSetupLink() {
		setupRevision++;
		setupOperation = undefined;
		setupLinks?.controller.destroy();
		setupLinks = undefined;
	}
	async function createSetupLink() {
		const progress = setup.live.currentData;
		if (!canCreateSetupLink() || !progress?.contractId) return;
		const id = progress.contractId;
		if (setupLinks && (!setupLinks.current() || setupLinks.id !== id)) retireSetupLink();
		if (setupOperation || setupLinks?.controller.busy) return;
		if (!setupLinks) {
			const authority = captureLinkAuthority();
			if (!authority) return;
			let entry: SetupLink | undefined;
			const current = () => {
				if (!authority.current()) return false;
				const next = setup.live.currentData;
				if (!next) return false;
				if (
					!setup.complete &&
					!next.complete &&
					next.nextStep === 'buyer-link' &&
					next.contractId === id
				)
					return true;
				// A dispatched link may advance the checklist before its response arrives.
				// Earlier steps or a different buyer-link target still retire the operation.
				return Boolean(
					entry &&
					setupOperation?.entry === entry &&
					setupOperation.dispatched &&
					(next.complete ||
						next.nextStep === 'integrations' ||
						next.nextStep === 'team' ||
						next.nextStep === null)
				);
			};
			const controller = createController(
				id,
				() => {
					const token = owner.workspace?.lists.home.currentData?.page.find(
						(card) => card._id === id
					)?.buyerLinkToken;
					return typeof token === 'string' ? token : undefined;
				},
				{
					...authority,
					copied: (created) => {
						if (current()) authority.copied(created);
					}
				},
				current,
				() => {
					if (!canCreateSetupLink() || setup.live.currentData?.contractId !== id) {
						retireSetupLink();
						throw new Error('Setup link operation retired.');
					}
					if (entry && setupOperation?.entry === entry) {
						entry.dispatched = true;
						setupOperation.dispatched = true;
					}
				}
			);
			if (!controller) return;
			entry = { id, controller, authority, dispatched: false, current };
			setupLinks = entry;
		}
		const entry = setupLinks;
		const revision = ++setupRevision;
		const operation = {
			entry,
			dispatched: entry.dispatched,
			current: (): boolean =>
				setupRevision === revision &&
				setupLinks === entry &&
				setupOperation === operation &&
				entry.current()
		};
		setupOperation = operation;
		try {
			await entry.controller.copy(operation.current);
			if (operation.current() && entry.controller.error) {
				entry.authority.showError(entry.controller.error);
			}
			if (!entry.controller.error) entry.dispatched = false;
		} finally {
			if (setupOperation === operation) setupOperation = undefined;
		}
	}
	const contribution: ContractsLive = {
		get browsing() {
			return Boolean(activeQuery) || expandedBrowse;
		},
		get query() {
			return activeQuery;
		},
		browse,
		creationButton,
		cardActions,
		get canCreateSetupLink() {
			return canCreateSetupLink();
		},
		get setupBusy() {
			return setupLinks?.current() ? setupLinks.controller.busy : null;
		},
		createSetupLink() {
			void createSetupLink();
		},
		observe,
		statusFor: (id) => feedback.statusFor(id),
		isDeleted: (id) => cache.isDeleted(id),
		showMore(limit) {
			if (canAct()) {
				visibleLimit = limit;
				expandedBrowse = true;
			}
		},
		present(limit, pending) {
			if (!alive) return;
			if (limit !== undefined) visibleLimit = limit;
			presentationPending = pending;
		},
		warm(id) {
			if (canAct()) warming?.warm(id);
		},
		cool(id) {
			if (alive) warming?.cool(id);
		}
	};
	services.home = contribution;
	$effect(() => {
		if (setupLinks && !setupLinks.current()) untrack(retireSetupLink);
	});
	$effect(() => {
		const current = warming;
		const searching = Boolean(search.trim());
		const pending = presentationPending || !canAct() || Boolean(navigating.to);
		untrack(() => {
			current?.searching(searching);
			current?.pending(pending);
		});
	});

	onDestroy(() => {
		alive = false;
		if (services.home === contribution) services.home = undefined;
		retireSetupLink();
		warming?.destroy();
	});
	const canCreateContract = $derived(
		Boolean(canAct() && owner.workspace?.capabilities.createContract)
	);
	function prepareCreation() {
		if (canCreateContract && !navigating.to) destinations?.prepare('/contracts/new');
	}
	onMount(() => recordStartup('contracts-admitted'));
</script>

{#snippet creationButton()}
	<Button
		href={canCreateContract ? resolve('/contracts/new') : undefined}
		disabled={!canCreateContract}
		onpointerenter={prepareCreation}
		onpointerdown={prepareCreation}
		onfocus={prepareCreation}
		title={canCreateContract
			? undefined
			: viewer().templateReady
				? 'An admin must add instructions to your company’s template.'
				: 'An admin must set up your company’s template.'}
	>
		<PlusIcon class="size-[15px]" aria-hidden="true" />New contract
	</Button>
{/snippet}

{#snippet activityPanel(props: BuyerActivityPanelProps)}
	{@const handle = owner.workspace}
	{#if props.authority.current()}
		<LinkActivityPanel
			{...props}
			{client}
			{generation}
			withClient={(operation) =>
				props.authority.current()
					? handle?.withActions(({ client }) => operation(client))
					: undefined}
		/>
	{/if}
{/snippet}
