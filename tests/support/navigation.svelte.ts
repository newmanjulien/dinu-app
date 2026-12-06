export const page = $state({
	url: new URL('https://test.local/contracts/contract-a'),
	route: { id: '/(app)/(workspace)/contracts/(document)/[id]' },
	params: {} as Record<string, string | undefined>,
	data: {} as Record<string, unknown>,
	state: {} as App.PageState
});
export const screen = $state({
	home: false,
	destination: { kind: 'saved', id: 'contract-a' } as
		{ kind: 'new' } | { kind: 'saved'; id: string }
});
let navigate: (path: string) => Promise<void> = async () => {};
export const setNavigate = (handler: typeof navigate) => {
	navigate = handler;
};
export const goto = (path: string) => navigate(path);
export const resolve = (path: string) => path;
export const beforeNavigate = () => {};
export const preloadCode = async () => {};

export const navigating = $state({ to: null as null | { url: URL } });
export const replaceState = (url: URL, state: App.PageState) => {
	page.url = url;
	page.state = state;
};

export const afterNavigate = () => {};
export const onNavigate = () => {};
export const invalidateAll = async () => {};
