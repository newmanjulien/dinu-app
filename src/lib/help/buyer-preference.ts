/** Anonymous buyers keep their "Don't show this again" choice per browser. */
const key = 'dinu:help:buyer-link-buyer:hidden';

export function readBuyerHelpHidden(): boolean {
	try {
		return localStorage.getItem(key) === '1';
	} catch {
		return false;
	}
}

export function writeBuyerHelpHidden(hidden: boolean) {
	if (hidden) localStorage.setItem(key, '1');
	else localStorage.removeItem(key);
}
