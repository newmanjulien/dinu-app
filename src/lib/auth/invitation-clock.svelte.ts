import { onMount } from 'svelte';

const MAX_TIMEOUT_MS = 2_147_483_647;

/** Invitation reads stay time-independent; screens expire locally at the next boundary. */
export function useInvitationClock(getExpiries: () => readonly number[]) {
	let now = $state(Date.now());
	const nextAt = $derived(
		getExpiries().reduce((next, expiry) => (expiry > now ? Math.min(next, expiry) : next), Infinity)
	);
	const sync = () => {
		now = Date.now();
	};
	$effect(() => {
		if (!Number.isFinite(nextAt)) return;
		// Track clock resyncs even when the next expiry remains the same.
		const currentTime = Math.max(now, Date.now());
		const timer = setTimeout(sync, Math.min(MAX_TIMEOUT_MS, Math.max(1, nextAt - currentTime)));
		return () => clearTimeout(timer);
	});
	onMount(() => {
		sync();
		window.addEventListener('focus', sync);
		document.addEventListener('visibilitychange', sync);
		return () => {
			window.removeEventListener('focus', sync);
			document.removeEventListener('visibilitychange', sync);
		};
	});
	return {
		get now() {
			return now;
		}
	};
}
