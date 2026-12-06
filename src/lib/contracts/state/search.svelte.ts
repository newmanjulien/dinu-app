import { getContext, setContext } from 'svelte';

export const HOME_SEARCH_SETTLE_MS = 500;

export class ContractsSearchSession {
	value = $state('');
	query = $state('');
	viewQuery = '';
	contractRows = 4;
}

class ContractsSearch {
	constructor(private session: () => ContractsSearchSession | undefined) {}

	get current() {
		return this.session();
	}
}

const key = Symbol('contracts-search');
export const setContractsSearch = (session: () => ContractsSearchSession | undefined) =>
	setContext(key, new ContractsSearch(session));
export const useContractsSearch = () => getContext<ContractsSearch | undefined>(key);
