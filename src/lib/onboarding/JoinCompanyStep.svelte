<script lang="ts">
	import { useInvitationClock } from '../auth/invitation-clock.svelte';
	import { useReadQuery } from '$lib/data/state/read-query.svelte';
	import UsersIcon from 'phosphor-svelte/lib/UsersIcon';
	import { api } from '../../convex/_generated/api';
	import type { Id } from '../../convex/_generated/dataModel';
	import { useAccount, useViewerSession } from '../workspace/state/viewer-session.svelte';
	import OnboardingStepFrame from './OnboardingStepFrame.svelte';
	import FormButton from '../ui/FormButton.svelte';
	import SkeletonBlock from '$lib/ui/SkeletonBlock.svelte';

	let {
		pending,
		error,
		onjoin,
		oncreate
	}: {
		pending: boolean;
		error: string;
		onjoin: (invitationId: Id<'invitations'>) => void;
		oncreate: () => void;
	} = $props();
	const account = useAccount();
	const session = useViewerSession();
	const invitations = useReadQuery(api.accounts.invitations.inbox, () =>
		account()?.membership ? 'skip' : {}
	);
	const clock = useInvitationClock(
		() => invitations.data?.map((invitation) => invitation.expiresAt) ?? []
	);
	const availableInvitations = $derived(
		invitations.data?.filter((invitation) => invitation.expiresAt > clock.now) ?? []
	);
</script>

<OnboardingStepFrame
	title="Join your team"
	description="Accept an invitation to work with your colleagues on Dinu."
>
	<div class="mx-auto grid max-w-92 gap-3.5 text-left">
		{#if invitations.error || invitations.retrying}
			<p role="alert" class="text-center text-sm text-danger">Unable to load invitations.</p>
			<button
				type="button"
				class="cursor-pointer text-sm underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
				disabled={invitations.retrying}
				onclick={() => invitations.retry()}
				>{invitations.retrying ? 'Trying again…' : 'Try again'}</button
			>
		{:else if availableInvitations.length}
			{#each availableInvitations as invitation (invitation.id)}
				<div class="rounded-xl border-hairline border-edge bg-surface p-5 shadow-card">
					<p class="text-sm font-medium break-words">{invitation.companyName}</p>
					<p class="mt-1 mb-5 text-xs leading-5 break-words text-ink-muted">
						Invited by {invitation.inviterName}
					</p>
					<FormButton disabled={pending || session.blocked} onclick={() => onjoin(invitation.id)}
						>{pending ? 'Joining…' : 'Join company'}</FormButton
					>
				</div>
			{/each}
		{:else if invitations.data}
			<div class="rounded-xl border-hairline border-edge bg-surface p-6 shadow-card text-center">
				<UsersIcon weight="light" aria-hidden="true" class="size-6 mx-auto text-ink-muted" />
				<h2 class="mt-4 text-sm font-medium">Ask a colleague for an invitation</h2>
				<p class="mt-2 text-[13px] leading-5 text-ink-muted">
					They’ll need to invite <span class="break-words text-ink">{account()?.profile.email}</span
					>. Your invitation will appear here automatically.
				</p>
			</div>
		{:else}
			<span role="status" class="sr-only">Loading invitations</span>
			{#each [0, 1] as card (card)}
				<div
					aria-hidden="true"
					class="rounded-xl border-hairline border-edge bg-surface p-5 shadow-card"
				>
					<SkeletonBlock class="h-5 w-36 max-w-full" />
					<SkeletonBlock class="mt-1 mb-5 h-5 w-48 max-w-full" />
					<SkeletonBlock class="h-button-sm w-full rounded-button-lg" />
				</div>
			{/each}
		{/if}
		{#if error}<p role="alert" class="text-center text-sm text-danger">{error}</p>{/if}
	</div>
	<button
		type="button"
		class="mt-7 cursor-pointer text-[13px] text-ink-muted underline underline-offset-2 hover:text-ink focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-default disabled:text-ink-muted"
		disabled={pending || session.blocked}
		onclick={oncreate}>Create a company instead</button
	>
</OnboardingStepFrame>
