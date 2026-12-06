<script lang="ts">
	import { useClerkContext } from 'svelte-clerk';
	import SessionStatus from './SessionStatus.svelte';
	import { AccountLifecycle } from '../state/account-lifecycle.svelte';
	import { setAccountContext } from '../state/account-context.svelte';
	import { useClerkReadiness } from '../clerk-readiness';
	import {
		setViewerSession,
		type SessionResources,
		type MembershipRetirement
	} from '../../workspace/state/viewer-session.svelte';
	import { isEntryPath, loginDestination } from '../../workspace/navigation';
	import { ReadAttempt, waitForRead } from '../../data/attempt';
	import {
		retirePersistentCaches,
		purgePersistentCaches
	} from '../../data/persistent-cache-registry';
	import {
		captureUserDraftCleanup,
		discardUserDrafts
	} from '$lib/contracts/state/draft-recovery.svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { onDestroy, onMount, tick, untrack, type Snippet } from 'svelte';
	let { children }: { children: Snippet } = $props();
	const clerk = useClerkContext();
	const readiness = useClerkReadiness();
	let alive = true;
	const resources = new Set<SessionResources>();
	function captureMembershipRetirement(owner: MembershipRetirement) {
		const clearDrafts = captureUserDraftCleanup(owner.userId);
		const cleanups = [...resources].map((resource) =>
			resource.captureMembershipRetirement?.(owner)
		);
		return () => {
			if (
				publication.initialAttempt?.userId === owner.userId &&
				(!owner.sessionId || publication.initialAttempt.sessionId === owner.sessionId)
			)
				publication.withdrawStartup('membership-lost');
			clearDrafts();
			cleanups.forEach((cleanup) => cleanup?.());
			purgePersistentCaches(
				(entry) => entry.userId === owner.userId && entry.membershipId === owner.membershipId
			);
		};
	}
	async function signOutClerk(allowClientDestroy: boolean) {
		const instance = clerk.clerk;
		if (!instance) {
			if (!clerk.session) return;
			throw new Error('Authentication is unavailable.');
		}
		const attempt = new ReadAttempt(15_000);
		const bounded = <T,>(work: Promise<T>) => waitForRead(work, attempt.signal);
		async function destroyClient() {
			if (!allowClientDestroy || !instance?.client || attempt.signal.aborted) return false;
			try {
				await bounded(instance.client.destroy());
			} catch {
				/* Fall through to active-session verification below. */
			}
			await tick();
			return !clerk.session && !instance.session;
		}
		try {
			try {
				await bounded(instance.signOut(() => {}));
			} catch (error) {
				await tick();
				if (!clerk.session && !instance.session) return;
				if (await destroyClient()) return;
				throw error;
			}
			await tick();
			if (clerk.session || instance.session) {
				if (await destroyClient()) return;
				throw new Error('Unable to clear your session.');
			}
		} finally {
			attempt.complete();
		}
	}
	const controller = new AccountLifecycle({
		signOut: () => signOutClerk(false),
		signOutDeleted: () => signOutClerk(true),
		cancelReads: () => resources.forEach((resource) => resource.cancelReads()),
		clear: (departingUserId) => {
			publication.withdrawStartup(
				controller.phase === 'signed-out' ? 'signed-out' : 'identity-changed'
			);
			publication.clear();
			if (departingUserId) discardUserDrafts(departingUserId);
			resources.forEach((resource) => {
				resource.endSession?.();
				resource.clear();
			});
			retirePersistentCaches();
		},
		login: async (recover) => {
			await goto(loginDestination(page.url, recover), { invalidateAll: true });
		}
	});
	const publication = setAccountContext(
		controller,
		untrack(() => page.data.workspaceIdentity ?? null)
	);
	setViewerSession({
		get closing() {
			return controller.closing;
		},
		get preparedSessionId() {
			return controller.preparedSessionId;
		},
		get userId() {
			return controller.userId;
		},
		get phase() {
			return controller.phase;
		},
		get error() {
			return controller.error;
		},
		get authenticationError() {
			return controller.authenticationError;
		},
		get delayed() {
			return controller.delayed;
		},
		get blocked() {
			return controller.blocked;
		},
		get workspaceAdmitted() {
			return controller.workspaceAdmitted;
		},
		get transportGeneration() {
			return controller.transportGeneration;
		},
		registerEditor: (editor) => controller.registerEditor(editor),
		registerResources: (resource) => {
			resources.add(resource);
		},
		reportAuth: (loading, authenticated) => {
			if (!loading && !authenticated) publication.withdrawStartup('authentication-failed');
			controller.reportAuth(loading, authenticated);
		},
		reportAccount: (ready, error) => {
			if (error) publication.withdrawStartup('authentication-failed');
			controller.reportAccount(ready, error);
		},
		retryAuth: () => {
			publication.withdrawStartup('transport-replaced');
			controller.retryAuth();
		},
		cancelSignOut: () => controller.cancelSignOut(),
		discardAndSignOut: () => controller.discardAndSignOut(),
		dismissError: () => controller.dismissError(),
		returnToLogin: () => controller.returnToLogin(),
		signOut: () => controller.signOut(),
		captureMembershipRetirement,
		exitCompany: (membershipId, action, discard) => {
			const userId = controller.userId;
			const sessionId = controller.preparedSessionId;
			const retire = userId
				? captureMembershipRetirement({ userId, membershipId, sessionId: sessionId ?? undefined })
				: undefined;
			return controller.exitCompany(async () => {
				await action();
				retire?.();
			}, discard);
		},
		completeAccountDeletion: ({ sessionId, userId }) => {
			discardUserDrafts(userId);
			resources.forEach((resource) => resource.forgetAccount?.(userId));
			purgePersistentCaches((entry) => entry.userId === userId);
			if (
				!alive ||
				(clerk.session && clerk.session.id !== sessionId) ||
				(clerk.user && clerk.user.id !== userId)
			)
				return Promise.resolve();
			publication.withdrawStartup('deletion-hold');
			return controller.completeAccountDeletion();
		}
	});
	let identity: string | null | undefined;
	$effect(() => {
		const loaded = clerk.isLoaded;
		const sessionId = clerk.auth.sessionId ?? clerk.session?.id ?? null;
		const userId = clerk.auth.userId ?? clerk.user?.id ?? null;
		untrack(() => {
			if (!loaded) return;
			const initial = identity === undefined;
			if (initial && !sessionId) retirePersistentCaches();
			identity = sessionId;
			controller.identity(sessionId, userId, loaded);
			publication.attachIdentity(sessionId, userId);
			if (initial && !sessionId && !isEntryPath(page.url.pathname)) controller.returnToLogin(true);
		});
	});
	$effect(() => {
		const phase = controller.phase;
		const generation = controller.transportGeneration;
		const failed = readiness.status === 'error';
		untrack(() => {
			if (failed || phase === 'authentication-error')
				publication.withdrawStartup('authentication-failed');
			else if (phase === 'completing-deletion') publication.withdrawStartup('deletion-hold');
			else if (phase === 'signing-out' || phase === 'signed-out')
				publication.withdrawStartup('signed-out');
			else if (
				publication.initialAttempt?.attached &&
				generation !== publication.initialAttempt.generation
			)
				publication.withdrawStartup('transport-replaced');
		});
	});
	onMount(() => controller.start());
	onDestroy(() => {
		alive = false;
		controller.destroy();
		publication.clear();
		resources.forEach((resource) => resource.clear());
	});
</script>

<SessionStatus {controller} />
{@render children()}
