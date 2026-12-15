<script lang="ts">
	import UtilityRail from '$lib/workspace/components/chrome/UtilityRail.svelte';
	import {
		loadDocumentSearch,
		type DocumentToolControls,
		type SearchToolControls,
		type ToolState,
		type ToolStates
	} from './document-tools';
	import { loadComponent } from '$lib/data/state/component-loader.svelte';
	import { afterPaint } from '$lib/document/runtime/scheduler';
	import HelpModal from '$lib/help/HelpModal.svelte';
	import type { HelpSession } from '$lib/help/session.svelte';
	import {
		getOptionalDocumentWorkspace,
		type DocumentWorkspace
	} from '$lib/document/runtime/workspace-context';
	import { getInteractionOwner } from '$lib/ui/interactions';
	let {
		active = true,
		helpReady,
		help,
		helpHosted = false,
		onDownload,
		downloadReason = null,
		downloadState,
		settingsHref,
		workspace,
		interactionOwner,
		onTools
	}: {
		active?: boolean;
		helpReady: boolean;
		help: HelpSession;
		helpHosted?: boolean;
		onDownload?: () => void;
		downloadReason?: string | null;
		downloadState?: ToolState;
		settingsHref?: string;
		workspace?: DocumentWorkspace;
		interactionOwner?: symbol;
		onTools?: (tools: DocumentToolControls) => () => void;
	} = $props();
	const contextWorkspace = getOptionalDocumentWorkspace();
	const contextOwner = getInteractionOwner();
	const document = $derived(workspace ?? contextWorkspace);
	const owner = $derived(interactionOwner ?? contextOwner);
	const documentAvailable = $derived(
		Boolean(
			active &&
			document?.viewer.pagesVisible &&
			!document.source.issue &&
			!document.renderer.error &&
			!document.viewer.preparationBlocked
		)
	);
	// The route or buyer shell owns automatic admission; the button can work before pages do.
	const helpEnabled = $derived(active && help.resolved);
	$effect(() => {
		if (!helpHosted && helpReady && documentAvailable) help.considerAutomatic();
	});
	$effect(() => {
		if (!active && !helpHosted) help.close();
	});
	function openHelp() {
		if (helpEnabled) help.openManually();
	}
	const searchReady = $derived(Boolean(documentAvailable && document?.viewer.displayedSnapshot));
	let searchDemanded = $state(false);
	let searchIdleReady = $state(false);
	let pendingSearchTrigger = $state<HTMLButtonElement | 'keyboard' | null>(null);
	$effect(() => {
		if (!active) {
			pendingSearchTrigger = null;
			return;
		}
		if (!documentAvailable || searchDemanded || searchIdleReady) return;
		const abort = new AbortController();
		void afterPaint(abort.signal)
			.then(() => {
				if (!abort.signal.aborted && active && documentAvailable) searchIdleReady = true;
			})
			.catch(() => {});
		return () => abort.abort();
	});
	$effect(() => {
		if (!active || searchDemanded || searchIdleReady) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				(event.metaKey || event.ctrlKey) &&
				!event.altKey &&
				!event.shiftKey &&
				event.key.toLowerCase() === 'f'
			) {
				if (!searchReady || search.failed) return;
				event.preventDefault();
				searchDemanded = true;
				pendingSearchTrigger = 'keyboard';
			}
		};
		window.addEventListener('keydown', onKeyDown, true);
		return () => window.removeEventListener('keydown', onKeyDown, true);
	});
	const search = loadComponent(
		loadDocumentSearch,
		() => active && (searchDemanded || searchIdleReady)
	);
	const Search = $derived(search.component);
	let controls = $state.raw<SearchToolControls>();
	let desktop = $state<HTMLElement>();
	let mobile = $state<HTMLElement>();
	$effect(() => controls?.setRails(desktop, mobile));
	$effect(() => {
		if (!controls || !controls.searchEnabled || !pendingSearchTrigger) return;
		const trigger = pendingSearchTrigger;
		pendingSearchTrigger = null;
		controls.onSearchToggle(trigger === 'keyboard' ? undefined : trigger);
	});
	function toggleSearch(button?: HTMLButtonElement) {
		if (controls) {
			controls.onSearchToggle(button);
			return;
		}
		if (!searchReady || search.failed) return;
		searchDemanded = true;
		pendingSearchTrigger = button ?? 'keyboard';
	}
	const searchEnabled = $derived(
		controls ? controls.searchEnabled : Boolean(searchReady && !search.failed)
	);
	const states = $derived<ToolStates>({
		search: {
			applicability: 'present',
			// A visible disabled Search button does not hold back independent tools.
			display: search.failed ? 'failed' : 'ready',
			enabled: searchEnabled,
			retry: search.retry
		},
		download: downloadState ?? {
			applicability: onDownload ? 'present' : 'absent',
			display: 'ready',
			enabled: !downloadReason
		},
		settings: {
			applicability: settingsHref ? 'present' : 'absent',
			display: 'ready',
			enabled: true
		},
		help: { applicability: 'present', display: 'ready', enabled: helpEnabled }
	});
	$effect(() => {
		if (!onTools || !active) return;
		return onTools({
			owner,
			get searchOpen() {
				return controls?.searchOpen ?? false;
			},
			searchEnabled,
			helpEnabled,
			states,
			onSearchToggle: toggleSearch,
			onOpenHelp: openHelp,
			closePanel: (restore) => controls?.closePanel(restore),
			setRails: (first, second) => {
				desktop = first;
				mobile = second;
			}
		});
	});
</script>

{#if Search && document}
	<Search
		{active}
		workspace={document}
		interactionOwner={owner}
		onControls={(value) => {
			controls = value;
			return () => {
				if (controls === value) controls = undefined;
			};
		}}
	/>
{/if}
{#if !onTools}
	<UtilityRail
		{states}
		interactionOwner={owner}
		searchOpen={controls?.searchOpen ?? false}
		bind:desktopElement={desktop}
		bind:mobileElement={mobile}
		{searchEnabled}
		onSearchToggle={toggleSearch}
		{helpEnabled}
		helpLabel={help.title}
		{onDownload}
		{downloadReason}
		{settingsHref}
		onOpenHelp={openHelp}
	/>
{/if}
{#if !helpHosted && helpEnabled && help.open}
	<HelpModal {help} onClose={() => help.close()} />
{/if}
