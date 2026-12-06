<script lang="ts">
	import { page } from '$app/state';
	import { useTemplateStartup } from '../../data/startup/data';
	import {
		savedStartupOpportunity,
		templateStartupOpportunity
	} from '../../data/startup/acquisition';
	import { savedStartupScopeMatches } from '../../data/startup/saved';
	import { registerStartupRouteReads } from '../../data/startup/route-reads';
	import {
		INVITATION_PATH,
		accountDestination,
		isCreateAccountPath
	} from '../../workspace/navigation';
	import { warmDocumentDestination } from '../../workspace/destination-code';
	import { useAccountContext } from '../state/account-context.svelte';
	import { browser } from '$app/environment';
	import { env } from '$env/dynamic/public';
	import { ConvexClient } from 'convex/browser';
	import { setConvexClientContext, _authContextKey } from 'convex-svelte';
	import { useClerkContext } from 'svelte-clerk';
	import { useViewerSession } from '../../workspace/state/viewer-session.svelte';
	import { ConvexConnection } from '../../data/state/convex-connection.svelte';
	import { ReadAttempt, waitForRead } from '../../data/attempt';
	import { useStartupPreparation } from '../../data/startup/preparation';
	import { recordStartup } from '../../data/startup/perf';
	import { onDestroy, setContext, untrack, type Snippet } from 'svelte';
	let { children }: { children: Snippet } = $props();
	const clerk = useClerkContext();
	const publication = useAccountContext()!;
	const templateStartup = useTemplateStartup();
	const owner = useViewerSession();
	const sessionId = untrack(() => clerk.auth.sessionId ?? clerk.session?.id);
	const initialGeneration = untrack(() => owner.transportGeneration);
	const transport = new ConvexConnection(
		useStartupPreparation().take() ??
			new ConvexClient(env.PUBLIC_CONVEX_URL!, {
				disabled: !browser,
				initialAuthTokenReuse: true,
				expectAuth: true
			})
	);
	const startupPath = $derived(new URL(accountDestination(page.url), page.url).pathname);
	const startupVersionId = $derived.by(() => {
		const bootstrap =
			page.data.initialRouteData?.pathname === page.url.pathname
				? page.data.initialRouteData.routeBootstrap
				: null;
		return bootstrap?.kind === 'current' &&
			bootstrap.sessionId === sessionId &&
			bootstrap.userId === owner.userId &&
			owner.transportGeneration === initialGeneration &&
			startupPath.replace(/\/+$/, '') === `/contracts/${bootstrap.state._id}`
			? bootstrap.templateVersionId
			: undefined;
	});
	let startupReadsRetired = $state(false);
	const startupAccountEligible = $derived.by(() => {
		if (publication.rejected) return false;
		const account = publication.account;
		if (account === undefined) return true;
		return Boolean(
			account &&
				!account.needsInitialization &&
				account.membership &&
				account.company &&
				!account.company.deletion
		);
	});
	const startupReadsActive = $derived(
		!startupReadsRetired &&
			startupAccountEligible &&
			!isCreateAccountPath(page.url.pathname) &&
			page.url.pathname.replace(/\/+$/, '') !== INVITATION_PATH &&
			owner.preparedSessionId === sessionId &&
			!owner.closing &&
			owner.phase !== 'authentication-error' &&
			owner.phase !== 'signing-out' &&
			owner.phase !== 'completing-deletion'
	);
	$effect(() => {
		if (
			!startupReadsActive ||
			!owner.workspaceAdmitted ||
			!page.route.id?.startsWith('/(app)/(workspace)') ||
			page.url.pathname !== startupPath
		)
			return;
		// Login can admit the account before navigation reaches its workspace destination.
		const timer = setTimeout(() => {
			startupReadsRetired = true;
		}, 1_500);
		return () => clearTimeout(timer);
	});
	$effect(() => {
		if (!startupReadsActive) return;
		const client = transport.current;
		const generation = owner.transportGeneration;
		const userId = owner.userId;
		const identity = sessionId && userId ? { sessionId, userId, generation } : undefined;
		const path = startupPath.replace(/\/+$/, '');
		if (/^\/contracts\/[^/]+$/.test(path) && path !== '/contracts/new')
			warmDocumentDestination('saved');
		return registerStartupRouteReads(
			client,
			startupPath,
			untrack(() => startupVersionId),
			identity
				? {
						saved: (id, state) => publication.recordSavedStartupRead(identity, id, state),
						preferences: () => publication.recordStartupPreferencesRead(identity),
						templateStructure: (structure) =>
							publication.recordTemplateStructureRead(identity, structure),
						templateSource: (source) => publication.recordTemplateSourceRead(identity, source)
					}
				: undefined,
			untrack(() => {
				const saved =
					page.data.initialRouteData?.pathname === page.url.pathname
						? page.data.initialRouteData.routeBootstrap
						: null;
				const matchingSaved =
					saved?.kind === 'current' &&
					saved.sessionId === sessionId &&
					saved.userId === userId &&
					owner.transportGeneration === initialGeneration &&
					!publication.startupWithdrawal &&
					publication.startupScopeMatches(saved.viewer) &&
					savedStartupScopeMatches(saved, publication.account ?? saved.viewer) &&
					path === `/contracts/${saved.state._id}`
						? saved
						: null;
				const template = templateStartup?.opportunity();
				return {
					userId: userId ?? undefined,
					saved: savedStartupOpportunity(client, env.PUBLIC_CONVEX_URL ?? '', matchingSaved),
					template: templateStartupOpportunity(
						client,
						env.PUBLIC_CONVEX_URL ?? '',
						template &&
							template.sessionId === sessionId &&
							template.userId === userId &&
							path === '/template'
							? template
							: null
					)
				};
			})
		);
	});
	let authenticated = $state(false);
	let loading = $state(true);
	let configured = $state(false);
	let attempt = 0;
	let lifetime = new AbortController();
	let authentication: ReadAttempt | undefined;
	let generation = initialGeneration;
	setConvexClientContext(transport.client);
	publication.account = undefined;
	publication.rejected = false;
	publication.loading = true;
	publication.authenticated = false;
	publication.client = transport.client;
	publication.identity = sessionId;
	setContext(_authContextKey, {
		get isLoading() {
			return owner.transportGeneration !== generation || loading;
		},
		get isAuthenticated() {
			return owner.transportGeneration === generation && authenticated;
		}
	});
	$effect(() => {
		const loaded = clerk.isLoaded;
		const currentSessionId = clerk.session?.id;
		const nextGeneration = owner.transportGeneration;
		untrack(() => {
			if (
				!loaded ||
				currentSessionId !== sessionId ||
				(configured && nextGeneration === generation)
			)
				return;
			const previous = authentication;
			authentication = undefined;
			previous?.abort();
			lifetime.abort();
			lifetime = new AbortController();
			if (nextGeneration !== generation) {
				void transport
					.replace(
						new ConvexClient(env.PUBLIC_CONVEX_URL!, {
							disabled: !browser,
							initialAuthTokenReuse: true,
							expectAuth: true
						})
					)
					.catch((error) => console.error('Unable to close the previous Convex client.', error));
				generation = nextGeneration;
			}
			if (!sessionId) {
				loading = false;
				authenticated = false;
				return;
			}
			const current = ++attempt;
			const signal = lifetime.signal;
			const initial = new ReadAttempt(15_000);
			authentication = initial;
			initial.signal.addEventListener(
				'abort',
				() => {
					if (current !== attempt || signal.aborted || authentication !== initial) return;
					lifetime.abort();
					authenticated = false;
					loading = false;
				},
				{ once: true }
			);
			loading = true;
			authenticated = false;
			transport.current.setAuth(
				async ({ forceRefreshToken }) => {
					if (current !== attempt || signal.aborted || clerk.session?.id !== sessionId) return null;
					const tokenAttempt = new ReadAttempt(15_000, signal);
					try {
						const skipCache = forceRefreshToken || generation !== initialGeneration;
						const token = await waitForRead(
							clerk.session!.getToken({ skipCache }),
							tokenAttempt.signal
						);
						return current === attempt && !signal.aborted && clerk.session?.id === sessionId
							? token
							: null;
					} catch {
						if (current === attempt && !signal.aborted) {
							lifetime.abort();
							initial.complete();
							authenticated = false;
							loading = false;
						}
						return null;
					} finally {
						tokenAttempt.complete();
					}
				},
				(accepted) => {
					if (current !== attempt || signal.aborted || clerk.session?.id !== sessionId) return;
					initial.complete();
					if (accepted && loading) recordStartup('backend-authenticated');
					authenticated = accepted;
					loading = false;
				}
			);
			configured = true;
		});
	});
	$effect(() => {
		const isLoading = owner.transportGeneration !== generation || loading;
		const accepted = owner.transportGeneration === generation && authenticated;
		untrack(() => {
			publication.loading = isLoading;
			publication.authenticated = accepted;
			owner.reportAuth(isLoading, accepted);
		});
	});
	onDestroy(() => {
		attempt++;
		lifetime.abort();
		authentication?.abort();
		void transport.close().catch((error) => console.error('Unable to close Convex.', error));
	});
</script>

{@render children()}
