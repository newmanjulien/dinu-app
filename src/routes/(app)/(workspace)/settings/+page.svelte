<script lang="ts">
	import SettingsLayout from './SettingsLayout.svelte';
	import WorkspacePresentationReporter from '$lib/workspace/components/WorkspacePresentationReporter.svelte';
	import { onDestroy } from 'svelte';
	import { useConvexClient } from 'convex-svelte';
	import { useClerkContext } from 'svelte-clerk';
	import { convexSiteUrl } from '$lib/data/convex-site';
	import { ReadAttempt, waitForRead } from '$lib/data/attempt';
	import { api } from '$convex/_generated/api';
	import { useViewer, useViewerSession } from '$lib/workspace/state/viewer-session.svelte';
	import Avatar from '$lib/ui/Avatar.svelte';
	import SettingsTextFieldCard from '$lib/settings/SettingsTextFieldCard.svelte';
	import SettingsReadonlyFieldCard from '$lib/settings/SettingsReadonlyFieldCard.svelte';
	import SettingsAvatarCard from '$lib/settings/SettingsAvatarCard.svelte';
	import SettingsRoleCard from '$lib/settings/SettingsRoleCard.svelte';
	import SettingsDangerCard from '$lib/settings/SettingsDangerCard.svelte';
	import SettingsDeletionHoldCard from '$lib/settings/SettingsDeletionHoldCard.svelte';
	const viewer = useViewer();
	const membershipId = viewer().membership.id;
	const client = useConvexClient();
	const clerk = useClerkContext();
	const session = useViewerSession();
	const uploads = new Map<ReadAttempt, () => boolean>();
	let alive = true;
	onDestroy(() => {
		alive = false;
		for (const upload of uploads.keys()) upload.abort();
		uploads.clear();
	});
	$effect(() => {
		// Observe admission/session changes even while token or HTTP work is pending.
		const blocked = session.blocked || Boolean(viewer().company.deletion);
		const currentMembership = viewer().membership.id;
		const currentSession = clerk.session?.id;
		for (const [attempt, active] of uploads) {
			if (blocked || currentMembership !== membershipId || !currentSession || !active())
				attempt.abort();
		}
	});
	let busy = $state<Record<string, boolean>>({});
	let errors = $state<Record<string, string | null>>({});
	async function perform(key: string, task: () => Promise<unknown>) {
		if (!alive || session.blocked || viewer().company.deletion || busy[key]) return;
		busy[key] = true;
		errors[key] = null;
		try {
			await task();
		} catch (e) {
			if (alive) errors[key] = e instanceof Error ? e.message : 'Unable to save changes.';
		} finally {
			if (alive) busy[key] = false;
		}
	}
	function upload(file: File, company: boolean) {
		return perform(company ? 'companyAvatar' : 'avatar', async () => {
			if (!file.size || file.size > 2 * 1024 * 1024)
				throw new Error('Choose an image of 2 MB or less (JPEG, PNG, WebP, GIF or AVIF).');
			const authSession = clerk.session;
			if (!authSession) throw new Error('Log in again to upload your avatar.');
			const active = () =>
				alive &&
				!session.blocked &&
				!viewer().company.deletion &&
				viewer().membership.id === membershipId &&
				clerk.session?.id === authSession.id;
			const attempt = new ReadAttempt(30_000);
			uploads.set(attempt, active);
			try {
				const token = await waitForRead(authSession.getToken(), attempt.signal);
				if (!active()) return;
				if (!token) throw new Error('Log in again to upload your avatar.');
				const site = convexSiteUrl();
				if (!site) throw new Error('Unable to upload your avatar. Try again.');
				const url = new URL('/avatars/upload', site);
				url.searchParams.set('membershipId', membershipId);
				url.searchParams.set('company', String(company));
				const response = await waitForRead(
					fetch(url, {
						method: 'POST',
						headers: {
							Authorization: `Bearer ${token}`,
							'Content-Type': file.type || 'application/octet-stream'
						},
						body: file,
						signal: attempt.signal
					}),
					attempt.signal
				);
				const result: unknown = await waitForRead(
					response.json().catch(() => null),
					attempt.signal
				);
				if (!active()) return;
				if (!response.ok)
					throw new Error(
						result &&
							typeof result === 'object' &&
							'error' in result &&
							typeof result.error === 'string'
							? result.error
							: 'Unable to upload your avatar. Try again.'
					);
			} catch (error) {
				if (active()) throw error;
			} finally {
				uploads.delete(attempt);
				attempt.complete();
			}
		});
	}
</script>

<WorkspacePresentationReporter outcome="success" />

<SettingsLayout
	role={viewer().membership.role}
	editCompanyProfile={viewer().permissions.editCompanyProfile}
>
	{#snippet notice()}
		{@const hold = viewer().company.deletion}
		{#if hold && hold.status !== 'inProgress'}
			<SettingsDeletionHoldCard deletion={hold} companyName={viewer().company.name} />
		{/if}
	{/snippet}
	{#snippet field(card)}
		<fieldset
			disabled={card.id !== 'danger' && Boolean(viewer().company.deletion)}
			class="contents"
		>
			{#if card.id === 'name'}
				<SettingsTextFieldCard
					kind="personal-name"
					title={card.title}
					description={card.description}
					footerText={card.footerText}
					fieldId="personal-name"
					label="Your name"
					value={viewer().profile.name}
					saving={busy.name}
					errorText={errors.name}
					onSave={(name) =>
						perform('name', () => client.mutation(api.accounts.profiles.setName, { name }))}
				/>
			{:else if card.id === 'email'}
				<SettingsReadonlyFieldCard
					title={card.title}
					description={card.description}
					footerText={card.footerText}
					fieldId="log-in-email"
					label="Email address"
					value={viewer().profile.email}
				/>
			{:else if card.id === 'companyName'}
				<SettingsTextFieldCard
					kind="company-name"
					title={card.title}
					description={card.description}
					footerText={card.footerText}
					fieldId="company-name"
					label="Company name"
					value={viewer().company.name}
					saving={busy.companyName}
					errorText={errors.companyName}
					onSave={(name) =>
						perform('companyName', () =>
							client.mutation(api.accounts.companies.setName, { membershipId, name })
						)}
				/>
			{:else if card.id === 'approvalEmail'}
				<SettingsTextFieldCard
					kind="approval-email"
					title={card.title}
					description={card.description}
					footerText={card.footerText}
					fieldId="approval-email"
					label="Approval email"
					value={viewer().company.approvalEmail ?? ''}
					saving={busy.approvalEmail}
					errorText={errors.approvalEmail}
					onSave={(email) =>
						perform('approvalEmail', () =>
							client.mutation(api.accounts.companies.setApprovalEmail, { membershipId, email })
						)}
				/>
			{:else if card.id === 'role'}
				<SettingsRoleCard
					value={viewer().membership.role}
					saving={busy.role}
					disabled={session.blocked}
					errorText={errors.role}
					onSave={(role) =>
						perform('role', () =>
							client.mutation(api.accounts.memberships.setRole, { membershipId, role })
						)}
				/>
			{:else if card.id === 'avatar'}
				<SettingsAvatarCard
					title={card.title}
					description={[card.description]}
					footerText={card.footerText}
					ariaLabel="Upload your avatar"
					uploading={busy.avatar}
					errorText={errors.avatar}
					onFileSelected={(file) => upload(file, false)}
				>
					{#snippet preview()}<Avatar
							name={viewer().profile.name || viewer().profile.email}
							avatarUrl={viewer().profile.avatarUrl}
							class="size-17"
						/>{/snippet}
				</SettingsAvatarCard>
			{:else if card.id === 'companyAvatar'}
				<SettingsAvatarCard
					title={card.title}
					description={[card.description]}
					footerText={card.footerText}
					ariaLabel="Upload company avatar"
					uploading={busy.companyAvatar}
					errorText={errors.companyAvatar}
					onFileSelected={(file) => upload(file, true)}
				>
					{#snippet preview()}<Avatar
							name={viewer().company.name}
							avatarUrl={viewer().company.avatarUrl}
							fallbackUrl={null}
							class="size-17"
						/>{/snippet}
				</SettingsAvatarCard>
			{:else}
				<SettingsDangerCard />
			{/if}
		</fieldset>
	{/snippet}
</SettingsLayout>
