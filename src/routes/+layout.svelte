<script lang="ts">
	import '../app.css';
	import interfaceFont from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';
	import { page } from '$app/state';
	import { describeRoute } from '$lib/workspace/routes';
	import { setPageMetadata } from '$lib/workspace/state/page-metadata.svelte';
	import { env } from '$env/dynamic/public';
	import {
		setDocumentNavigation,
		type DocumentScrollSnapshot
	} from '$lib/document/runtime/navigation.svelte';
	let { children } = $props();
	const convexOrigin = env.PUBLIC_CONVEX_URL ? new URL(env.PUBLIC_CONVEX_URL).origin : undefined;
	const documentNavigation = setDocumentNavigation();
	export const snapshot = {
		capture: (): DocumentScrollSnapshot => documentNavigation.capture(),
		restore: (value: DocumentScrollSnapshot) => documentNavigation.restore(value)
	};
	const metadata = setPageMetadata();
	const route = $derived(describeRoute(page.route.id));
	const tabTitle = $derived.by(() => {
		const override = metadata.override;
		const currentOverride =
			override?.routeId === page.route.id && override.pathname === page.url.pathname
				? override.title
				: undefined;
		if (route.presentation === 'buyer-document')
			return currentOverride === 'View contract as buyer' &&
				page.data.resolvedRouteTitle?.kind === 'current'
				? currentOverride
				: (page.data.resolvedRouteTitle?.title ?? '');
		if (route.document === 'saved') {
			const initialTitle =
				page.data.initialRouteData?.pathname === page.url.pathname
					? page.data.initialRouteData.resolvedRouteTitle?.title
					: undefined;
			return currentOverride ?? initialTitle ?? route.title;
		}
		if (currentOverride) return currentOverride;
		return route.title;
	});
</script>

<svelte:head>
	{#if convexOrigin}
		<link rel="preconnect" href={convexOrigin} crossorigin="anonymous" />
	{/if}
	<link rel="preload" href={interfaceFont} as="font" type="font/woff2" crossorigin="anonymous" />
	<title>{tabTitle}</title>
	<meta name="description" content={route.description ?? ''} />
</svelte:head>

{@render children()}
