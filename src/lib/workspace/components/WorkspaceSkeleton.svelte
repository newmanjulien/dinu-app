<script lang="ts">
	import { page } from '$app/state';
	import type { Snippet } from 'svelte';
	import { describeRoute } from '../routes';
	import { permissionsForState, resolveWorkspaceRoute } from '../admission';
	import SkeletonBlock from '$lib/ui/SkeletonBlock.svelte';
	import { useAccount } from '../state/viewer-session.svelte';
	let {
		label = 'Loading your workspace',
		announce = true,
		children
	}: {
		label?: string;
		announce?: boolean;
		children?: Snippet;
	} = $props();
	const route = $derived(describeRoute(page.route.id));
	const account = useAccount();
	const viewer = $derived(account?.());
	const presentation = $derived(
		viewer?.membership && viewer.company
			? {
					name: viewer.profile.name,
					avatarUrl: viewer.profile.avatarUrl,
					companyName: viewer.company.name,
					companyAvatarUrl: viewer.company.avatarUrl,
					instructionsReady: viewer.instructionsReady
				}
			: undefined
	);
	const role = $derived(viewer?.membership?.role);
	const permissions = $derived(permissionsForState({ permissions: viewer?.permissions, role }));
	const templateReady = $derived(viewer?.membership ? viewer.templateReady : undefined);
	const instructionsReady = $derived(viewer?.membership ? viewer.instructionsReady : undefined);
	const admission = $derived(
		resolveWorkspaceRoute(route, { permissions, role, templateReady, instructionsReady })
	);
	const routeAllowed = $derived(
		admission.kind === 'allow' && (!route.permission || Boolean(permissions?.[route.permission]))
	);
	const frame = $derived(page.data.workspaceLoading);
	const Loading = $derived(frame && frame.routeId === page.route.id ? frame.component : undefined);
	const creationPending = $derived(route.document === 'new' && routeAllowed && Boolean(Loading));
	const state = $derived({
		role,
		presentation,
		canManageMembers: viewer?.permissions.manageMembers ?? false,
		setupScheduled: viewer?.company?.setupCall?.state === 'scheduled'
	});
</script>

{#if announce && !creationPending}<span role="status" class="sr-only">{label}</span>{/if}
{#if routeAllowed && Loading}
	<Loading {state} children={creationPending ? children : undefined} />
{:else}
	<div aria-hidden="true" class="mx-auto grid max-w-md gap-5 px-6 py-16">
		<SkeletonBlock class="h-7 w-48" />
		<SkeletonBlock class="h-5 w-full" />
		<SkeletonBlock class="h-11 w-full rounded-lg" />
		<SkeletonBlock class="h-11 w-full rounded-lg" />
	</div>
{/if}
{#if children && !creationPending}
	<div
		class="fixed inset-x-3 bottom-4 z-50 mx-auto grid max-w-md justify-items-center gap-3 rounded-xl border-hairline border-edge bg-surface p-5 text-center shadow-floating"
	>
		{@render children()}
	</div>
{/if}
