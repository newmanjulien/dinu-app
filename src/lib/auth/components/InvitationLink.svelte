<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { untrack, onDestroy } from 'svelte';
	import { ReadAttempt, waitForRead } from '../../data/attempt';
	import { apiErrorMessage } from '../../data/convex-error';
	import { useAccount, useViewerSession } from '../../workspace/state/viewer-session.svelte';
	import { currentDestination } from '../../workspace/navigation';
	import { recordStartup } from '../../data/startup/perf';
	import { useConvexClient } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api.js';
	import type { InvitationResolution } from '../../../convex/accounts/lib/invitationValidators';
	import FormButton from '../../ui/FormButton.svelte';
	import AuthStepFrame from './AuthStepFrame.svelte';
	import InvitationSkeleton from './InvitationSkeleton.svelte';
	import RouteTitle from '../../workspace/components/RouteTitle.svelte';
	import { useInvitationClock } from '../invitation-clock.svelte';
	const client = useConvexClient();
	const session = useViewerSession();
	const account = useAccount();
	let epoch = 0;
	let alive = true;
	onDestroy(() => {
		alive = false;
		epoch++;
	});
	let resolvedToken: string | null | undefined;
	let writeEpoch = 0;
	let result = $state<InvitationResolution>();
	let pending = $state(false);
	let joined = $state(false);
	let error = $state('');
	let retry = $state(0);
	const clock = useInvitationClock(() =>
		result && 'expiresAt' in result && result.expiresAt !== undefined ? [result.expiresAt] : []
	);
	const resolution = $derived<InvitationResolution | undefined>(
		result &&
			(result.status === 'available' || result.status === 'other-company') &&
			result.expiresAt !== undefined &&
			result.expiresAt <= clock.now
			? { status: 'expired', companyName: result.companyName }
			: result
	);
	const title = $derived(
		joined || resolution?.status === 'already-member'
			? 'Open your workspace'
			: resolution?.status === 'available'
				? `Join ${resolution.companyName}`
				: resolution?.status === 'wrong-email'
					? 'Use your invited email'
					: resolution?.status === 'other-company'
						? 'Manage your current team'
						: resolution
							? 'Request a new invitation'
							: 'Join your team'
	);
	const teamHref = $derived(
		`${resolve('/team')}?returnTo=${encodeURIComponent(currentDestination(page.url))}` as const
	);
	$effect(() => {
		const token = page.url.searchParams.get('invitation');
		const generation = session.transportGeneration;
		const membership = account()?.membership?.id;
		void retry;
		return untrack(() => {
			if (resolvedToken !== token) {
				resolvedToken = token;
				writeEpoch++;
				joined = false;
				pending = false;
			}
			if (joined) return;
			const current = ++epoch;
			result = undefined;
			error = '';
			if (!token) {
				error = 'This invitation link is incomplete.';
				return;
			}
			const read = new ReadAttempt(15_000);
			void waitForRead(client.query(api.accounts.invitations.resolve, { token }), read.signal)
				.then((value) => {
					if (
						alive &&
						current === epoch &&
						generation === session.transportGeneration &&
						membership === account()?.membership?.id
					) {
						result = value;
						recordStartup('usable');
					}
				})
				.catch(() => {
					if (current === epoch && generation === session.transportGeneration)
						error = 'Unable to load this invitation. Please try again.';
				})
				.finally(() => read.complete());
			return () => {
				epoch++;
				read.abort();
			};
		});
	});
	async function accept() {
		if (resolution?.status !== 'available' || pending || session.blocked) return;
		const invitation = resolution;
		const generation = session.transportGeneration;
		const userId = session.userId;
		const token = page.url.searchParams.get('invitation');
		const write = ++writeEpoch;
		const current = () =>
			alive &&
			write === writeEpoch &&
			token === page.url.searchParams.get('invitation') &&
			userId === session.userId &&
			generation === session.transportGeneration;
		pending = true;
		error = '';
		try {
			await client.mutation(api.accounts.invitations.accept, {
				invitationId: invitation.invitationId,
				deliveryGeneration: invitation.deliveryGeneration
			});
			if (!current()) return;
			joined = true;
			await goto('/contracts', { replaceState: true });
		} catch (e) {
			if (current()) error = apiErrorMessage(e, 'Unable to accept this invitation.');
		} finally {
			if (alive && write === writeEpoch) pending = false;
		}
	}
</script>

<RouteTitle {title} />

{#if joined || resolution?.status === 'already-member'}
	<AuthStepFrame
		title={joined ? 'You’re in' : 'You’re already on this team'}
		description={resolution?.companyName
			? `Open ${resolution.companyName} on Dinu.`
			: 'Your company is ready to open.'}
	>
		<FormButton href={resolve('/contracts')}>Open workspace</FormButton>
		{#if error}<p role="alert" class="mt-3 text-sm text-danger">{error}</p>{/if}
	</AuthStepFrame>
{:else if resolution?.status === 'available'}
	<AuthStepFrame
		title={`Join ${resolution.companyName}`}
		description={`You were invited to join ${resolution.companyName} and you’ll be joining their workspace.`}
	>
		<div class="grid gap-3.5">
			<FormButton disabled={pending || session.blocked} onclick={() => void accept()}
				>{pending ? 'Joining…' : `Join ${resolution.companyName}`}</FormButton
			>
			{#if error}<p role="alert" class="text-sm text-danger">{error}</p>{/if}
		</div>
	</AuthStepFrame>
{:else if resolution?.status === 'wrong-email'}
	<AuthStepFrame
		title="Use your invited email"
		description="This invitation was sent to a different email address. Switch accounts to continue."
	>
		<FormButton disabled={session.blocked} onclick={() => void session.signOut()}
			>Switch account</FormButton
		>
	</AuthStepFrame>
{:else if resolution?.status === 'other-company'}
	<AuthStepFrame
		title="You already belong to a company"
		description={`To join ${resolution.companyName}, first leave ${account()?.company?.name || 'your current company'} from the team page.`}
	>
		<FormButton href={teamHref}>Manage current company</FormButton>
		<p class="mt-3 text-center text-xs leading-5 text-ink-muted">
			You can return to this invitation after managing your membership.
		</p>
	</AuthStepFrame>
{:else if resolution}
	<AuthStepFrame
		title={resolution.status === 'accepted'
			? 'Invitation already accepted'
			: resolution.status === 'expired'
				? 'Invitation expired'
				: resolution.status === 'revoked'
					? 'Invitation revoked'
					: 'Invitation unavailable'}
		description={resolution.status === 'accepted'
			? 'If you left the company, ask a colleague for a new invitation.'
			: 'Ask a colleague for a new invitation to continue.'}
	>
		<a
			href={resolve(account()?.membership ? '/contracts' : '/onboarding')}
			class="block text-center text-sm underline"
			>{account()?.membership ? 'Open your workspace' : 'Set up your company'}</a
		>
	</AuthStepFrame>
{:else if error}
	<AuthStepFrame title="Company invitation">
		<div class="grid gap-4">
			<p role="alert" class="text-center text-sm text-danger">{error}</p>
			<button class="text-sm underline" onclick={() => retry++}>Try again</button>
		</div>
	</AuthStepFrame>
{:else}
	<InvitationSkeleton entry="signed-in" />
{/if}
