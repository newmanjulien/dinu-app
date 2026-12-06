<script lang="ts">
	import { page } from '$app/state';
	import { useClerkContext } from 'svelte-clerk';
	import { untrack, type Snippet } from 'svelte';
	import { useAccountContext } from '../../auth/state/account-context.svelte';
	import { useClerkReadiness } from '../../auth/clerk-readiness';
	import {
		setStartupData,
		setStartupPreview,
		setStartupHome,
		setStartupAccount,
		setSavedStartup,
		setTemplateStartup,
		type StartupData
	} from '../startup/data';
	import { savedStartupScopeMatches } from '../startup/saved';
	import {
		templateStartupScopeMatches,
		templateStartupReadMatches,
		type TemplateStartup
	} from '../startup/template';
	let { children }: { children: Snippet } = $props();
	const clerk = useClerkContext();
	const owner = useAccountContext()!;
	const readiness = useClerkReadiness();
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
	const saved = initialSaved?.kind === 'current' ? initialSaved : null;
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
	const currentInitialData = () =>
		page.data.initialRouteData?.pathname === page.url.pathname ? page.data.initialRouteData : null;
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
	let data = $state.raw<StartupData | null>(null);
	let savedOwned = $state(false);
	$effect(() => {
		const activeInitial = currentInitialData();
		const matches = Boolean(
			saved &&
			page.route.id === '/(app)/(workspace)/contracts/(document)/[id]' &&
			activeInitial?.routeBootstrap === saved &&
			page.params.id === saved.state._id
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
		// Only this hard-load Home request owns the preview, never a later route or retry.
		const currentRequest = currentInitialData()?.startup ?? null;
		const home = page.route.id === '/(app)/(workspace)/contracts';
		const request = home && currentRequest === initialRequest ? initialRequest : null;
		let active = true;
		untrack(() => (data = null));
		if (initialRequest && (!home || currentRequest !== initialRequest))
			untrack(() => owner.withdrawStartup('route-replaced'));
		if (request)
			void Promise.resolve(request)
				.then((result) => {
					if (active && (!result || owner.acceptStartup(result, result.viewer))) data = result;
				})
				.catch(() => {});
		return () => {
			active = false;
		};
	});
	const current = (preview = false) => {
		if (!data || (preview && page.route.id !== '/(app)/(workspace)/contracts')) return null;
		return owner.canUseStartup(
			data,
			{
				loaded: clerk.isLoaded,
				sessionId: clerk.auth.sessionId ?? clerk.session?.id,
				userId: clerk.auth.userId ?? clerk.user?.id,
				failed: readiness.status === 'error'
			},
			preview
		) && owner.startupScopeMatches(data.viewer)
			? data
			: null;
	};
	setStartupData(() => current());
	const currentSaved = () => {
		if (
			!savedOwned ||
			!saved ||
			page.route.id !== '/(app)/(workspace)/contracts/(document)/[id]' ||
			currentInitialData()?.routeBootstrap !== saved ||
			page.params.id !== saved.state._id
		)
			return null;
		return owner.canUseStartup(
			saved,
			{
				loaded: clerk.isLoaded,
				sessionId: clerk.auth.sessionId ?? clerk.session?.id,
				userId: clerk.auth.userId ?? clerk.user?.id,
				failed: readiness.status === 'error'
			},
			false
		) &&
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
		return owner.canUseStartup(
			value,
			{
				loaded: clerk.isLoaded,
				sessionId: clerk.auth.sessionId ?? clerk.session?.id,
				userId: clerk.auth.userId ?? clerk.user?.id,
				failed: readiness.status === 'error'
			},
			false
		) && owner.startupScopeMatches(value.viewer)
			? value
			: null;
	};
	setStartupAccount(() => current() ?? currentSaved() ?? currentTemplate());
	setTemplateStartup({
		read: () => currentTemplate(),
		opportunity: () => currentTemplate(true),
		content: templateContent
	});
	setSavedStartup({ read: currentSaved, content });
	setStartupPreview(() => current(true));
	setStartupHome(() => {
		const value = current();
		return value?.home ? { ...value.home, sessionId: value.sessionId, userId: value.userId } : null;
	});
</script>

{@render children()}
