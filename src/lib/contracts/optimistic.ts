import type { OptimisticLocalStore } from 'convex/browser';
import type { FunctionArgs } from 'convex/server';
import { api } from '../../convex/_generated/api';

export function optimisticRename(
	store: OptimisticLocalStore,
	args: FunctionArgs<typeof api.contracts.contracts.rename>
) {
	const title = args.title.trim();
	const stateArgs = { contractId: args.contractId };
	const state = store.getQuery(api.contracts.contracts.state, stateArgs);
	if (state) store.setQuery(api.contracts.contracts.state, stateArgs, { ...state, title });
	const home = store.getQuery(api.contracts.contracts.home, {});
	if (home)
		store.setQuery(
			api.contracts.contracts.home,
			{},
			{
				...home,
				page: home.page.map((row) => (row.id === args.contractId ? { ...row, title } : row))
			}
		);
}

export function optimisticRemove(
	store: OptimisticLocalStore,
	args: FunctionArgs<typeof api.contracts.contracts.remove>
) {
	const stateArgs = { contractId: args.contractId };
	if (store.getQuery(api.contracts.contracts.state, stateArgs) !== undefined)
		store.setQuery(api.contracts.contracts.state, stateArgs, null);
	const home = store.getQuery(api.contracts.contracts.home, {});
	if (home)
		store.setQuery(
			api.contracts.contracts.home,
			{},
			{
				...home,
				page: home.page.filter((row) => row.id !== args.contractId)
			}
		);
}
