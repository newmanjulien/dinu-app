<script lang="ts">
	import { browser } from '$app/environment';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { onDestroy, onMount, setContext, tick, untrack, type Snippet } from 'svelte';
	import { useClerkContext } from 'svelte-clerk';
	import { ReadAttempt, waitForRead } from '$lib/data/attempt';
	import { loadComponent } from '$lib/data/state/component-loader.svelte';
	import { retirePersistentCaches } from '$lib/data/persistent-cache-registry';
	import {
		setSavedStartup,
		setStartupAccount,
		setStartupData,
		setStartupHome,
		setStartupPreview,
		setTemplateStartup,
		type StartupData
	} from '$lib/data/startup/data';
	import { useStartupPreparation } from '$lib/data/startup/preparation';
	import { savedStartupScopeMatches } from '$lib/data/startup/saved';
	import {
		templateStartupReadMatches,
		templateStartupScopeMatches,
		type TemplateStartup
	} from '$lib/data/startup/template';
	import { csmAvailabilityScope, setCsmAvailability } from '$lib/csm/state/availability.svelte';
	import { warmDocumentDestination } from '$lib/workspace/destination-code';
	import { clearLayoutHintCookie } from '$lib/workspace/layout-hint-cookie';
	import {
		clearBrowserSessionHintCookie,
		writeBrowserSessionHintCookie
	} from '../session-hint-cookie';
	import {
		accountDestination,
		isAccountEntryPath,
		isEntryPath,
		loginDestination
	} from '$lib/workspace/navigation';
	import { setAccount, setViewerSession } from '$lib/workspace/state/viewer-session.svelte';
	import { preloadDestination } from '../account-preload';
	import { useClerkReadiness } from '../clerk-readiness';
	import { ACCOUNT_CONTEXT_KEY } from '../state/account-context.svelte';
	import { AppSession, setAppSession } from '../state/app-session.svelte';
	import SessionStatus from './SessionStatus.svelte';

	let { children }: { children: Snippet } = $props();
	const clerk = useClerkContext();
	const readiness = useClerkReadiness();
	const preparation = useStartupPreparation();
	const csmAvailability = setCsmAvailability();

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

	const app = setAppSession(
		new AppSession({
			initialIdentity: untrack(() => page.data.workspaceIdentity ?? null),
			signOut: () => signOutClerk(false),
			signOutDeleted: () => signOutClerk(true),
			login: async (recover) => {
				await goto(loginDestination(page.url, recover), { invalidateAll: true });
			},
			isCurrentAccount: (sessionId, userId) =>
				!(clerk.session && clerk.session.id !== sessionId) &&
				!(clerk.user && clerk.user.id !== userId)
		})
	);
	const controller = app.lifecycle;
	const owner = app.account;
	const session = app.viewerSession;
	setContext(ACCOUNT_CONTEXT_KEY, owner);
	setViewerSession(session);

	const identity = $derived(clerk.auth.sessionId ?? clerk.session?.id);
	setAccount(() =>
		!session.closing && owner.identity === identity ? (owner.account ?? undefined) : undefined
	);

	// --- Single active initialSeed holder (consolidated from StartupDataProvider) ---
	const initialData = untrack(() =>
		page.data.initialRouteData?.pathname === page.url.pathname ? page.data.initialRouteData : null
	);
	const initialHome = untrack(() => page.route.id === '/(app)/(workspace)/contracts');
	const initialRequest = untrack(() => (initialHome ? (initialData?.startup ?? null) : null));
	const initialSaved = untrack(() =>
		page.route.id === '/(app)/(workspace)/contracts/(document)/[id]'
			? (initialData?.routeBootstrap ?? null)
			: null
	);
	const saved = initialSaved?.status === 'current' ? initialSaved : null;
	const content = untrack(() =>
		Promise.resolve(saved ? (initialData?.routeContent ?? null) : null).catch(() => null)
	);
	const initialTemplate = untrack(() => page.route.id === '/(app)/(workspace)/template');
	const templateRequest = untrack(() =>
		initialTemplate ? (initialData?.templateBootstrap ?? null) : null
	);
	const templateContentRequest = untrack(() =>
		initialTemplate ? (initialData?.templateContent ?? null) : null
	);
	const templateContent = Promise.resolve(templateContentRequest ?? null).catch(() => null);
	let templateData = $state.raw<TemplateStartup | null>(null);
	let homeData = $state.raw<StartupData | null>(null);
	let savedOwned = $state(false);

	const currentInitialData = () =>
		page.data.initialRouteData?.pathname === page.url.pathname ? page.data.initialRouteData : null;
	const clerkSnapshot = () => ({
		loaded: clerk.isLoaded,
		sessionId: clerk.auth.sessionId ?? clerk.session?.id,
		userId: clerk.auth.userId ?? clerk.user?.id,
		failed: readiness.status === 'error'
	});
	const templateRouteMatches = () => {
		const activeInitial = currentInitialData();
		return Boolean(
			templateRequest &&
			page.route.id === '/(app)/(workspace)/template' &&
			activeInitial?.templateBootstrap === templateRequest &&
			activeInitial?.templateContent === templateContentRequest
		);
	};

	$effect(() => {
		const matches = templateRouteMatches();
		let active = true;
		untrack(() => {
			if (templateRequest && !matches) {
				owner.withdrawStartup('route-replaced');
				owner.retireTemplateStartup();
			}
		});
		if (matches)
			void Promise.resolve(templateRequest)
				.then((result) => {
					if (
						active &&
						result &&
						!owner.templateStartupRetired &&
						templateStartupScopeMatches(result, result.viewer) &&
						owner.acceptStartup(result, result.viewer)
					)
						templateData = result;
				})
				.catch(() => {});
		return () => {
			active = false;
		};
	});

	$effect(() => {
		const value = templateData;
		const viewer = owner.account;
		const receipt = owner.templateStartupRead();
		if (
			value &&
			(!templateStartupReadMatches(value, receipt) ||
				(viewer !== undefined && !templateStartupScopeMatches(value, viewer)))
		)
			untrack(() => owner.retireTemplateStartup());
	});

	$effect(() => {
		const activeInitial = currentInitialData();
		const matches = Boolean(
			saved &&
			page.route.id === '/(app)/(workspace)/contracts/(document)/[id]' &&
			activeInitial?.routeBootstrap === saved &&
			page.params.id === saved.state.id
		);
		untrack(() => {
			if (saved && !matches) owner.withdrawStartup('route-replaced');
			savedOwned = Boolean(
				matches &&
				saved &&
				savedStartupScopeMatches(saved, saved.viewer) &&
				owner.acceptStartup(saved, saved.viewer)
			);
		});
	});

	$effect(() => {
		const currentRequest = currentInitialData()?.startup ?? null;
		const home = page.route.id === '/(app)/(workspace)/contracts';
		const request = home && currentRequest === initialRequest ? initialRequest : null;
		let active = true;
		untrack(() => (homeData = null));
		if (initialRequest && (!home || currentRequest !== initialRequest))
			untrack(() => owner.withdrawStartup('route-replaced'));
		if (request)
			void Promise.resolve(request)
				.then((result) => {
					if (active && (!result || owner.acceptStartup(result, result.viewer))) homeData = result;
				})
				.catch(() => {});
		return () => {
			active = false;
		};
	});

	const currentHome = (preview = false) => {
		if (!homeData || (preview && page.route.id !== '/(app)/(workspace)/contracts')) return null;
		return owner.canUseStartup(homeData, clerkSnapshot(), preview) &&
			owner.startupScopeMatches(homeData.viewer)
			? homeData
			: null;
	};
	const currentSaved = () => {
		if (
			!savedOwned ||
			!saved ||
			page.route.id !== '/(app)/(workspace)/contracts/(document)/[id]' ||
			currentInitialData()?.routeBootstrap !== saved ||
			page.params.id !== saved.state.id
		)
			return null;
		return owner.canUseStartup(saved, clerkSnapshot(), false) &&
			owner.startupScopeMatches(saved.viewer) &&
			(!owner.account || savedStartupScopeMatches(saved, owner.account))
			? saved
			: null;
	};
	const currentTemplate = (opportunity = false) => {
		const value = templateData;
		if (
			!value ||
			!templateRouteMatches() ||
			owner.templateStartupRetired ||
			(!opportunity && !owner.authenticated) ||
			owner.rejected ||
			!templateStartupReadMatches(value, owner.templateStartupRead()) ||
			(owner.account !== undefined && !templateStartupScopeMatches(value, owner.account))
		)
			return null;
		return owner.canUseStartup(value, clerkSnapshot(), false) &&
			owner.startupScopeMatches(value.viewer)
			? value
			: null;
	};
	const currentStartupAccount = () => currentHome() ?? currentSaved() ?? currentTemplate();

	setStartupData(() => currentHome());
	setStartupAccount(currentStartupAccount);
	setTemplateStartup({
		read: () => currentTemplate(),
		opportunity: () => currentTemplate(true),
		content: templateContent
	});
	setSavedStartup({ read: currentSaved, content });
	setStartupPreview(() => currentHome(true));
	setStartupHome(() => {
		const value = currentHome();
		return value?.home ? { ...value.home, sessionId: value.sessionId, userId: value.userId } : null;
	});

	// --- Clerk identity & lifecycle alignment ---
	let lastIdentity: string | null | undefined;
	$effect(() => {
		const loaded = clerk.isLoaded;
		const sessionId = clerk.auth.sessionId ?? clerk.session?.id ?? null;
		const userId = clerk.auth.userId ?? clerk.user?.id ?? null;
		untrack(() => {
			if (!loaded) return;
			const initial = lastIdentity === undefined;
			if (initial && !sessionId) retirePersistentCaches();
			lastIdentity = sessionId;
			controller.identity(sessionId, userId, loaded);
			owner.attachIdentity(sessionId, userId);
			if (initial && !sessionId && !isEntryPath(page.url.pathname)) controller.returnToLogin(true);
		});
	});

	$effect(() => {
		const phase = controller.phase;
		const generation = controller.transportGeneration;
		const failed = readiness.status === 'error';
		untrack(() => {
			if (failed || phase === 'authentication-error')
				owner.withdrawStartup('authentication-failed');
			else if (phase === 'completing-deletion') owner.withdrawStartup('deletion-hold');
			else if (phase === 'signing-out' || phase === 'signed-out')
				owner.withdrawStartup('signed-out');
			else if (owner.initialAttempt?.attached && generation !== owner.initialAttempt.generation)
				owner.withdrawStartup('transport-replaced');
		});
	});

	$effect(() => {
		csmAvailability.retainScope(
			session.closing
				? undefined
				: csmAvailabilityScope(
						session.userId,
						session.preparedSessionId,
						session.transportGeneration
					)
		);
	});

	const workspaceViewer = $derived(
		!session.closing && owner.identity === identity && owner.account !== undefined
			? owner.account
			: owner.hasLiveViewer(session.transportGeneration)
				? undefined
				: currentStartupAccount()?.viewer
	);
	const required = $derived(!isAccountEntryPath(page.url.pathname));
	const workspaceRoute = $derived(page.route.id?.startsWith('/(app)/(workspace)') ?? false);
	const destinationPath = $derived(new URL(accountDestination(page.url), page.url).pathname);
	const account = loadComponent(
		() => import('./AuthenticatedAccount.svelte'),
		() => browser && (workspaceRoute || Boolean(identity)),
		() => session.transportGeneration
	);
	const AuthenticatedAccount = $derived(account.component);
	const accountDriverReady = $derived(
		Boolean(
			identity && session.preparedSessionId === identity && !session.closing && AuthenticatedAccount
		)
	);

	$effect(() => {
		if (!browser) return;
		if (account.failed) owner.withdrawStartup('account-load-failed');
		if (
			account.failed ||
			readiness.status === 'error' ||
			(clerk.isLoaded && !identity) ||
			session.closing ||
			session.phase === 'authentication-error' ||
			session.phase === 'signing-out' ||
			session.phase === 'completing-deletion'
		)
			preparation.cancel();
		else if (workspaceRoute && !accountDriverReady) preparation.warm();
	});

	let lastSessionHint: boolean | undefined;
	$effect(() => {
		if (!browser) return;
		const clearing =
			session.phase === 'signing-out' ||
			session.phase === 'completing-deletion' ||
			(clerk.isLoaded && !identity);
		if (clearing) {
			clearLayoutHintCookie();
			if (lastSessionHint !== false) {
				lastSessionHint = false;
				clearBrowserSessionHintCookie();
			}
		} else if (identity && !session.closing) {
			if (lastSessionHint !== true) {
				lastSessionHint = true;
				writeBrowserSessionHintCookie();
			}
		}
	});

	$effect(() => {
		if (!browser || !(workspaceRoute || identity)) return;
		void preloadDestination(destinationPath).catch(() => {});
		if (
			!session.closing &&
			destinationPath.replace(/\/+$/, '') === '/template' &&
			(!workspaceViewer ||
				(workspaceViewer.templateReady && workspaceViewer.permissions.manageTemplate))
		)
			warmDocumentDestination('template');
	});

	onMount(() => app.start());
	onDestroy(() => {
		app.destroy();
		csmAvailability.dispose();
		preparation.cancel();
	});
</script>

<SessionStatus {controller} />
{@render children()}
{#if browser && identity && session.preparedSessionId === identity && !session.closing && AuthenticatedAccount}
	{#key identity}<AuthenticatedAccount />{/key}
{/if}
{#if (account.failed || account.retrying) && required && identity}
	<div
		role="alert"
		class="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md rounded-xl border-hairline border-edge bg-surface p-4 text-center text-[13px] shadow-floating"
	>
		We couldn’t load your account. Please try again.
		{#if account.reloadRecommended && !account.retrying}<button
				type="button"
				class="ml-1 cursor-pointer underline"
				onclick={() => window.location.reload()}>Reload page</button
			>{:else}<button
				type="button"
				class="ml-1 cursor-pointer underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
				disabled={account.retrying}
				onclick={() => account.retry()}>{account.retrying ? 'Trying again…' : 'Try again'}</button
			>{/if}
		<button class="ml-4 cursor-pointer underline" onclick={() => void session.signOut()}
			>Log out</button
		>
	</div>
{/if}
