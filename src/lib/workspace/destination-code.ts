/** Share intent and demand imports, retrying failed downloads on the next demand. */
function shared<T>(load: () => Promise<T>) {
	let pending: Promise<T> | undefined;
	return () =>
		(pending ??= load().catch((error) => {
			pending = undefined;
			throw error;
		}));
}

export const loadDocumentHost = shared(() => import('./components/DocumentHost.svelte'));
export const loadDocumentWorkspace = shared(
	() => import('$lib/document/runtime/workspace-factory')
);
export const loadTemplateWorkspace = shared(
	() => import('$lib/templates/components/TemplateWorkspace.svelte')
);
export const loadContractCreation = shared(
	() => import('$lib/contracts/components/ContractCreation.svelte')
);
export const loadSavedContract = shared(
	() => import('$lib/contracts/components/SavedContract.svelte')
);

/** Caller admits the destination; this downloads code only. */
export function warmDocumentDestination(kind: 'template' | 'saved' | 'new') {
	void Promise.all([
		loadDocumentHost(),
		loadDocumentWorkspace(),
		kind === 'template'
			? loadTemplateWorkspace()
			: kind === 'new'
				? loadContractCreation()
				: loadSavedContract()
	]).catch(() => {});
}
