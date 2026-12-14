import type { ConvexClient } from 'convex/browser';
import type { FunctionReference, FunctionReturnType } from 'convex/server';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import type { SavedStartupRead } from './saved';
import type { TemplateStartupRead, TemplateStructureReceipt } from './template';
import {
	SavedStartupAcquisition,
	TemplateStartupAcquisition,
	setSavedStartupAcquisition,
	setTemplateStartupAcquisition,
	type savedStartupOpportunity,
	type templateStartupOpportunity
} from './acquisition';

const activeStartupReleases = new Set<() => void>();

/** Immediately release any lingering cold-startup pre-subscriptions before a user retry. */
export function releaseStartupRouteReads() {
	for (const release of [...activeStartupReleases]) release();
}

/** Register stable route keys while expectAuth queues the initial authenticated frame. */
export function registerStartupRouteReads(
	client: ConvexClient,
	path: string,
	versionId?: Id<'templateVersions'>,
	receipts?: {
		saved: (id: string, state: SavedStartupRead['state']) => void;
		preferences: () => void;
		templateStructure?: (structure: TemplateStructureReceipt | null) => void;
		templateSource?: (source: TemplateStartupRead['source']) => void;
	},
	content?: {
		userId?: string;
		saved?: ReturnType<typeof savedStartupOpportunity>;
		template?: ReturnType<typeof templateStartupOpportunity>;
	}
) {
	const releases: (() => void)[] = [];
	const ignore = () => {};
	path = path.replace(/\/+$/, '') || '/contracts';
	const watch = (subscribe: (onError: () => void, current: () => boolean) => () => void) => {
		let released = false;
		let release: (() => void) | undefined;
		const stop = () => {
			if (released) return;
			released = true;
			release?.();
			release = undefined;
		};
		release = subscribe(stop, () => !released);
		if (released) {
			release();
			release = undefined;
		}
		releases.push(stop);
	};
	if (path === '/contracts')
		watch((onError) => client.onUpdate(api.contracts.contracts.home, {}, ignore, onError));
	else if (/^\/contracts\/[^/]+$/.test(path) && path !== '/contracts/new') {
		let id: string;
		try {
			id = decodeURIComponent(path.slice('/contracts/'.length));
		} catch {
			return ignore;
		}
		let saved: SavedStartupAcquisition | undefined;
		let releaseSaved: (() => void) | undefined;
		let active = true;
		const acquire = (next: Id<'templateVersions'>, companyId?: string) => {
			if (!active) return;
			if (saved?.versionId !== next) {
				releaseSaved?.();
				saved = new SavedStartupAcquisition(
					client,
					next,
					content?.userId,
					content?.saved?.expected.templateVersionId === next ? content.saved : undefined,
					() => active,
					() => receipts?.saved(id, null)
				);
				releaseSaved = setSavedStartupAcquisition(client, saved);
			}
			if (companyId) saved!.observeCompany(companyId);
		};
		releases.push(() => {
			active = false;
			releaseSaved?.();
		});
		if (versionId) acquire(versionId);
		watch((onError, current) =>
			client.onUpdate(
				api.contracts.contracts.state,
				{ contractId: id },
				(state) => {
					if (!current()) return;
					receipts?.saved(id, state);
					if (state) acquire(state.templateVersionId, state.companyId);
					else {
						releaseSaved?.();
						saved = undefined;
					}
				},
				() => {
					if (!current()) return;
					receipts?.saved(id, null);
					releaseSaved?.();
					saved = undefined;
					onError();
				}
			)
		);
		watch((onError, current) =>
			client.onUpdate(
				api.accounts.accounts.uiPreferences,
				{},
				() => {
					if (current()) receipts?.preferences();
				},
				() => {
					if (!current()) return;
					receipts?.preferences();
					onError();
				}
			)
		);
	} else if (path === '/template') {
		watch((onError, current) =>
			client.onUpdate(
				api.playbook.items.currentStructure,
				{ audience: 'rep' },
				(structure) => {
					if (current()) receipts?.templateStructure?.(structure);
				},
				() => {
					if (!current()) return;
					receipts?.templateStructure?.(null);
					onError();
				}
			)
		);
		let active = true;
		const source = new TemplateStartupAcquisition(
			client,
			content?.template,
			() => active,
			(value) => receipts?.templateSource?.(value)
		);
		const release = setTemplateStartupAcquisition(client, source);
		releases.push(() => {
			active = false;
			release();
		});
	} else if (path === '/template/setup') {
		watch((onError) => client.onUpdate(api.templates.setup.status, {}, ignore, onError));
		watch((onError) => client.onUpdate(api.csm.bookings.cachedAvailability, {}, ignore, onError));
	} else if (path === '/team')
		watch(
			(onError) =>
				client.onPaginatedUpdate_experimental(
					// The SDK supplies paginationOpts; its experimental signature still requires it.
					api.accounts.profiles.colleagues as FunctionReference<
						'query',
						'public',
						{},
						FunctionReturnType<typeof api.accounts.profiles.colleagues>
					>,
					{},
					{ initialNumItems: 50 },
					ignore,
					onError
				).unsubscribe
		);
	if (!releases.length) return ignore;
	let released = false;
	const releaseAll = () => {
		if (released) return;
		released = true;
		activeStartupReleases.delete(releaseAll);
		for (const release of releases) release();
	};
	activeStartupReleases.add(releaseAll);
	return releaseAll;
}
