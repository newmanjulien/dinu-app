import { ReadAttempt, waitForRead } from '$lib/data/attempt';
import { lookupStorage } from '$lib/data/storage-lookup';
import {
	templateStartupAcquisition,
	registerTemplateContentOpportunity
} from '$lib/data/startup/acquisition';
import type { FunctionReturnType } from 'convex/server';
import { queryOnce } from '$lib/data/query-once';
import type { SnapshotClient } from '$lib/data/query-once';
import type { Id } from '../../../convex/_generated/dataModel';
import { api } from '../../../convex/_generated/api';
import { getContext, setContext, untrack } from 'svelte';
import type { StructureSnapshot } from '../structure';
import type { TemplateProse, TemplateStorage } from '$lib/data/template-storage';
import { afterStartupPaint } from '$lib/data/startup/perf';
import { ImmutableContentStore } from '$lib/document/source/immutable-content';
import type { TemplateContent } from '$lib/templates/model';
import { MAX_DOCUMENT_BLOCKS } from '$lib/playbook/limits';
import { validSourceBlock } from '$lib/document/source/content-validation';
import { validTemplate } from '$lib/templates/content-validation';
import {
	sameTemplateReadIdentity,
	templateStructureMatches,
	type TemplateStartupAssist,
	type TemplateStartupRead
} from '$lib/data/startup/template';

type SourceProvenance = 'live' | 'storage' | 'startup' | 'empty';
type SourceResult = {
	value: TemplateProse;
	provenance: Exclude<SourceProvenance, 'empty'>;
	startup?: TemplateStartupAssist;
};

/** Semantic read settlement, independent of retained display and signal cleanup. */
export type TemplateSourceReadStatus = Readonly<{
	token: object;
	request?: object;
	generation: number;
	source: Readonly<{ id: Id<'templateSources'>; fingerprint: string }> | null | undefined;
	outcome: 'pending' | 'accepted' | 'empty' | 'failed' | 'retired';
	provenance?: SourceProvenance;
	acceptedFingerprint?: string;
	failure?: 'transport' | 'rejected';
}>;

/** A fingerprint selects immutable prose; subscriptions own mutable source identity. */
export class TemplateSource {
	private readers = 0;
	private readonly contentOwner: ImmutableContentStore<TemplateContent>;
	private readonly ownsContent: boolean;
	private releaseContent?: () => void;
	private releaseStartupOpportunity?: () => void;
	private available = $state(true);
	private generation = $state(0);
	private startupUsed = false;
	private startupPending?: TemplateStartupAssist;
	private cancelStartup?: () => void;
	private startupAccepted = $state.raw<TemplateStartupAssist>();
	private accepted = $state.raw<TemplateProse>();
	private acceptedProvenance?: SourceProvenance;
	private publicationEpoch = 0;
	private envelope =
		$state.raw<
			Pick<
				StructureSnapshot,
				'templateSourceId' | 'templateSourceFingerprint' | 'authoringGeneration'
			>
		>();
	private identity = $state.raw<{ id: Id<'templateSources'>; fingerprint: string } | null>();
	private error = $state.raw<Error>();
	private rejected = $state(false);
	private terminal = false;
	private attempt?: ReadAttempt;
	private recovery?: ReadAttempt;
	private recoveryStatus?: TemplateSourceReadStatus;
	private readStatus = $state.raw<TemplateSourceReadStatus>();
	private disposed = $state(false);
	private presented = false;
	private cooldownUntil = 0;
	private work = new Map<string, () => void>();
	private cancelSourceWrite?: () => void;
	private cancelPaint?: () => void;
	private workTimer?: ReturnType<typeof setTimeout>;
	private releaseInput?: () => void;
	readonly read: {
		readonly available: boolean;
		readonly data: TemplateProse | undefined;
		readonly error: Error | undefined;
		readonly rejected: boolean;
		readonly status: TemplateSourceReadStatus | undefined;
		retry: (request?: object) => void;
	};
	constructor(
		private client: SnapshotClient,
		private membershipId: Id<'memberships'>,
		readonly storage?: TemplateStorage,
		private startupOptions?: {
			read: () => TemplateStartupAssist | null;
			onLiveRead: (source: TemplateStartupRead['source']) => void;
			retire: (startup: TemplateStartupAssist) => void;
			generation: () => number;
		},
		contentOwner?: ImmutableContentStore<TemplateContent>
	) {
		this.contentOwner = contentOwner ?? new ImmutableContentStore<TemplateContent>();
		this.ownsContent = !contentOwner;
		this.generation = startupOptions?.generation() ?? 0;
		this.releaseStartupOpportunity = registerTemplateContentOpportunity(
			client,
			(scope) =>
				!this.disposed &&
				this.available &&
				!this.rejected &&
				(this.startupOptions?.generation() ?? this.generation) === this.generation &&
				scope.membershipId === this.membershipId &&
				scope.sourceId === this.identity?.id &&
				scope.fingerprint === this.identity?.fingerprint &&
				Boolean(this.accepted && this.accepted.templateSourceFingerprint === scope.fingerprint)
		);
		const owner = this;
		this.read = {
			get available() {
				return (
					!owner.disposed &&
					owner.available &&
					(owner.startupOptions?.generation() ?? owner.generation) === owner.generation
				);
			},
			get data() {
				const fingerprint =
					owner.identity === null
						? ''
						: (owner.identity?.fingerprint ?? owner.envelope?.templateSourceFingerprint);
				return owner.available &&
					!owner.disposed &&
					(owner.startupOptions?.generation() ?? owner.generation) === owner.generation &&
					!owner.rejected &&
					(!owner.startupAccepted || owner.startupAccepted.current()) &&
					(fingerprint === undefined || owner.accepted?.templateSourceFingerprint === fingerprint)
					? owner.accepted
					: undefined;
			},
			get error() {
				return owner.error;
			},
			get rejected() {
				return owner.rejected;
			},
			get status() {
				return owner.readStatus;
			},
			retry: (request) => {
				// Associate the action before startup/abort cleanup can synchronously reenter.
				const status = owner.beginReadStatus(request);
				if (
					owner.disposed ||
					!owner.available ||
					!owner.readers ||
					(owner.startupOptions?.generation() ?? owner.generation) !== owner.generation
				) {
					owner.updateReadStatus(status, { outcome: 'retired' });
					return;
				}
				owner.retireStartup();
				if (owner.readStatus?.token !== status.token) return;
				owner.cancelRead();
				if (owner.readStatus?.token !== status.token) return;
				owner.fetch(true, status);
				if (!owner.recovery) owner.updateReadStatus(status, { outcome: 'retired' });
			}
		};
		if (typeof window !== 'undefined') {
			const input = () => {
				this.cooldownUntil = Date.now() + 250;
			};
			for (const type of ['keydown', 'pointerdown', 'scroll', 'input'])
				window.addEventListener(type, input, { capture: true, passive: true });
			this.releaseInput = () => {
				for (const type of ['keydown', 'pointerdown', 'scroll', 'input'])
					window.removeEventListener(type, input, true);
			};
		}
	}
	private beginReadStatus(request?: object): TemplateSourceReadStatus {
		return (this.readStatus = Object.freeze({
			token: Object.freeze({}),
			request,
			generation: this.generation,
			source: this.identity ? Object.freeze({ ...this.identity }) : this.identity,
			outcome: 'pending'
		}));
	}
	private updateReadStatus(
		status: TemplateSourceReadStatus | undefined,
		update: Pick<TemplateSourceReadStatus, 'outcome'> &
			Partial<Pick<TemplateSourceReadStatus, 'provenance' | 'acceptedFingerprint' | 'failure'>>
	) {
		if (!status || this.readStatus?.token !== status.token || this.readStatus.outcome !== 'pending')
			return;
		this.readStatus = Object.freeze({ ...this.readStatus, ...update });
	}
	private retireReadStatus() {
		if (!this.readStatus || this.readStatus.outcome === 'retired') return;
		this.readStatus = Object.freeze({ ...this.readStatus, outcome: 'retired' });
	}
	private acceptProse(
		candidate: { value: TemplateProse; provenance: SourceProvenance } | undefined
	) {
		this.cancelSourcePersistence();
		const previous = this.releaseContent;
		if (candidate) {
			const { value, provenance } = candidate;
			const lease = this.contentOwner.retainSource(value.blocks);
			this.accepted = Object.freeze({
				templateSourceFingerprint: value.templateSourceFingerprint,
				blocks: lease.source.blocks
			}) as TemplateProse;
			this.acceptedProvenance = provenance;
			this.releaseContent = lease.release;
		} else {
			this.accepted = undefined;
			this.acceptedProvenance = undefined;
			this.releaseContent = undefined;
		}
		previous?.();
	}
	observeSource(identity: { id: Id<'templateSources'>; fingerprint: string } | null) {
		if (this.disposed) return;
		const previous = this.identity;
		if (
			previous !== undefined &&
			previous?.id === identity?.id &&
			previous?.fingerprint === identity?.fingerprint
		)
			return;
		const status = this.readStatus;
		if (
			previous === undefined &&
			identity !== null &&
			!this.rejected &&
			status &&
			status.source === undefined &&
			(status.outcome === 'pending' ||
				(status.outcome === 'accepted' && status.acceptedFingerprint === identity.fingerprint))
		) {
			// Resolve the initial unknown target without relabeling a known-source acquisition.
			this.readStatus = Object.freeze({ ...status, source: Object.freeze({ ...identity }) });
		} else this.retireReadStatus();
		this.cancelSourcePersistence();
		this.publicationEpoch++;
		this.identity = identity ? { id: identity.id, fingerprint: identity.fingerprint } : null;
		const target = this.identity;
		const attempt = this.recovery ?? this.attempt;
		if (previous !== undefined || identity === null || this.rejected) {
			this.retireStartup();
			if ((this.recovery ?? this.attempt) === attempt) this.cancelRead();
		}
		if (this.disposed || this.identity !== target) return;
		this.terminal = false;
		this.fetch(this.rejected);
	}
	observeEnvelope(value: StructureSnapshot) {
		if (
			value.ready &&
			this.envelope &&
			value.templateSourceId === this.envelope.templateSourceId &&
			value.templateSourceFingerprint === this.envelope.templateSourceFingerprint &&
			value.authoringGeneration < this.envelope.authoringGeneration
		)
			return;
		if (!value.ready) {
			// Not-ready retires the old structure witness, not independent prose.
			this.envelope = undefined;
			this.retireStartup();
			return;
		}
		const startup = this.startupAccepted ?? this.startupOptions?.read();
		if (startup && !templateStructureMatches(startup.bootstrap, value)) this.retireStartup();
		this.envelope = {
			templateSourceId: value.templateSourceId,
			templateSourceFingerprint: value.templateSourceFingerprint,
			authoringGeneration: value.authoringGeneration
		};
		this.observeSource(
			value.templateSourceId
				? { id: value.templateSourceId, fingerprint: value.templateSourceFingerprint }
				: null
		);
		this.fetch();
	}
	/** Late route/read retirement can remove assistance, never an independently accepted source. */
	reconcileStartup() {
		const startup = this.startupAccepted ?? this.startupPending;
		if (startup && !startup.current()) this.retireStartup();
	}
	retireStartup() {
		this.startupUsed = true;
		const attempt = this.recovery ?? this.attempt;
		const startup = this.startupAccepted ?? this.startupPending ?? this.startupOptions?.read();
		const dependent = Boolean(this.startupAccepted || this.startupPending);
		if (dependent) this.terminal = true;
		if (startup) this.expireStartup(startup);
		if (dependent && (this.recovery ?? this.attempt) === attempt) this.cancelRead();
	}
	private expireStartup(startup: TemplateStartupAssist) {
		if (this.startupAccepted === startup || this.startupPending === startup)
			this.updateReadStatus(this.recoveryStatus, { outcome: 'retired' });
		if (this.startupAccepted === startup) {
			this.cancelSourcePersistence();
			this.publicationEpoch++;
			this.startupAccepted = undefined;
			this.acceptProse(undefined);
		}
		this.releaseStartup(startup);
		this.startupOptions?.retire(startup);
	}
	/** Release only this attempt's optional waiter; independent source bytes stay owned. */
	private releaseStartup(startup: TemplateStartupAssist | null | undefined) {
		if (!startup || this.startupPending !== startup) return;
		this.startupPending = undefined;
		const cancel = this.cancelStartup;
		this.cancelStartup = undefined;
		cancel?.();
	}
	private cancelRead() {
		const attempt = this.recovery ?? this.attempt;
		const status = this.recoveryStatus;
		this.recovery = undefined;
		this.attempt = undefined;
		this.recoveryStatus = undefined;
		this.updateReadStatus(status, { outcome: 'retired' });
		attempt?.abort();
	}
	matchesEnvelope(value: StructureSnapshot) {
		return (
			!this.envelope ||
			(this.envelope.templateSourceId === value.templateSourceId &&
				this.envelope.templateSourceFingerprint === value.templateSourceFingerprint)
		);
	}
	private fetch(force = false, requestedStatus?: TemplateSourceReadStatus) {
		if (requestedStatus && this.readStatus?.token !== requestedStatus.token) return;
		if (this.disposed || !this.available || !this.readers || this.attempt) return;
		if ((this.startupOptions?.generation() ?? this.generation) !== this.generation) return;
		if (this.identity === null) {
			const status =
				requestedStatus ??
				(this.readStatus?.outcome === 'empty' ? this.readStatus : this.beginReadStatus());
			this.error = undefined;
			this.rejected = false;
			this.terminal = false;
			this.updateReadStatus(status, {
				outcome: 'empty',
				provenance: 'empty',
				acceptedFingerprint: ''
			});
			this.acceptProse({
				value: { templateSourceFingerprint: '', blocks: [] },
				provenance: 'empty'
			});
			return;
		}
		// Settled failure/expiry restarts for explicit retry or new demand, not synchronization.
		if (!force && (this.rejected || this.terminal)) return;
		this.storage?.demand();
		const fingerprint = this.identity?.fingerprint ?? this.envelope?.templateSourceFingerprint;
		const requireLive = force || this.rejected;
		if (
			!requireLive &&
			this.accepted &&
			(!fingerprint || this.accepted.templateSourceFingerprint === fingerprint)
		)
			return;
		const status = requestedStatus ?? this.beginReadStatus();
		this.recoveryStatus = status;
		const attempt = (this.recovery = this.attempt = new ReadAttempt(15_000));
		const startup = !requireLive && !this.startupUsed ? this.startupOptions?.read() : null;
		const streamController = new AbortController();
		if (startup) {
			this.startupUsed = true;
			this.startupPending = startup;
			this.cancelStartup = () => streamController.abort();
		}
		const generation = this.generation;
		const acquisition = () =>
			!requireLive
				? templateStartupAcquisition(this.client, {
						membershipId: this.membershipId,
						sourceId: this.identity?.id,
						fingerprint: this.identity?.fingerprint ?? this.envelope?.templateSourceFingerprint
					})
				: undefined;
		this.error = undefined;
		this.terminal = false;
		let live: Promise<SourceResult> | undefined;
		let liveResult: SourceResult | undefined;
		let liveFailure: { cause: unknown; delivered: boolean } | undefined;
		let rejectionPublished = false;
		const ownsRecovery = () =>
			!this.disposed &&
			this.available &&
			this.generation === generation &&
			(this.startupOptions?.generation() ?? this.generation) === generation &&
			this.recovery === attempt;
		const owns = () => ownsRecovery() && this.attempt === attempt && !attempt.signal.aborted;
		const ownsLiveReceipt = () => ownsRecovery() && !attempt.signal.aborted;
		const matchesSource = (
			value: Pick<TemplateProse, 'templateSourceFingerprint'> & { templateSourceId?: string | null }
		) => {
			const expected = this.identity?.fingerprint ?? this.envelope?.templateSourceFingerprint;
			return (
				this.identity !== null &&
				(value.templateSourceId === undefined ||
					!this.identity ||
					value.templateSourceId === this.identity.id) &&
				(!fingerprint || value.templateSourceFingerprint === fingerprint) &&
				(!expected || value.templateSourceFingerprint === expected)
			);
		};
		const reportFailure = (cause: unknown, delivered = false) => {
			if (!ownsRecovery()) return;
			this.updateReadStatus(status, {
				outcome: 'failed',
				failure: delivered ? 'rejected' : 'transport'
			});
			this.terminal = true;
			if (delivered && !rejectionPublished) {
				rejectionPublished = true;
				this.cancelSourcePersistence();
				this.publicationEpoch++;
				this.rejected = true;
			}
			this.error =
				cause instanceof Error
					? cause
					: new Error('The template source could not load. Try again.');
		};
		const abort = () => {
			if (attempt.abortOutcome?.kind === 'timeout') reportFailure(attempt.signal.reason);
		};
		attempt.signal.addEventListener('abort', abort, { once: true });
		const publishAccepted = (acceptedStartup?: TemplateStartupAssist) => {
			const accepted = this.accepted!;
			const epoch = this.publicationEpoch;
			const sourceId = this.identity?.id;
			const sourceFingerprint = this.identity?.fingerprint;
			const valid = () =>
				!this.disposed &&
				this.available &&
				!this.rejected &&
				this.publicationEpoch === epoch &&
				this.generation === generation &&
				(this.startupOptions?.generation() ?? this.generation) === generation &&
				this.accepted === accepted &&
				this.identity?.id === sourceId &&
				this.identity?.fingerprint === sourceFingerprint &&
				matchesSource(accepted) &&
				(!acceptedStartup ||
					this.acceptedProvenance === 'live' ||
					(this.startupAccepted === acceptedStartup && acceptedStartup.current()));
			this.cancelSourcePersistence();
			this.cancelSourceWrite = this.scheduleStorage('source', () => {
				this.cancelSourceWrite = undefined;
				if (valid()) this.storage?.writeTemplateSource(accepted, valid);
			});
		};
		// Both a storage miss and a streamed winner use this same actual SDK read/deadline.
		const readLive = () =>
			(live ??= (async (): Promise<SourceResult> => {
				try {
					attempt.signal.throwIfAborted();
					if (!ownsLiveReceipt()) throw new Error('The source read was replaced.');
					let value: FunctionReturnType<typeof api.templates.sources.authoringSource>;
					let verifiedProse = false;
					try {
						const producer = acquisition();
						const acceptedStartup = this.startupAccepted;
						const accepted = this.accepted;
						if (
							!producer?.hasBody &&
							acceptedStartup &&
							accepted &&
							acceptedStartup.current() &&
							this.identity?.id &&
							matchesSource(accepted)
						) {
							const sourceId = this.identity.id;
							if (producer) {
								await producer.observe(
									sourceId,
									accepted.templateSourceFingerprint,
									attempt.signal
								);
							} else {
								const observed = await queryOnce(
									this.client,
									api.templates.sources.authoringObservation,
									{},
									attempt.signal
								);
								if (
									observed.templateSourceId !== sourceId ||
									observed.templateSourceFingerprint !== accepted.templateSourceFingerprint
								)
									throw new Error('The startup template source changed.');
							}
							value = { ...accepted, templateSourceId: sourceId };
							verifiedProse = true;
						} else {
							const delivery = (
								outcome:
									| {
											kind: 'value';
											value: FunctionReturnType<typeof api.templates.sources.authoringSource>;
									  }
									| { kind: 'error'; error: unknown; delivered: boolean }
							) => {
								if (!ownsLiveReceipt()) return;
								if (outcome.kind === 'error') {
									liveFailure = { cause: outcome.error, delivered: outcome.delivered };
									reportFailure(outcome.error, outcome.delivered);
									attempt.complete();
								}
							};
							value = await (producer
								? producer.body(attempt.signal, delivery)
								: queryOnce(
										this.client,
										api.templates.sources.authoringSource,
										{},
										attempt.signal,
										delivery
									));
						}
					} catch (cause) {
						if (ownsLiveReceipt()) {
							// Registration/eviction failures have no delivered SDK rejection receipt.
							liveFailure ??= { cause, delivered: false };
							reportFailure(cause, liveFailure.delivered);
							attempt.abort(cause, 'retired');
							if (startup) this.expireStartup(startup);
							if (liveFailure.delivered) this.startupOptions?.onLiveRead(null);
						}
						throw cause;
					}
					if (!ownsLiveReceipt()) throw new Error('The source read was replaced.');
					if (!matchesSource(value)) throw new Error('The template source changed. Try again.');
					if (
						!verifiedProse &&
						(!Array.isArray(value.blocks) ||
							value.blocks.length > MAX_DOCUMENT_BLOCKS ||
							!value.blocks.every(validSourceBlock))
					)
						throw new Error('Invalid template source content.');
					this.updateReadStatus(status, {
						outcome: 'accepted',
						provenance: 'live',
						acceptedFingerprint: value.templateSourceFingerprint
					});
					attempt.complete();
					// Record first: receipt publication can invalidate an already-selected stream.
					liveResult = { value, provenance: 'live' };
					if (startup && this.startupAccepted === startup) {
						const promotesStartup =
							startup.current() &&
							this.startupOptions?.read()?.bootstrap === startup.bootstrap &&
							value.templateSourceFingerprint ===
								startup.bootstrap.identity?.templateSourceFingerprint;
						if (promotesStartup) this.acceptedProvenance = 'live';
						else this.acceptProse({ value, provenance: 'live' });
						this.startupAccepted = undefined;
						this.error = undefined;
						this.rejected = false;
						if (!promotesStartup) publishAccepted();
					}
					this.releaseStartup(startup);
					this.startupOptions?.onLiveRead(value);
					return liveResult;
				} catch (cause) {
					liveFailure ??= { cause, delivered: false };
					throw cause;
				}
			})());
		void (async () => {
			try {
				const earlyBody = acquisition()?.hasBody ? readLive() : undefined;
				const primary = (async (): Promise<SourceResult> => {
					if (earlyBody) return earlyBody;
					const storage = this.storage;
					const producer = acquisition();
					const cached = await lookupStorage(
						!requireLive &&
							fingerprint &&
							(producer ? producer.possibleDisk : storage?.hasTemplateSource(fingerprint)) &&
							storage
							? (signal) => storage.readTemplateSource(fingerprint, signal)
							: undefined,
						attempt.signal
					);
					attempt.signal.throwIfAborted();
					if (!ownsLiveReceipt()) throw new Error('The source read was replaced.');
					return cached && matchesSource(cached)
						? { value: cached, provenance: 'storage' }
						: readLive();
				})();
				const streamed = startup
					? waitForRead(startup.content, attempt.signal, streamController.signal).then(
							async (result) => {
								const expected = startup.bootstrap.identity;
								if (
									!result ||
									!expected ||
									!owns() ||
									!startup.current() ||
									this.startupOptions?.read()?.bootstrap !== startup.bootstrap ||
									result.identity.userId !== startup.bootstrap.userId ||
									result.identity.sessionId !== startup.bootstrap.sessionId ||
									!sameTemplateReadIdentity(expected, result.identity) ||
									result.content.templateSourceFingerprint !== expected.templateSourceFingerprint ||
									!matchesSource(result.content)
								)
									throw new Error('The template startup source is no longer current.');
								let blocks = result.content.blocks;
								if (
									blocks === null &&
									this.storage?.hasTemplateSource(expected.templateSourceFingerprint)
								) {
									const cachedSource = await lookupStorage(
										(lookupSignal) =>
											this.storage!.readTemplateSource(
												expected.templateSourceFingerprint,
												lookupSignal
											),
										attempt.signal
									);
									blocks = cachedSource?.blocks ?? null;
								}
								if (
									blocks === null ||
									blocks.length !== expected.blockCount ||
									!validTemplate(
										{
											blocks,
											blockCount: expected.blockCount,
											items: [],
											itemCount: 0
										},
										expected.companyId
									)
								)
									throw new Error('The template startup source is no longer current.');
								return {
									value: { ...result.content, blocks },
									provenance: 'startup' as const,
									startup
								};
							}
						)
					: null;
				let result = await waitForRead(
					streamed ? Promise.any([primary, streamed]) : primary,
					attempt.signal
				);
				if (liveResult) result = liveResult;
				else if (
					result.startup &&
					(!result.startup.current() ||
						this.startupOptions?.read()?.bootstrap !== result.startup.bootstrap ||
						!matchesSource(result.value))
				)
					result = await waitForRead(primary, attempt.signal);
				if (liveResult) result = liveResult;
				if (!owns()) return;
				if (!matchesSource(result.value))
					throw new Error('The template source changed. Try again.');
				if (this.rejected && result.provenance !== 'live')
					throw new Error('The template source needs a current live read. Try again.');
				this.updateReadStatus(status, {
					outcome: result.startup ? 'pending' : 'accepted',
					provenance: result.provenance,
					acceptedFingerprint: result.startup ? undefined : result.value.templateSourceFingerprint
				});
				if (!result.startup) attempt.complete();
				this.acceptProse({ value: result.value, provenance: result.provenance });
				if (!owns()) return;
				this.startupAccepted = result.startup;
				if (result.provenance === 'live') {
					this.error = undefined;
					this.rejected = false;
				}
				if (!result.startup) this.releaseStartup(startup);
				publishAccepted(result.startup);
				// Opening is settled, but only an actual SDK outcome can promote streamed prose.
				if (this.attempt === attempt) this.attempt = undefined;
				if (result.startup) {
					const recovered = await waitForRead(readLive(), attempt.signal);
					if (!ownsLiveReceipt()) return;
					if (this.acceptedProvenance !== 'live') {
						this.acceptProse({ value: recovered.value, provenance: 'live' });
						this.startupAccepted = undefined;
						publishAccepted();
					}
					this.error = undefined;
					this.rejected = false;
				}
			} catch (cause) {
				const local = attempt.abortOutcome;
				if (liveFailure?.delivered) reportFailure(liveFailure.cause, true);
				else if (local?.kind === 'timeout') reportFailure(local.reason);
				else if (!local) reportFailure(liveFailure ? liveFailure.cause : cause);
				if (
					ownsRecovery() &&
					startup &&
					(this.startupAccepted === startup || this.startupPending === startup)
				) {
					this.terminal = true;
					this.expireStartup(startup);
				}
			} finally {
				if (!ownsRecovery()) this.updateReadStatus(status, { outcome: 'retired' });
				attempt.signal.removeEventListener('abort', abort);
				if (this.attempt === attempt) this.attempt = undefined;
				if (this.recovery === attempt) this.recovery = undefined;
				if (this.recoveryStatus?.token === status.token) this.recoveryStatus = undefined;
				this.releaseStartup(startup);
				// Retire this one-shot owner before abort notification; no useful subscription remains.
				attempt.abort(new Error('The source read has settled.'), 'retired');
			}
		})();
	}
	configure(available: boolean, generation: number) {
		untrack(() => {
			if (this.disposed) return;
			const changed = generation !== this.generation;
			const resumed = available && !this.available;
			const attempt = this.recovery ?? this.attempt;
			this.available = available;
			this.generation = generation;
			if (!available || changed) {
				this.retireReadStatus();
				this.cancelSourcePersistence();
				this.publicationEpoch++;
				this.retireStartup();
				if ((this.recovery ?? this.attempt) === attempt) this.cancelRead();
			}
			if (this.disposed || this.available !== available || this.generation !== generation) return;
			if (!available) this.acceptProse(undefined);
			if (available) {
				if (changed || resumed) this.terminal = false;
				this.fetch(changed || (resumed && this.rejected));
				this.scheduleWork();
			}
		});
	}
	retain(_hydrate = true) {
		this.readers++;
		const restart = (this.rejected || this.terminal) && this.readers === 1;
		if (restart) this.cancelRead();
		this.fetch(restart);
		let released = false;
		return () => {
			if (!released) {
				released = true;
				this.readers--;
			}
		};
	}
	markPresented() {
		this.presented = true;
		this.scheduleWork();
	}
	private cancelSourcePersistence() {
		const cancel = this.cancelSourceWrite;
		this.cancelSourceWrite = undefined;
		cancel?.();
	}
	/** One changed record per task, after paint and outside the existing input cooldown. */
	scheduleStorage(key: string, work: () => void) {
		this.work.set(key, work);
		this.scheduleWork();
		return () => {
			if (this.work.get(key) === work) this.work.delete(key);
		};
	}
	private scheduleWork() {
		if (this.disposed || !this.presented || !this.work.size || this.cancelPaint || this.workTimer)
			return;
		this.cancelPaint = afterStartupPaint(() => {
			this.cancelPaint = undefined;
			const next = () => {
				this.workTimer = undefined;
				if (this.disposed || !this.available) return;
				const wait = this.cooldownUntil - Date.now();
				if (wait > 0) {
					this.workTimer = setTimeout(next, wait);
					return;
				}
				const entry = this.work.entries().next().value;
				if (entry) {
					this.work.delete(entry[0]);
					entry[1]();
				}
				if (this.work.size) this.workTimer = setTimeout(next, 0);
			};
			this.workTimer = setTimeout(next, 0);
		});
	}

	destroy() {
		this.releaseStartupOpportunity?.();
		this.releaseStartupOpportunity = undefined;
		this.disposed = true;
		this.retireReadStatus();
		this.retireStartup();
		this.acceptProse(undefined);
		this.cancelPaint?.();
		clearTimeout(this.workTimer);
		this.work.clear();
		this.releaseInput?.();
		this.cancelRead();
		if (this.ownsContent) this.contentOwner.close();
	}
}
const key = Symbol('template-source');
export const setTemplateSource = (source: TemplateSource) => setContext(key, source);
export const getTemplateSource = () => getContext<TemplateSource>(key);
