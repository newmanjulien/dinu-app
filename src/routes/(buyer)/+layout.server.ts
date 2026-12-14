import { env } from '$env/dynamic/public';
import { api } from '$convex/_generated/api';
import { ensureBuyerCookie } from '$lib/server/cookies';
import { ServerReadOwner } from '$lib/server/data/request-reads';
import { contentRequestHints } from '$lib/data/content-hint-codec';
import {
	sameBuyerReadIdentity,
	type BuyerPageContext,
	type BuyerStartup,
	type BuyerStartupContent
} from '$lib/buyer/startup';
import type { LayoutServerLoad } from './$types';

/**
 * INVARIANT: Blocking TTFB awaits only `pageContext` (zero templateVersion/source/revision reads).
 * Heavy `buyerBootstrap` and `buyerContent` stream in parallel under a child `AbortController` and
 * abort immediately on `account-error`, `unavailable`, or request failure.
 */
export const load: LayoutServerLoad = async ({
	cookies,
	params,
	locals,
	request,
	url,
	isDataRequest
}) => {
	const token = params.token;
	let buyerBootstrap: Promise<BuyerStartup | null> | null = null;
	let buyerContent: Promise<BuyerStartupContent | null> | null = null;
	let hasAccountSession = false;
	let resolvedRouteTitle:
		| {
				kind: 'current';
				title: string;
				context: BuyerPageContext;
		  }
		| { kind: 'unavailable' | 'error' | 'account-error'; title: string };
	const speculativeAbort = new AbortController();
	try {
		if (!token || !env.PUBLIC_CONVEX_URL) throw new Error('Buyer link is unavailable.');
		const reads = new ServerReadOwner(env.PUBLIC_CONVEX_URL, request.signal);
		if (!isDataRequest) {
			buyerBootstrap = reads.stream(
				(client) => client.query(api.buyer.links.routeBootstrap, { token }),
				undefined,
				speculativeAbort.signal
			);
			const rawContent = reads.stream(
				(client) =>
					client.query(api.buyer.links.routeContent, {
						token,
						hints: contentRequestHints(locals.contentHints ?? [])
					}),
				undefined,
				speculativeAbort.signal
			);
			buyerContent = buyerBootstrap
				.then(async (current) => {
					if (current?.status !== 'current' || current.identity.token !== token) {
						speculativeAbort.abort();
						return null;
					}
					const result = await rawContent;
					return result && sameBuyerReadIdentity(current.identity, result.identity)
						? { identity: result.identity, content: result.content }
						: null;
				})
				.catch(() => {
					speculativeAbort.abort();
					return null;
				});
		}
		const credential = await reads.read(async () => locals.buyerPageCredential?.());
		if (!credential || credential.kind === 'unknown') {
			speculativeAbort.abort();
			resolvedRouteTitle = { kind: 'account-error', title: 'Couldn’t check your account' };
		} else {
			hasAccountSession = credential.kind === 'account';
			const current = await reads.query(
				(client) => client.query(api.buyer.links.pageContext, { token }),
				async () => (credential.kind === 'account' ? credential.token : undefined)
			);
			if (current.status === 'unavailable') {
				speculativeAbort.abort();
				resolvedRouteTitle = { kind: 'unavailable', title: 'Link unavailable' };
			} else if (current.status === 'account-error') {
				speculativeAbort.abort();
				resolvedRouteTitle = { kind: 'account-error', title: 'Couldn’t check your account' };
			} else {
				if (current.audience === 'buyer') ensureBuyerCookie(cookies, url.protocol === 'https:');
				resolvedRouteTitle = {
					kind: 'current',
					context: current,
					title: current.audience === 'seller' ? 'View contract as buyer' : 'Review your contract'
				};
			}
		}
	} catch {
		speculativeAbort.abort();
		resolvedRouteTitle = { kind: 'error', title: 'Couldn’t open contract' };
	}
	return {
		resolvedRouteTitle,
		buyerBootstrap: resolvedRouteTitle.kind === 'current' ? buyerBootstrap : null,
		buyerContent: resolvedRouteTitle.kind === 'current' ? buyerContent : null,
		hasAccountSession
	};
};
