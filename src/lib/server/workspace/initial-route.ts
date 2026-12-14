import { env } from '$env/dynamic/public';
import type { Handle, RequestEvent } from '@sveltejs/kit';
import { api } from '$convex/_generated/api';
import { contentRequestHints } from '$lib/data/content-hint-codec';
import type { StartupData } from '$lib/data/startup/data';
import {
	sameSavedReadIdentity,
	type SavedStartup,
	type SavedStartupContent
} from '$lib/data/startup/saved';
import {
	sameTemplateReadIdentity,
	type TemplateStartup,
	type TemplateStartupContent
} from '$lib/data/startup/template';
import { workspaceRequest } from './request';

export type SavedResolvedRouteTitle =
	| { kind: 'current'; title: string }
	| { kind: 'unavailable'; title: string }
	| { kind: 'error'; title: string };

export type InitialRouteData = {
	pathname: string;
	startup?: Promise<StartupData | null> | null;
	routeBootstrap?: SavedStartup | null;
	routeContent?: Promise<SavedStartupContent | null> | null;
	resolvedRouteTitle?: SavedResolvedRouteTitle;
	templateBootstrap?: Promise<TemplateStartup | null> | null;
	templateContent?: Promise<TemplateStartupContent | null> | null;
};

type InitialRouteEvent = Pick<
	RequestEvent,
	'isDataRequest' | 'locals' | 'params' | 'request' | 'route' | 'url'
>;

function workspaceRouteKind(routeId: string | null): 'home' | 'saved' | 'template' | null {
	if (routeId === '/(app)/(workspace)/contracts') return 'home';
	if (routeId === '/(app)/(workspace)/contracts/(document)/[id]') return 'saved';
	if (routeId === '/(app)/(workspace)/template') return 'template';
	return null;
}

/**
 * Populate initial-document SSR streams strictly on full document loads (`!isDataRequest`) so
 * workspace routes need no `+page.server.ts` files and warm SPA navigation triggers zero `__data.json` requests.
 */
export async function loadInitialWorkspaceRoute(
	event: InitialRouteEvent
): Promise<InitialRouteData | null> {
	if (event.isDataRequest) return null;
	const kind = workspaceRouteKind(event.route.id);
	if (!kind) return null;
	const pathname = event.url.pathname;

	if (kind === 'home') {
		if (!env.PUBLIC_CONVEX_URL) return { pathname, startup: null };
		const owner = workspaceRequest(event);
		if (!owner) return { pathname, startup: null };
		const startup: Promise<StartupData | null> = owner.stream((client) =>
			client.query(api.platform.startup.homeBootstrap, {})
		);
		return { pathname, startup };
	}

	if (kind === 'template') {
		if (!env.PUBLIC_CONVEX_URL) return { pathname, templateBootstrap: null, templateContent: null };
		const owner = workspaceRequest(event);
		if (!owner) return { pathname, templateBootstrap: null, templateContent: null };
		const contentAbort = new AbortController();
		const templateBootstrap: Promise<TemplateStartup | null> = owner.stream((client) =>
			client.query(api.platform.startup.templateBootstrap, { audience: 'rep' })
		);
		// Fire prose/content in parallel with bootstrap; abort immediately if unavailable or rep-mode.
		const rawContent = owner.optional(
			(client) =>
				client.query(api.platform.startup.templateContent, {
					audience: 'rep',
					hints: contentRequestHints(event.locals.contentHints ?? [])
				}),
			contentAbort.signal
		);
		const templateContent: Promise<TemplateStartupContent | null> = templateBootstrap
			.then(async (current) => {
				if (!current?.identity || !current.viewer?.permissions.manageTemplate) {
					contentAbort.abort();
					return null;
				}
				const result = await rawContent;
				if (!result || !sameTemplateReadIdentity(current.identity, result.identity)) return null;
				return { identity: { ...result.identity, ...owner.identity }, content: result.content };
			})
			.catch(() => {
				contentAbort.abort();
				return null;
			});
		return { pathname, templateBootstrap, templateContent };
	}

	// kind === 'saved'
	const id = event.params.id;
	const contentAbort = new AbortController();
	try {
		if (!id) throw new Error('Contract identifier is unavailable.');
		const owner = workspaceRequest(event);
		if (!owner) throw new Error('Account session is unavailable.');
		const metadata = owner.query((client) =>
			client.query(api.platform.startup.savedBootstrap, { contractId: id })
		);
		// Fire frozen template content in parallel with savedBootstrap; abort immediately on unavailable/error.
		const rawContent = owner.optional(
			(client) =>
				client.query(api.platform.startup.savedContent, {
					contractId: id,
					hints: contentRequestHints(event.locals.contentHints ?? [])
				}),
			contentAbort.signal
		);
		const current = await metadata;
		if (current.status === 'unavailable') {
			contentAbort.abort();
			return {
				pathname,
				routeBootstrap: null,
				routeContent: null,
				resolvedRouteTitle: { kind: 'unavailable', title: 'Contract not found' }
			};
		}
		const expected = current.identity;
		const routeContent: Promise<SavedStartupContent | null> = rawContent
			.then((result) =>
				result && sameSavedReadIdentity(expected, result.identity)
					? { identity: { ...result.identity, ...owner.identity }, content: result.content }
					: null
			)
			.catch(() => null);
		return {
			pathname,
			routeBootstrap: { ...current, ...owner.identity },
			routeContent,
			resolvedRouteTitle: {
				kind: 'current',
				title: current.buyerName ? `Negotiate with ${current.buyerName}` : 'Negotiate a contract'
			}
		};
	} catch {
		contentAbort.abort();
		return {
			pathname,
			routeBootstrap: null,
			routeContent: null,
			resolvedRouteTitle: { kind: 'error', title: 'Couldn’t load contract' }
		};
	}
}

export const initialRouteStreamHandle: Handle = async ({ event, resolve }) => {
	if (!event.isDataRequest) {
		const initial = await loadInitialWorkspaceRoute(event);
		if (initial) event.locals.initialRouteData = initial;
	}
	return resolve(event);
};
