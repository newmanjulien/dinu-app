import type { ConvexClient } from 'convex/browser';
import { api } from '../../../convex/_generated/api';
import {
	hasCachedQueryError,
	holdRetryFeedback,
	logReadError,
	waitForQueryEviction
} from '$lib/data/convex-read-retry';
import { releaseStartupRouteReads } from '$lib/data/startup/route-reads';
import { convexErrorMessage } from '$lib/data/convex-error';
import type { DiscussionAccess, DiscussionList } from '../validators';

/** One live contract snapshot; author identity and replies share its access fence. */
export class DiscussionReadState {
	private snapshot = $state.raw<DiscussionList>();
	authorized = $state(false);
	loading = $state(false);
	retrying = $state(false);
	error = $state<string | null>(null);
	private active = false;
	private generation = 0;
	private release?: () => void;
	private timer?: ReturnType<typeof setTimeout>;
	private cancelHold?: () => void;
	private evictionAbort?: AbortController;
	private authorizedListeners = new Set<() => void>();
	private deauthorizedListeners = new Set<() => void>();

	constructor(
		readonly client: ConvexClient,
		readonly access: DiscussionAccess
	) {}

	get threads() {
		return this.authorized ? (this.snapshot?.threads ?? []) : [];
	}
	get viewer() {
		return this.authorized ? (this.snapshot?.viewer ?? null) : null;
	}
	get pendingFirstPage() {
		return this.loading && !this.authorized;
	}

	onAccess(authorized: () => void, deauthorized: () => void) {
		this.authorizedListeners.add(authorized);
		this.deauthorizedListeners.add(deauthorized);
		return () => {
			this.authorizedListeners.delete(authorized);
			this.deauthorizedListeners.delete(deauthorized);
		};
	}

	private stop() {
		this.generation++;
		clearTimeout(this.timer);
		this.timer = undefined;
		this.cancelHold?.();
		this.cancelHold = undefined;
		this.evictionAbort?.abort();
		this.evictionAbort = undefined;
		this.release?.();
		this.release = undefined;
		this.snapshot = undefined;
		this.authorized = false;
		this.loading = false;
		this.retrying = false;
	}

	private start(isRetry = false) {
		this.stop();
		const generation = this.generation;
		const startedAt = isRetry ? Date.now() : undefined;
		this.loading = true;
		this.retrying = isRetry;
		this.error = null;
		let settledFailure = false;
		let resultRevision = 0;
		const ownsResult = (revision: number) =>
			this.active && generation === this.generation && revision === resultRevision;
		const accept = (snapshot: DiscussionList) => {
			if (!this.active || generation !== this.generation) return;
			const revision = ++resultRevision;
			settledFailure = false;
			clearTimeout(this.timer);
			this.timer = undefined;
			this.cancelHold?.();
			this.cancelHold = undefined;
			this.snapshot = snapshot;
			this.loading = false;
			this.retrying = false;
			this.error = null;
			this.authorized = true;
			for (const listener of this.authorizedListeners) {
				if (!ownsResult(revision)) return;
				listener();
			}
		};
		const fail = (cause: unknown) => {
			if (!this.active || generation !== this.generation) return;
			const revision = ++resultRevision;
			settledFailure = true;
			clearTimeout(this.timer);
			this.timer = undefined;
			this.cancelHold?.();
			this.cancelHold = undefined;
			// Access and dependent work are withdrawn before any presentation hold.
			this.snapshot = undefined;
			this.authorized = false;
			for (const listener of this.deauthorizedListeners) {
				if (!ownsResult(revision)) return;
				listener();
			}
			if (!ownsResult(revision)) return;
			logReadError('Discussion list query failed.', cause);
			const cancel = holdRetryFeedback(startedAt, () => {
				if (!ownsResult(revision)) return;
				this.cancelHold = undefined;
				clearTimeout(this.timer);
				this.timer = undefined;
				this.loading = false;
				this.retrying = false;
				this.error = convexErrorMessage(cause, 'Comments are unavailable.');
			});
			if (ownsResult(revision)) this.cancelHold = cancel;
			else cancel();
		};
		const beginTimeout = () => {
			if (!this.active || generation !== this.generation) return;
			if (this.loading && !settledFailure && this.timer === undefined)
				this.timer = setTimeout(
					() => fail(new Error('Comments are unavailable. Please try again.')),
					15_000
				);
		};
		const subscribe = () => {
			if (!this.active || generation !== this.generation) return;
			try {
				const subscription = this.client.onUpdate(
					api.discussions.discussions.list,
					{ access: this.access },
					accept,
					fail
				);
				if (!this.active || generation !== this.generation) {
					subscription();
					return;
				}
				this.release = subscription;
				const cached = subscription.getCurrentValue?.();
				if (cached !== undefined) accept(cached);
				beginTimeout();
			} catch (cause) {
				fail(cause);
			}
		};
		if (isRetry) releaseStartupRouteReads();
		if (
			isRetry &&
			hasCachedQueryError(this.client, api.discussions.discussions.list, { access: this.access })
		) {
			beginTimeout();
			const abort = (this.evictionAbort = new AbortController());
			void waitForQueryEviction(
				this.client,
				api.discussions.discussions.list,
				{ access: this.access },
				abort.signal
			).then(subscribe);
		} else {
			subscribe();
		}
	}

	setActive(active: boolean) {
		if (this.active === active) return;
		this.active = active;
		if (active) this.start();
		else this.stop();
	}

	retry() {
		if (this.retrying) return;
		if (this.active && (this.error || !this.authorized)) this.start(true);
	}

	destroy() {
		this.active = false;
		this.stop();
		this.error = null;
		this.authorizedListeners.clear();
		this.deauthorizedListeners.clear();
	}
}
