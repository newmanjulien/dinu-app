import { getContext, setContext, untrack } from 'svelte';
import type { Id } from '../../../convex/_generated/dataModel';
import type { TemplateAudience } from '$lib/playbook/model';
import type { SavedContractCard } from '$lib/contracts/card';
import type { getContractSnapshotCache } from '$lib/contracts/state/contract-store.svelte';
import type { DocumentResources } from '$lib/document/runtime/resources.svelte';
import type { DocumentSourceInput } from '$lib/document/runtime/source.svelte';
import type { RenderPriority } from '$lib/document/runtime/scheduler';

const key = Symbol('workspace-runtime');
export interface WorkspaceRuntime {
	readonly hostReady: boolean;
	readonly paused: boolean;
	readonly error: string;
	readonly retrying: boolean;
	readonly reloadRecommended: boolean;
	readonly navigationIntent: number;
	retry: () => void;
}
export function setWorkspaceRuntime(runtime: WorkspaceRuntime) {
	return setContext(key, runtime);
}
export function getWorkspaceRuntime(): WorkspaceRuntime {
	return getContext(key);
}

const destinationsKey = Symbol('workspace-destinations');
const ownershipTimeout = 5_000;
type DestinationLease = {
	path: string;
	audience: TemplateAudience;
	release: () => void;
	refresh: () => void;
	acquire: () => void;
	suspend: () => void;
};
type HomeDemand = {
	owner: symbol;
	current: () => boolean;
	canStart: () => boolean;
	pending: boolean;
	searching: boolean;
	cards: readonly SavedContractCard[];
	urgent: readonly string[];
};

/** One scoped admission/priority owner; caches and resources certify actual content identity. */
export class WorkspaceDestinations {
	private intent = $state.raw<DestinationLease>();
	private navigation = $state.raw<DestinationLease>();
	private homeDemand = $state.raw<HomeDemand>();
	private resources = $state.raw<DocumentResources>();
	private ready = $state(false);
	private enabled = $state(false);
	private busy = $state(false);
	private composing = $state(false);
	private hidden = $state(false);
	private conservative = $state(false);
	private readonly foregroundHolds = new Set<symbol>();
	private foregroundHoldCount = $state(0);
	private disposed = false;
	private homeAllowed = $derived(this.homeReady());
	private idle?: { path: string; release?: () => void };
	private readonly reads = new Map<string, { count: number; release: () => void }>();
	constructor(
		private readonly options: {
			companyId: Id<'companies'>;
			available: () => boolean;
			foregroundBusy: () => boolean;
			acquire: (path: string, audience: TemplateAudience) => (() => void) | undefined;
			warm: (path: string) => void;
			cache: ReturnType<typeof getContractSnapshotCache>;
			canPrepareTemplate: () => boolean;
			template: (audience: TemplateAudience) => DocumentSourceInput | undefined;
		}
	) {}
	configure(ready: boolean) {
		untrack(() => {
			this.ready = ready;
			if (!this.options.available()) this.clear();
		});
	}
	/** The workspace owns the canonical cache/resource connection, independently of Home. */
	connect(resources: DocumentResources | undefined) {
		return untrack(() => {
			this.resources = resources;
			const stop = resources
				? this.options.cache.subscribe(
						(data) => {
							if (
								this.resources === resources &&
								this.options.available() &&
								!this.disposed &&
								(resources.hasOpening(data.id) ||
									resources.active?.id === data.id ||
									(this.canRunBackground() && resources.preparationCandidates.includes(data.id)))
							)
								resources.prepare(data);
						},
						(id) => resources.remove(id),
						(id) => resources.failedPreparation(id)
					)
				: undefined;
			return () => {
				untrack(() => {
					stop?.();
					if (this.resources === resources) this.resources = undefined;
				});
			};
		});
	}
	/** Home contributes viewport facts only; it cannot create another preparation policy owner. */
	home(options: Pick<HomeDemand, 'current' | 'canStart'>) {
		const owner = Symbol('home-preparation');
		untrack(() => {
			this.homeDemand = {
				owner,
				...options,
				pending: true,
				searching: false,
				cards: [],
				urgent: []
			};
		});
		return {
			publish: (
				cards: readonly SavedContractCard[],
				urgent: readonly string[],
				searching: boolean,
				pending: boolean
			) => {
				untrack(() => {
					if (
						this.disposed ||
						this.homeDemand?.owner !== owner ||
						!options.current() ||
						!this.options.available()
					)
						return;
					for (const card of cards)
						this.options.cache.hint(card.id, card.templateVersionId, this.options.companyId);
					this.homeDemand = { owner, ...options, cards, urgent, searching, pending };
				});
			},
			destroy: () => {
				untrack(() => {
					if (this.homeDemand?.owner === owner) this.homeDemand = undefined;
				});
			}
		};
	}
	private device() {
		return navigator as Navigator & {
			deviceMemory?: number;
			connection?: EventTarget & { saveData?: boolean };
		};
	}
	private constrained() {
		const device = this.device();
		return Boolean(
			device.connection?.saveData ||
			(device.deviceMemory && device.deviceMemory <= 4) ||
			(device.hardwareConcurrency && device.hardwareConcurrency <= 4)
		);
	}
	private available() {
		return !this.disposed && this.options.available() && !this.hidden && !document.hidden;
	}
	private foregroundBusy() {
		return Boolean(
			this.foregroundHoldCount || this.options.foregroundBusy() || this.resources?.foregroundBusy
		);
	}
	private canRunOptional() {
		return Boolean(this.available() && !this.busy && !this.composing && !this.foregroundBusy());
	}
	/** Dispatch rechecks live admission; a queued slice cannot outrun a later edit or save. */
	canRunBackground() {
		return Boolean(
			this.canRunOptional() &&
			(this.navigation ||
				(this.ready && this.intent) ||
				(this.homeReady() && this.enabled && !this.conservative))
		);
	}
	admitPreparation(priority: RenderPriority) {
		return priority === 'foreground'
			? !this.disposed && this.options.available()
			: priority === 'alternative'
				? this.canRunOptional() && !this.conservative
				: this.canRunBackground();
	}
	/** Actual creation/submission work is independent of temporary destination intent. */
	holdForeground() {
		return untrack(() => {
			if (this.disposed) return () => {};
			const token = Symbol('foreground-work');
			this.foregroundHolds.add(token);
			this.foregroundHoldCount = this.foregroundHolds.size;
			return () => {
				untrack(() => {
					if (!this.foregroundHolds.delete(token)) return;
					this.foregroundHoldCount = this.foregroundHolds.size;
				});
			};
		});
	}
	private homeReady() {
		const home = this.homeDemand;
		return Boolean(
			this.ready && this.available() && home?.current() && home.canStart() && !home.pending
		);
	}
	private selected() {
		if (!this.available()) return;
		if (this.navigation) return this.navigation.path;
		if (!this.ready) return;
		if (this.intent) return this.intent.path;
		if (!this.homeReady() || !this.enabled || this.conservative) return;
		if (this.busy || this.composing || this.foregroundBusy()) {
			const path = this.idle?.path;
			return path === '/template'
				? !this.homeDemand?.cards.length && this.options.canPrepareTemplate()
					? path
					: undefined
				: this.homeDemand?.cards.some((card) => '/contracts/' + card.id === path)
					? path
					: undefined;
		}
		const home = this.homeDemand!;
		return home.cards[0]
			? '/contracts/' + home.cards[0].id
			: this.options.canPrepareTemplate()
				? '/template'
				: undefined;
	}
	mount() {
		return untrack(() => {
			this.hidden = document.hidden;
			this.conservative = this.constrained();
			const stopCacheAdmission = this.options.cache.admitBackground(() => this.canRunBackground());
			let cooldown: ReturnType<typeof setTimeout> | undefined;
			const input = () => {
				this.busy = true;
				clearTimeout(cooldown);
				cooldown = setTimeout(() => {
					this.busy = false;
				}, 250);
			};
			const compositionStart = () => {
				this.composing = true;
				input();
			};
			const compositionEnd = () => {
				this.composing = false;
				input();
			};
			const connection = this.device().connection;
			const deviceChange = () => {
				this.conservative = this.constrained();
			};
			const visibility = () => {
				this.hidden = document.hidden;
				if (this.hidden) this.clear();
			};
			const events = ['scroll', 'keydown', 'pointerdown', 'click', 'input', 'beforeinput'];
			for (const type of events)
				window.addEventListener(type, input, { passive: true, capture: true });
			window.addEventListener('compositionstart', compositionStart, true);
			window.addEventListener('compositionend', compositionEnd, true);
			connection?.addEventListener?.('change', deviceChange);
			document.addEventListener('visibilitychange', visibility);
			const stop = $effect.root(() => {
				$effect(() => {
					const allowed = this.homeAllowed;
					untrack(() => {
						this.enabled = false;
					});
					if (!allowed) return;
					const start = () => {
						if (this.homeReady()) this.enabled = true;
					};
					if ('requestIdleCallback' in window) {
						const idle = window.requestIdleCallback(start, { timeout: 2000 });
						return () => window.cancelIdleCallback(idle);
					}
					const timer = setTimeout(start, 100);
					return () => clearTimeout(timer);
				});
				$effect(() => {
					const path = this.selected();
					const homeReady = this.homeReady();
					const home = this.homeDemand;
					const enabled = this.enabled;
					const busy = this.busy || this.composing || this.foregroundBusy();
					const allowed = this.canRunBackground();
					const available = this.available();
					const conservative = this.conservative;
					const resources = this.resources;
					const audience = this.navigation?.audience ?? this.intent?.audience ?? 'rep';
					const input = path === '/template' ? this.options.template(audience) : undefined;
					untrack(() =>
						this.reconcile(
							path,
							homeReady,
							home,
							enabled,
							busy,
							allowed,
							available,
							conservative,
							resources,
							input
						)
					);
				});
			});
			return () => {
				untrack(() => {
					this.disposed = true;
					this.foregroundHolds.clear();
					this.foregroundHoldCount = 0;
					stop();
					stopCacheAdmission();
					clearTimeout(cooldown);
					for (const type of events) window.removeEventListener(type, input, true);
					window.removeEventListener('compositionstart', compositionStart, true);
					window.removeEventListener('compositionend', compositionEnd, true);
					connection?.removeEventListener?.('change', deviceChange);
					document.removeEventListener('visibilitychange', visibility);
					this.clear();
				});
			};
		});
	}
	private reconcile(
		path: string | undefined,
		homeReady: boolean,
		home: HomeDemand | undefined,
		enabled: boolean,
		busy: boolean,
		allowed: boolean,
		available: boolean,
		conservative: boolean,
		resources: DocumentResources | undefined,
		input: DocumentSourceInput | undefined
	) {
		if (!available) this.clear();
		resources?.profiles.scheduler.wake();
		const explicit = path && (this.navigation?.path === path || this.intent?.path === path);
		const idlePath = explicit ? undefined : path;
		if (this.idle?.path !== idlePath) {
			const previous = this.idle;
			this.idle = idlePath ? { path: idlePath } : undefined;
			previous?.release?.();
		}
		if (allowed && this.idle && !this.idle.release) {
			this.options.warm(this.idle.path);
			this.idle.release =
				this.idle.path === '/template' ? this.acquireRead(this.idle.path, 'rep') : () => {};
		}
		if (allowed && this.intent && !this.navigation) this.intent.acquire();
		else this.intent?.suspend();
		const saved = path && /^\/contracts\/([^/]+)$/.exec(path)?.[1];
		const id = saved && saved !== 'new' ? saved : undefined;
		const preparation = id ? [id] : path === '/template' ? ['template'] : [];
		const urgent = homeReady && !explicit ? (home?.urgent ?? []) : [];
		const downloads =
			homeReady && enabled && !busy && !conservative && !explicit
				? (home?.cards
						.filter((card) => home.searching || card.hasUnreadComment)
						.map((card) => card.id) ?? [])
				: [];
		const limit = conservative || explicit ? 1 : 4;
		const fetchIds = [
			...new Set([
				...(explicit && id ? [id] : []),
				...urgent,
				...preparation.filter((id) => id !== 'template'),
				...downloads
			])
		].slice(0, limit);
		resources?.candidates(preparation, 1, !explicit);
		if (resources) resources.backgroundEnabled = allowed;
		if (!allowed) {
			if (available && busy && path && (explicit || (homeReady && enabled && !conservative))) {
				// Keep the previous download set while paused, avoiding displacement-grace cancellation.
				this.options.cache.suspendBackground();
				return;
			}
			this.options.cache.pauseBackground();
			this.options.cache.backgroundCandidates([]);
			return;
		}
		// Reprioritize before resuming so an old idle queue cannot start ahead of new intent.
		this.options.cache.suspendBackground();
		this.options.cache.backgroundCandidates(fetchIds, [
			...new Set([...(explicit && id ? [id] : []), ...urgent])
		]);
		this.options.cache.allowBackground();
		if (id) {
			const data = this.options.cache.peek(id);
			if (data) resources?.prepare(data);
		} else if (path === '/template') resources?.prepareTemplate(input);
	}
	prepare(path: string, audience: TemplateAudience = 'rep') {
		return untrack(() => {
			if (!this.ready || !this.available() || document.hidden) return;
			path = this.normalize(path);
			const saved = /^\/contracts\/([^/]+)$/.exec(path)?.[1];
			if (saved && saved !== 'new') this.resources?.promote(saved);
			return this.reserve('intent', path, audience);
		});
	}
	navigate(path: string) {
		return untrack(() => {
			if (this.disposed || !this.options.available()) return;
			return this.reserve('navigation', this.normalize(path));
		});
	}
	/** Matching intent, navigation and foreground demand share the destination's actual read owner. */
	retain(path: string, audience: TemplateAudience = 'rep') {
		return untrack(() => {
			path = this.normalize(path);
			if (this.disposed || !this.options.available()) return;
			this.options.warm(path);
			const release = this.acquireRead(path, audience);
			if (!release) return;
			// Acquire before dropping temporary demand, preserving in-flight canonical reads and drafts.
			this.intent?.path === path && this.intent.audience === audience && this.intent.release();
			this.navigation?.path === path &&
				this.navigation.audience === audience &&
				this.navigation.release();
			return release;
		});
	}
	private acquireRead(path: string, audience: TemplateAudience) {
		const key = JSON.stringify([path, audience]);
		let read = this.reads.get(key);
		if (!read) {
			const release = this.options.acquire(path, audience);
			if (!release) return;
			read = { count: 0, release };
			this.reads.set(key, read);
		}
		read.count++;
		const acquired = read;
		let released = false;
		const release = () => {
			untrack(() => {
				if (released) return;
				released = true;
				if (--acquired.count === 0) {
					if (this.reads.get(key) === acquired) this.reads.delete(key);
					acquired.release();
				}
			});
		};
		return release;
	}
	private normalize(path: string) {
		return path.replace(/\/$/, '') || '/contracts';
	}
	private reserve(kind: 'intent' | 'navigation', path: string, audience: TemplateAudience = 'rep') {
		const previous = this[kind];
		if (kind === 'intent' && previous?.path === path && previous.audience === audience) {
			previous.refresh();
			return previous.release;
		}
		let releaseRead: (() => void) | undefined;
		let warmed = false;
		let released = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const acquire = () => {
			if (released || releaseRead || this.disposed || !this.options.available()) return;
			if (!warmed) {
				this.options.warm(path);
				warmed = true;
			}
			releaseRead = this.acquireRead(path, audience);
		};
		const suspend = () => {
			releaseRead?.();
			releaseRead = undefined;
		};
		const release = () => {
			untrack(() => {
				if (released) return;
				released = true;
				clearTimeout(timer);
				suspend();
				if (this[kind]?.release === release) this[kind] = undefined;
			});
		};
		const refresh = () => {
			clearTimeout(timer);
			if (kind === 'intent') timer = setTimeout(release, ownershipTimeout);
		};
		// Actual navigation adopts matching reads before prior intent/navigation ownership releases.
		if (kind === 'navigation') acquire();
		refresh();
		this[kind] = { path, audience, release, refresh, acquire, suspend };
		previous?.release();
		if (kind === 'navigation') this.intent?.release();
		return release;
	}
	reserveCardIntent(id: string) {
		untrack(() => {
			if (this.available()) this.options.cache.reserveIntent(id);
		});
	}
	isDeleted(id: string) {
		return this.options.cache.isDeleted(id);
	}
	clear() {
		untrack(() => {
			this.intent?.release();
			this.navigation?.release();
			this.idle?.release?.();
			this.idle = undefined;
			this.options.cache.pauseBackground();
			this.options.cache.backgroundCandidates([]);
			if (this.resources) {
				this.resources.backgroundEnabled = false;
				this.resources.candidates([]);
			}
		});
	}
}
export const setWorkspaceDestinations = (destinations: WorkspaceDestinations) =>
	setContext(destinationsKey, destinations);
export const getWorkspaceDestinations = () =>
	getContext<WorkspaceDestinations | undefined>(destinationsKey);
