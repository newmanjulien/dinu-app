<script lang="ts">
	import type { AccountLifecycle } from '../state/account-lifecycle.svelte';
	import ModalShell from '$lib/ui/ModalShell.svelte';
	let { controller }: { controller: AccountLifecycle } = $props();
	const saving = $derived(controller.phase === 'saving-before-logout');
	const signingOut = $derived(controller.phase === 'signing-out');
	const completingDeletion = $derived(controller.phase === 'completing-deletion');
	const authFailure = $derived(controller.phase === 'authentication-error');
	const waiting = $derived(['loading', 'authenticating', 'preparing'].includes(controller.phase));
	const show = $derived(
		saving ||
			signingOut ||
			(completingDeletion && (controller.delayed || Boolean(controller.error))) ||
			(controller.workspaceAdmitted && (authFailure || (waiting && controller.delayed))) ||
			(Boolean(controller.error) &&
				(controller.workspaceAdmitted || controller.phase === 'signed-out'))
	);
	const title = $derived(
		saving
			? 'Saving before logout'
			: signingOut
				? 'Logging out'
				: completingDeletion
					? controller.error
						? 'Unable to finish signing out'
						: 'Finishing account deletion'
					: authFailure
						? 'Unable to connect your account'
						: controller.error
							? 'Please try again'
							: 'Still connecting'
	);
	function closeStatus() {
		if (saving) controller.cancelSignOut();
		else if (controller.phase === 'ready') controller.dismissError();
	}
</script>

<ModalShell
	open={show}
	{title}
	class="max-w-md"
	dismissible={saving || controller.phase === 'ready'}
	showCloseButton={false}
	closeOnBackdrop={false}
	onClose={closeStatus}
>
	<p class="text-sm text-ink-muted" role={controller.error || authFailure ? 'alert' : 'status'}>
		{controller.error ||
			(authFailure
				? controller.authenticationError
				: saving
					? 'Waiting for pending saves before your session ends.'
					: signingOut
						? controller.delayed
							? 'Logout is taking longer than usual. Waiting for your account provider.'
							: 'Waiting for your account provider…'
						: completingDeletion
							? 'Account deletion is taking longer than usual to clear your session. Waiting for your account provider.'
							: 'This is taking longer than usual. You can retry the connection or log out.')}
	</p>
	<div class="mt-5 flex flex-wrap gap-4 text-sm">
		{#if saving}
			{#if controller.error}<button class="underline" onclick={() => void controller.signOut()}
					>Retry saving</button
				>{/if}
			<button class="underline" onclick={() => controller.cancelSignOut()}>Cancel logout</button>
			{#if controller.error || controller.delayed}<button
					class="underline"
					onclick={() => controller.discardAndSignOut()}>Discard changes and log out</button
				>{/if}
		{:else if completingDeletion}
			{#if controller.error}<button
					class="underline"
					onclick={() => void controller.completeAccountDeletion()}>Try again</button
				>{/if}
		{:else if controller.phase === 'signed-out'}
			<button class="underline" onclick={() => controller.returnToLogin()}>Return to login</button>
		{:else if signingOut}
			{#if controller.delayed}<button class="underline" onclick={() => window.location.reload()}
					>Reload page</button
				>{/if}
		{:else}
			{#if authFailure || waiting}<button class="underline" onclick={() => controller.retryAuth()}
					>Try again</button
				>{/if}
			<button class="underline" onclick={() => void controller.signOut()}>Log out</button>
			{#if controller.error && !authFailure && !waiting}<button
					class="underline"
					onclick={() => controller.dismissError()}>Close</button
				>{/if}
		{/if}
	</div>
</ModalShell>
