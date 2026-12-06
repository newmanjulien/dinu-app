<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { describeRoute } from '$lib/workspace/routes';
	import {
		permissionsForRole,
		type Permission,
		type Permissions
	} from '../../../../convex/accounts/lib/permissions';
	let {
		role,
		permissions,
		templateReady = false,
		loading = true,
		interactive = !loading,
		element = $bindable(),
		onWarmTemplate,
		account,
		notice,
		children
	}: {
		role?: 'admin' | 'rep';
		permissions?: Permissions;
		templateReady?: boolean;
		loading?: boolean;
		interactive?: boolean;
		element?: HTMLElement;
		onWarmTemplate?: () => void;
		account?: Snippet;
		notice?: Snippet;
		children?: Snippet;
	} = $props();
	const effectivePermissions = $derived(
		permissions ?? (role ? permissionsForRole(role) : undefined)
	);
	const navItems: { label: string; href: string; permission?: Permission }[] = [
		{ label: 'Contracts', href: '/contracts' },
		{ label: 'Template', href: '/template', permission: 'manageTemplate' },
		{ label: 'Integrations', href: '/integrations', permission: 'manageIntegrations' },
		{ label: 'Guides', href: '/guides' }
	];
	const visibleNavItems = $derived(
		navItems.filter((item) => !item.permission || Boolean(effectivePermissions?.[item.permission]))
	);
	const route = $derived(describeRoute(page.route.id));
	const onGuideSurface = $derived(route.presentation === 'guide');
</script>

<header
	bind:this={element}
	aria-busy={loading}
	data-app-header
	class="sticky top-0 left-0 z-40 border-b-[length:var(--surface-border-width)] border-line {onGuideSurface
		? 'bg-page'
		: 'bg-surface'}"
>
	<div
		class="flex h-[calc(var(--app-nav-height)-var(--surface-border-width))] w-full px-[3px] sm:px-[7px] md:px-[13px]"
	>
		<nav class="flex h-full shrink-0" aria-label="Primary navigation" inert={!interactive}>
			{#each visibleNavItems as item (item.href)}
				{@const active = route.navigation === item.href}
				{@const isTemplate = item.href === '/template'}
				<a
					class="my-1 mr-[1.5px] flex items-center rounded-md px-[5.5px] pt-0.5 text-[13px] leading-none text-ink-muted transition-colors hover:bg-ink/[0.035] aria-[current=page]:bg-ink/[0.035] sm:mr-2"
					aria-current={active ? 'page' : undefined}
					onpointerenter={isTemplate ? onWarmTemplate : undefined}
					onfocus={isTemplate ? onWarmTemplate : undefined}
					href={isTemplate ? (templateReady ? '/template' : '/template/setup') : item.href}
					>{item.label}</a
				>
			{/each}
		</nav>
		<div class="ml-auto flex min-w-0 gap-1.5 sm:gap-3">
			{#if account}{@render account()}{/if}
		</div>
	</div>
	{#if notice}{@render notice()}{/if}
	{#if children}{@render children()}{/if}
</header>
