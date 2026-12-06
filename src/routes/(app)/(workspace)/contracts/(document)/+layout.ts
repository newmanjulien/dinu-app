import type { ContractDestination } from '$lib/contracts/saved';
import type { LayoutLoad } from './$types';

export const load: LayoutLoad = ({ params }) => ({
	contractDestination: (params.id
		? { kind: 'saved', id: params.id }
		: { kind: 'new' }) satisfies ContractDestination
});
