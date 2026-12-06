<script lang="ts">
	import { goto } from '$app/navigation';
	import type { AccountViewer } from '$lib/workspace/state/viewer-session.svelte';
	import Avatar from '$lib/ui/Avatar.svelte';
	import SkeletonBlock from '$lib/ui/SkeletonBlock.svelte';
	import Menu from '$lib/ui/Menu.svelte';
	import MenuItem from '$lib/ui/MenuItem.svelte';

	let {
		profile,
		enabled = true,
		identity,
		onSignOut
	}: {
		profile?: Pick<AccountViewer['profile'], 'name' | 'email' | 'avatarUrl'>;
		enabled?: boolean;
		identity?: string;
		onSignOut: () => Promise<void>;
	} = $props();
	let open = $state(false);
	let trigger = $state<HTMLButtonElement>();
	let signingOut = $state(false);
	let error = $state('');
	$effect(() => {
		void identity;
		void enabled;
		open = false;
		error = '';
		signingOut = false;
	});

	async function signOut() {
		if (!enabled || signingOut) return;
		const requestIdentity = identity;
		signingOut = true;
		error = '';
		try {
			await onSignOut();
		} catch {
			if (!enabled || identity !== requestIdentity) return;
			error = 'Unable to log out. Please try again.';
			open = true;
		} finally {
			if (identity === requestIdentity) signingOut = false;
		}
	}
</script>

<button
	bind:this={trigger}
	type="button"
	class="group inline-flex w-[25px] shrink-0 cursor-pointer items-center justify-center self-stretch focus-visible:outline-none disabled:cursor-default"
	disabled={!enabled}
	aria-label="Your account"
	aria-haspopup="menu"
	aria-expanded={open}
	aria-controls="account-menu"
	onclick={() => {
		if (enabled) open = !open;
	}}
	onkeydown={(event) => {
		if (enabled && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
			event.preventDefault();
			open = true;
		}
	}}
>
	{#if !profile}
		<SkeletonBlock class="size-[25px]" />
	{:else}
		<Avatar
			name={profile.name || profile.email}
			avatarUrl={profile.avatarUrl}
			decorative
			class="size-[25px] transition-shadow duration-150 group-hover:ring-3 group-hover:ring-canvas group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-accent"
		/>
	{/if}
</button>
{#if enabled}
	<Menu
		{open}
		{trigger}
		gap={6}
		onClose={() => (open = false)}
		id="account-menu"
		label="Your account"
	>
		{#snippet children(close)}
			{#each [{ label: 'Settings', href: '/settings' }, { label: 'Manage team', href: '/team' }] as item}
				<MenuItem
					onclick={() => {
						if (!enabled) return;
						close();
						void goto(item.href);
					}}>{item.label}</MenuItem
				>
			{/each}
			<MenuItem
				disabled={signingOut}
				onclick={() => {
					close();
					void signOut();
				}}>Log out</MenuItem
			>
			{#if error}<p role="alert" class="max-w-52 px-2 py-1 text-xs text-danger">{error}</p>{/if}
		{/snippet}
	</Menu>
{/if}
