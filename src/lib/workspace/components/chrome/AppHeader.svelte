<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import { page } from '$app/state';
	import AppHeaderLayout from './AppHeaderLayout.svelte';
	import AccountMenu from './AccountMenu.svelte';
	import { useAccount, useViewerSession } from '$lib/workspace/state/viewer-session.svelte';
	import { useAccountContext } from '$lib/auth/state/account-context.svelte';
	import { useStartupPreview } from '$lib/data/startup/data';
	let { children, notice }: { children?: Snippet; notice?: Snippet } = $props();
	const owner = useAccountContext()!;
	const account = useAccount();
	const session = useViewerSession();
	const startup = useStartupPreview();
	const live = $derived(owner.workspace);
	const initial = $derived(startup()?.viewer);
	const eligibleInitial = $derived(
		initial &&
			!initial.needsInitialization &&
			initial.membership &&
			initial.company &&
			!initial.company.deletion
			? initial
			: undefined
	);
	const viewer = $derived(
		!session.closing && !owner.rejected
			? (live?.viewer ??
					account?.() ??
					(owner.hasLiveViewer(session.transportGeneration) ? undefined : eligibleInitial))
			: undefined
	);
	const hints = $derived(!session.closing && !owner.rejected ? page.data.layoutHints : null);
	const role = $derived(viewer?.membership?.role ?? hints?.role);
	const templateReady = $derived(
		viewer?.membership ? viewer.templateReady : (hints?.templateReady ?? false)
	);
	const profile = $derived(viewer?.membership && viewer.company ? viewer.profile : undefined);
	let element = $state<HTMLElement>();
	onMount(() => {
		const root = document.documentElement;
		const measure = () =>
			root.style.setProperty('--app-header-height', `${element!.getBoundingClientRect().height}px`);
		const observer = new ResizeObserver(measure);
		observer.observe(element!);
		measure();
		return () => {
			observer.disconnect();
			root.style.removeProperty('--app-header-height');
		};
	});
</script>

<AppHeaderLayout
	{role}
	permissions={viewer?.permissions}
	{templateReady}
	loading={!live}
	interactive={live?.capabilities.navigate ?? Boolean(eligibleInitial)}
	bind:element
	onWarmTemplate={() => {
		if (live?.capabilities.manageTemplate && live.viewer.templateReady) live.warm('/template');
	}}
	{notice}
	{children}
>
	{#snippet account()}
		<AccountMenu
			profile={profile
				? {
						name: profile.name ?? '',
						email: viewer?.profile.email ?? '',
						avatarUrl: profile.avatarUrl ?? null
					}
				: undefined}
			enabled={live?.capabilities.manageAccount ?? false}
			identity={live ? JSON.stringify(live.identity) : undefined}
			onSignOut={() => owner.workspace?.signOut() ?? Promise.resolve()}
		/>
	{/snippet}
</AppHeaderLayout>
