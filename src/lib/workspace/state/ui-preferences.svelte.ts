import type { OptimisticLocalStore } from 'convex/browser';
import { getContext, setContext, untrack } from 'svelte';
import { api } from '../../../convex/_generated/api.js';
import { useReadQuery } from '../../data/state/read-query.svelte';
import type { SavedStartup } from '../../data/startup/saved';
const key = Symbol('ui-preferences');
export function setUiPreferences(query: ReturnType<typeof createUiPreferences>) {
	return setContext(key, query);
}
export function createUiPreferences(
	required: () => boolean,
	available: () => boolean,
	generation: () => number,
	startup: () => SavedStartup | null = () => null
) {
	let consumers = $state(0);
	const initialGeneration = untrack(generation);
	let startupRetired = $state(false);
	const read = useReadQuery(
		api.accounts.accounts.uiPreferences,
		() => (available() && (required() || consumers > 0) ? {} : 'skip'),
		generation
	);
	$effect(() => {
		if (
			read.currentData !== undefined ||
			read.currentRejected ||
			read.error ||
			generation() !== initialGeneration
		)
			startupRetired = true;
	});
	return {
		get data() {
			if (!available()) return undefined;
			if (read.data !== undefined) return read.data;
			return !startupRetired && !read.error && !read.rejected && generation() === initialGeneration
				? startup()?.uiPreferences
				: undefined;
		},
		get currentData() {
			return read.currentData;
		},
		get error() {
			return read.error;
		},
		get rejected() {
			return read.rejected;
		},
		get currentRejected() {
			return read.currentRejected;
		},
		get isLoading() {
			return read.isLoading;
		},
		get retrying() {
			return read.retrying;
		},
		get isStale() {
			return read.isStale;
		},
		retry() {
			startupRetired = true;
			read.retry();
		},
		retain() {
			untrack(() => consumers++);
			let released = false;
			return () => {
				if (released) return;
				released = true;
				untrack(() => consumers--);
			};
		}
	};
}
export function useUiPreferences() {
	return getContext<ReturnType<typeof createUiPreferences>>(key);
}

export function optimisticCollapsed(store: OptimisticLocalStore, collapsed: boolean) {
	const current = store.getQuery(api.accounts.accounts.uiPreferences, {});
	if (current)
		store.setQuery(
			api.accounts.accounts.uiPreferences,
			{},
			{ ...current, supportWidgetCollapsed: collapsed }
		);
}
export function optimisticHelp(
	store: OptimisticLocalStore,
	variant: 'contract' | 'contractComments',
	hidden: boolean
) {
	const current = store.getQuery(api.accounts.accounts.uiPreferences, {});
	if (current)
		store.setQuery(
			api.accounts.accounts.uiPreferences,
			{},
			{ ...current, helpPreferences: { ...current.helpPreferences, [variant]: hidden } }
		);
}
