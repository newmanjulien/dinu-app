import { getContext, setContext } from 'svelte';

type CopyNotice = { message: string; kind: 'success' | 'error' };

/** Workspace-owned so closing a menu or removing a card cannot remove its feedback. */
export class BuyerLinkCopyFeedback {
	notice = $state.raw<CopyNotice | null>(null);
	private timer: ReturnType<typeof setTimeout> | undefined;
	private alive = true;

	show = (created: boolean) => {
		this.publish(
			{ message: created ? 'Link created and copied' : 'Link copied', kind: 'success' },
			2500
		);
	};

	showError = (message: string) => {
		this.publish({ message, kind: 'error' }, 5000);
	};

	private publish(notice: CopyNotice, durationMs: number) {
		if (!this.alive) return;
		clearTimeout(this.timer);
		this.notice = notice;
		this.timer = setTimeout(() => (this.notice = null), durationMs);
	}

	clear() {
		clearTimeout(this.timer);
		this.notice = null;
	}

	destroy() {
		this.alive = false;
		this.clear();
	}
}

const key = Symbol('buyer-link-copy-feedback');
export const setBuyerLinkCopyFeedback = () => setContext(key, new BuyerLinkCopyFeedback());
type CopyFeedback = Pick<BuyerLinkCopyFeedback, 'notice' | 'show' | 'showError'>;
export const getBuyerLinkCopyFeedback = () => getContext<CopyFeedback>(key);

/** Retiring a live scope fences callbacks without destroying the persistent feedback owner. */
export function setBuyerLinkCopyScope(current: () => boolean) {
	const feedback = getBuyerLinkCopyFeedback();
	return setContext<CopyFeedback>(key, {
		get notice() {
			return feedback.notice;
		},
		show: (created) => {
			if (current()) feedback.show(created);
		},
		showError: (message) => {
			if (current()) feedback.showError(message);
		}
	});
}
