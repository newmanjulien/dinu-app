import type { WorkspaceDestinations } from '$lib/workspace/state/context.svelte';
import { observeHomeWarming } from '$lib/document/runtime/render-perf';
import { untrack } from 'svelte';
import type { Action } from 'svelte/action';
import type { SavedContractCard } from '../card';

type WarmingOptions = {
	destinations: WorkspaceDestinations;
	current: () => boolean;
	canStart: () => boolean;
};

/** Disposable viewport facts for the scoped coordinator, attached only by the admitted Home contributor. */
export function createVisibleContractWarming(options: WarmingOptions) {
	const { destinations } = options;
	const home = destinations.home(options);
	const cards = new Map<HTMLElement, SavedContractCard>();
	const intersecting = new Set<Element>();
	const promoted = new Set<string>();
	let searching = $state(false);
	let pending = $state(true);
	let hidden = $state(document.visibilityState === 'hidden');
	let destroyed = false;
	let rankingScheduled = false;
	let releaseObservation: (() => void) | undefined;
	const ready = () => !destroyed && options.current() && options.canStart() && !pending && !hidden;
	function candidates() {
		if (destroyed || rankingScheduled) return;
		rankingScheduled = true;
		queueMicrotask(() => {
			rankingScheduled = false;
			if (!destroyed) publishCandidates();
		});
	}
	function visible(node: HTMLElement) {
		if (!node.isConnected || !node.getClientRects().length || (observer && !intersecting.has(node)))
			return false;
		const rect = node.getBoundingClientRect();
		return (
			rect.width > 0 &&
			rect.height > 0 &&
			rect.bottom > 0 &&
			rect.right > 0 &&
			rect.top < window.innerHeight &&
			rect.left < window.innerWidth
		);
	}
	function intent(node: HTMLElement) {
		const anchor = node.querySelector<HTMLAnchorElement>('a[data-contract-destination]');
		return Boolean(anchor && (anchor.matches(':hover') || anchor === document.activeElement));
	}
	function promote(id: string) {
		if (!ready() || promoted.has(id)) return;
		promoted.add(id);
		destinations.prepare('/contracts/' + id);
	}
	function publishCandidates() {
		// Inspect actual layout on every event-driven reconciliation, including without IntersectionObserver.
		const entries = [...cards.entries()].filter(([node, card]) => {
			if (!visible(node)) {
				promoted.delete(card._id);
				return false;
			}
			if (intent(node)) promote(card._id);
			else promoted.delete(card._id);
			return true;
		});
		const ranked = entries
			.sort(([a], [b]) =>
				a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
			)
			.map(([, card], order) => ({ card, order }))
			.sort(
				(a, b) =>
					Number(promoted.has(b.card._id)) - Number(promoted.has(a.card._id)) ||
					b.card.savedAt - a.card.savedAt ||
					a.order - b.order
			)
			.map(({ card }) => card);
		home.publish(
			ranked,
			ranked.filter((card) => promoted.has(card._id)).map((card) => card._id),
			searching,
			pending
		);
	}
	const stop = $effect.root(() => {
		$effect(() => {
			void searching;
			void pending;
			void ready();
			untrack(candidates);
		});
	});
	// Observers are notifications; actual viewport/layout always decides eligibility.
	const observer =
		typeof IntersectionObserver === 'undefined'
			? undefined
			: new IntersectionObserver((entries) => {
					if (destroyed) return;
					for (const entry of entries) {
						if (!cards.has(entry.target as HTMLElement)) continue;
						if (entry.isIntersecting) intersecting.add(entry.target);
						else intersecting.delete(entry.target);
					}
					candidates();
				});
	const resizeObserver =
		typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(candidates);
	const observe: Action<HTMLElement, SavedContractCard> = (node, card) => {
		if (destroyed || !options.current()) return;
		releaseObservation ??= observeHomeWarming();
		cards.set(node, card);
		observer?.observe(node);
		resizeObserver?.observe(node);
		candidates();
		return {
			update(next) {
				if (destroyed || !options.current()) return;
				if (card._id !== next._id) promoted.delete(card._id);
				card = next;
				cards.set(node, next);
				candidates();
			},
			destroy() {
				observer?.unobserve(node);
				intersecting.delete(node);
				resizeObserver?.unobserve(node);
				cards.delete(node);
				promoted.delete(card._id);
				candidates();
			}
		};
	};
	const interaction = (event: Event) => {
		if (destroyed || !options.current()) return;
		const activation =
			event instanceof MouseEvent
				? event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
				: event instanceof KeyboardEvent &&
					event.key === 'Enter' &&
					!event.metaKey &&
					!event.ctrlKey &&
					!event.shiftKey &&
					!event.altKey;
		const anchor =
			event.target instanceof Element
				? event.target.closest<HTMLAnchorElement>('a[data-contract-destination]')
				: null;
		const node = anchor?.closest<HTMLElement>('article');
		if (
			activation &&
			anchor &&
			node &&
			cards.has(node) &&
			visible(node) &&
			(!anchor.target || anchor.target === '_self') &&
			!anchor.hasAttribute('download') &&
			new URL(anchor.href).origin === location.origin
		) {
			const id = anchor.dataset.contractDestination;
			if (id) {
				destinations.reserveCardIntent(id);
				destinations.prepare('/contracts/' + id);
			}
		}
		candidates();
	};
	const visibility = () => {
		hidden = document.visibilityState === 'hidden';
		candidates();
	};
	const listenerOptions = { passive: true, capture: true };
	for (const event of ['scroll', 'keydown', 'pointerdown', 'click'])
		window.addEventListener(event, interaction, listenerOptions);
	window.addEventListener('resize', candidates, listenerOptions);
	document.addEventListener('visibilitychange', visibility);
	return {
		observe,
		searching(value: boolean) {
			if (!destroyed && searching !== value) searching = value;
		},
		pending(value: boolean) {
			if (!destroyed && pending !== value) pending = value;
		},
		warm(id: string) {
			if (!ready() || ![...cards].some(([node, card]) => card._id === id && visible(node))) return;
			promote(id);
			candidates();
		},
		cool(id: string) {
			if (!destroyed && promoted.delete(id)) candidates();
		},
		destroy() {
			if (destroyed) return;
			destroyed = true;
			stop();
			for (const event of ['scroll', 'keydown', 'pointerdown', 'click'])
				window.removeEventListener(event, interaction, true);
			window.removeEventListener('resize', candidates, true);
			document.removeEventListener('visibilitychange', visibility);
			home.destroy();
			releaseObservation?.();
			observer?.disconnect();
			resizeObserver?.disconnect();
			cards.clear();
			intersecting.clear();
			promoted.clear();
		}
	};
}
