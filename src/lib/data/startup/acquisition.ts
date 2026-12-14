import type { FunctionArgs, FunctionReference, FunctionReturnType } from 'convex/server';
import type { SnapshotClient } from '../query-once';
import { waitForRead } from '../attempt';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import {
	sameFrozenContentIdentity,
	type FrozenContentIdentity
} from '../../document/source/content-wire';
import type { SavedStartup } from './saved';
import type { TemplateStartup, TemplateStartupRead } from './template';
import {
	contentManifestKey,
	readContentManifest,
	contentRequestHints
} from '../content-hint-codec';
import {
	savedContentDatabase,
	workspaceContentDatabase,
	SAVED_CONTENT_SCHEMA,
	WORKSPACE_CONTENT_SCHEMA,
	sourceContentKey
} from '../content-addresses';

type Delivery<T> =
	{ kind: 'value'; value: T } | { kind: 'error'; error: unknown; delivered: boolean };

/** One route producer retains its latest raw body and live witness; each waiter owns a lease. */
class StartupSubscription<Q extends FunctionReference<'query'>> {
	private outcome?: Delivery<FunctionReturnType<Q>>;
	private listeners = new Set<(outcome: Delivery<FunctionReturnType<Q>>) => void>();
	private unsubscribe?: () => void;
	private consumers = 0;
	private producer = true;
	private closed = false;
	private rejected = false;
	constructor(
		client: SnapshotClient,
		query: Q,
		readonly args: FunctionArgs<Q>,
		private publish: (outcome: Delivery<FunctionReturnType<Q>>) => void
	) {
		const deliver = (outcome: Delivery<FunctionReturnType<Q>>) => {
			if (this.closed) return;
			this.outcome = outcome;
			if (outcome.kind === 'error') this.rejected = true;
			this.publish(outcome);
			for (const listener of [...this.listeners]) listener(outcome);
			if (outcome.kind === 'error') this.releaseProducer();
		};
		try {
			const unsubscribe = client.onUpdate(
				query,
				args,
				(value) => {
					if (value !== undefined) deliver({ kind: 'value', value });
				},
				(error) => deliver({ kind: 'error', error, delivered: true })
			);
			if (this.closed) unsubscribe();
			else {
				this.unsubscribe = unsubscribe;
				if (!this.outcome) {
					const value = unsubscribe.getCurrentValue?.();
					if (value !== undefined) deliver({ kind: 'value', value });
				}
			}
		} catch (error) {
			deliver({ kind: 'error', error, delivered: false });
		}
	}
	get failed() {
		return this.rejected;
	}
	read(signal: AbortSignal, onDelivery?: (outcome: Delivery<FunctionReturnType<Q>>) => void) {
		signal.throwIfAborted();
		if (this.closed) return Promise.reject(new Error('The startup read was retired.'));
		this.consumers++;
		let listener: ((outcome: Delivery<FunctionReturnType<Q>>) => void) | undefined;
		const work = new Promise<FunctionReturnType<Q>>((resolve, reject) => {
			const finish = (outcome: Delivery<FunctionReturnType<Q>>) => {
				if (listener) this.listeners.delete(listener);
				listener = undefined;
				onDelivery?.(outcome);
				if (outcome.kind === 'value') resolve(outcome.value);
				else reject(outcome.error);
			};
			if (this.outcome) finish(this.outcome);
			else {
				listener = finish;
				this.listeners.add(finish);
			}
		});
		return waitForRead(work, signal).finally(() => {
			if (listener) this.listeners.delete(listener);
			listener = undefined;
			this.consumers--;
			this.closeIfUnused();
		});
	}
	releaseProducer() {
		this.producer = false;
		this.closeIfUnused();
	}
	private closeIfUnused() {
		if (this.producer || this.consumers || this.closed) return;
		this.closed = true;
		this.outcome = undefined;
		const unsubscribe = this.unsubscribe;
		this.unsubscribe = undefined;
		unsubscribe?.();
	}
}

/** Both a stable SDK client and its connection proxy expose the same underlying transport. */
function transport(client: SnapshotClient): object {
	const base = 'client' in client ? client.client : client;
	return base && typeof base === 'object' ? base : client;
}
const savedReads = new WeakMap<object, SavedStartupAcquisition>();
const templateReads = new WeakMap<object, TemplateStartupAcquisition>();

type SavedScope = { namespace: string; userId: string | null; companyId: string };
type TemplateScope = { membershipId: string; sourceId?: string; fingerprint?: string };
const savedOwners = new WeakMap<object, (versionId: string, scope: SavedScope) => boolean>();
const templateOwners = new WeakMap<object, (scope: TemplateScope) => boolean>();
export function registerSavedContentOpportunity(
	client: SnapshotClient,
	read: (versionId: string, scope: SavedScope) => boolean
) {
	const key = transport(client);
	savedOwners.set(key, read);
	return () => {
		if (savedOwners.get(key) === read) savedOwners.delete(key);
	};
}
export function registerTemplateContentOpportunity(
	client: SnapshotClient,
	read: (scope: TemplateScope) => boolean
) {
	const key = transport(client);
	templateOwners.set(key, read);
	return () => {
		if (templateOwners.get(key) === read) templateOwners.delete(key);
	};
}

/** Capture one scoped manifest; unreadable/unknown scope preserves immediate full acquisition. */
function manifest(database: string, schema: number) {
	try {
		return readContentManifest(localStorage.getItem(contentManifestKey(database)), schema);
	} catch {
		return undefined;
	}
}
export function savedStartupOpportunity(
	client: SnapshotClient,
	deployment: string,
	bootstrap?: SavedStartup | null
) {
	if (!bootstrap) return undefined;
	const identity = bootstrap.identity;
	const database = savedContentDatabase(deployment, identity.profileId, identity.membershipId);
	const scope = {
		namespace: database.slice(0, -':snapshots'.length),
		userId: bootstrap.userId,
		companyId: identity.companyId
	};
	const row = manifest(database, SAVED_CONTENT_SCHEMA);
	const has = (key: string) =>
		row?.records.some(([store, id]) => store === 'snapshots' && id === key);
	return {
		scope,
		expected: identity,
		accepted: savedOwners.get(transport(client))?.(identity.templateVersionId, scope) ?? false,
		possibleDisk: Boolean(
			has(identity.templateVersionId) && has(sourceContentKey(identity.templateSourceFingerprint))
		),
		hints: contentRequestHints(row ? [row] : [])
	};
}
export function templateStartupOpportunity(
	client: SnapshotClient,
	deployment: string,
	bootstrap?: TemplateStartup | null
) {
	const identity = bootstrap?.identity;
	if (!identity) return undefined;
	const row = manifest(
		workspaceContentDatabase(
			deployment,
			identity.profileId,
			identity.membershipId,
			identity.companyId
		),
		WORKSPACE_CONTENT_SCHEMA
	);
	const scope = {
		membershipId: identity.membershipId,
		sourceId: identity.templateSourceId,
		fingerprint: identity.templateSourceFingerprint
	};
	return {
		scope,
		accepted: templateOwners.get(transport(client))?.(scope) ?? false,
		possibleDisk: Boolean(
			row?.records.some(
				([store, key]) => store === 'templateSources' && key === identity.templateSourceFingerprint
			)
		)
	};
}

export class SavedStartupAcquisition {
	private compact?: StartupSubscription<typeof api.templates.templates.frozenObservation>;
	private full?: StartupSubscription<typeof api.templates.templates.frozenContent>;
	private released = false;
	private liveCompanyId?: string;
	readonly possibleDisk: boolean;
	constructor(
		private client: SnapshotClient,
		readonly versionId: Id<'templateVersions'>,
		readonly userId: string | undefined,
		private opportunity: ReturnType<typeof savedStartupOpportunity>,
		private current: () => boolean,
		private reject: () => void
	) {
		this.possibleDisk = opportunity?.possibleDisk ?? false;
		if (opportunity?.possibleDisk || opportunity?.accepted)
			this.compact = new StartupSubscription(
				client,
				api.templates.templates.frozenObservation,
				{ templateVersionId: versionId },
				(outcome) => {
					if (this.released || !this.current()) return;
					if (outcome.kind === 'error') {
						if (outcome.delivered) this.reject();
					} else if (!sameFrozenContentIdentity(opportunity.expected, outcome.value)) this.reject();
				}
			);
		else this.startFull();
	}
	observeCompany(companyId: string) {
		this.liveCompanyId = companyId;
	}
	matches(versionId: string, scope: SavedScope) {
		return (
			!this.released &&
			this.current() &&
			this.versionId === versionId &&
			this.userId === scope.userId &&
			(!this.opportunity
				? this.liveCompanyId === scope.companyId
				: this.opportunity.scope.namespace === scope.namespace &&
					this.opportunity.scope.companyId === scope.companyId) &&
			!(this.full?.failed || this.compact?.failed)
		);
	}
	get hasBody() {
		return Boolean(this.full);
	}
	private startFull() {
		return (this.full ??= new StartupSubscription(
			this.client,
			api.templates.templates.frozenContent,
			{
				templateVersionId: this.versionId,
				...(this.opportunity && !this.possibleDisk ? { hints: this.opportunity.hints } : {})
			},
			(outcome) => {
				if (this.released || !this.current()) return;
				if (outcome.kind === 'error') {
					if (outcome.delivered) {
						this.reject();
						this.compact?.releaseProducer();
						this.compact = undefined;
					}
				} else {
					if (
						this.opportunity &&
						!sameFrozenContentIdentity(this.opportunity.expected, outcome.value.identity)
					)
						this.reject();
					this.compact?.releaseProducer();
					this.compact = undefined;
				}
			}
		));
	}
	body(signal: AbortSignal) {
		signal.throwIfAborted();
		if (this.released || !this.current()) throw new Error('The startup read was retired.');
		return this.startFull().read(signal);
	}
	async observe(identity: FrozenContentIdentity, signal: AbortSignal) {
		signal.throwIfAborted();
		if (this.released || !this.current()) throw new Error('The startup read was retired.');
		const read = this.compact;
		const actual = read ? await read.read(signal) : (await this.startFull().read(signal)).identity;
		signal.throwIfAborted();
		if (!sameFrozenContentIdentity(identity, actual))
			throw new Error('The startup template version changed.');
	}
	release() {
		this.released = true;
		this.compact?.releaseProducer();
		this.compact = undefined;
		this.full?.releaseProducer();
		this.full = undefined;
	}
}

export class TemplateStartupAcquisition {
	private observedSource?: TemplateStartupRead['source'];
	private compact?: StartupSubscription<typeof api.templates.sources.authoringObservation>;
	private full?: StartupSubscription<typeof api.templates.sources.authoringSource>;
	private released = false;
	readonly possibleDisk: boolean;
	constructor(
		private client: SnapshotClient,
		private opportunity: ReturnType<typeof templateStartupOpportunity>,
		private current: () => boolean,
		private publish: (source: TemplateStartupRead['source']) => void
	) {
		this.possibleDisk = opportunity?.possibleDisk ?? false;
		if (opportunity?.possibleDisk || opportunity?.accepted)
			this.compact = new StartupSubscription(
				client,
				api.templates.sources.authoringObservation,
				{},
				(outcome) => {
					if (this.released || !this.current()) return;
					if (outcome.kind === 'value') {
						this.observedSource = outcome.value;
						this.publish(outcome.value);
					} else if (outcome.delivered) this.publish(null);
				}
			);
		else this.startFull();
	}
	matches(scope: TemplateScope) {
		return (
			!this.released &&
			this.current() &&
			(!this.observedSource ||
				scope.sourceId === undefined ||
				(this.observedSource.templateSourceId === scope.sourceId &&
					this.observedSource.templateSourceFingerprint === scope.fingerprint)) &&
			(!this.opportunity ||
				(this.opportunity.scope.membershipId === scope.membershipId &&
					this.opportunity.scope.sourceId === scope.sourceId &&
					this.opportunity.scope.fingerprint === scope.fingerprint)) &&
			!(this.full?.failed || this.compact?.failed)
		);
	}
	get hasBody() {
		return Boolean(this.full);
	}
	private startFull() {
		return (this.full ??= new StartupSubscription(
			this.client,
			api.templates.sources.authoringSource,
			{},
			(outcome) => {
				if (this.released || !this.current()) return;
				if (outcome.kind === 'value') {
					this.observedSource = outcome.value;
					this.publish(outcome.value);
				} else if (outcome.delivered) this.publish(null);
				if (outcome.kind === 'value' || outcome.delivered) {
					this.compact?.releaseProducer();
					this.compact = undefined;
				}
			}
		));
	}
	body(
		signal: AbortSignal,
		onDelivery?: (
			outcome: Delivery<FunctionReturnType<typeof api.templates.sources.authoringSource>>
		) => void
	) {
		signal.throwIfAborted();
		if (this.released || !this.current()) throw new Error('The startup read was retired.');
		return this.startFull().read(signal, onDelivery);
	}
	async observe(sourceId: string, fingerprint: string, signal: AbortSignal) {
		signal.throwIfAborted();
		if (this.released || !this.current()) throw new Error('The startup read was retired.');
		const actual = this.compact
			? await this.compact.read(signal)
			: await this.startFull().read(signal);
		signal.throwIfAborted();
		if (actual.templateSourceId !== sourceId || actual.templateSourceFingerprint !== fingerprint)
			throw new Error('The startup template source changed.');
	}
	release() {
		this.released = true;
		this.compact?.releaseProducer();
		this.compact = undefined;
		this.full?.releaseProducer();
		this.full = undefined;
	}
}
export function setSavedStartupAcquisition(client: SnapshotClient, read: SavedStartupAcquisition) {
	const key = transport(client);
	savedReads.get(key)?.release();
	savedReads.set(key, read);
	return () => {
		if (savedReads.get(key) === read) savedReads.delete(key);
		read.release();
	};
}
export function setTemplateStartupAcquisition(
	client: SnapshotClient,
	read: TemplateStartupAcquisition
) {
	const key = transport(client);
	templateReads.get(key)?.release();
	templateReads.set(key, read);
	return () => {
		if (templateReads.get(key) === read) templateReads.delete(key);
		read.release();
	};
}
export function savedStartupAcquisition(
	client: SnapshotClient,
	versionId: string,
	scope: SavedScope
) {
	const read = savedReads.get(transport(client));
	return read?.matches(versionId, scope) ? read : undefined;
}
export function templateStartupAcquisition(client: SnapshotClient, scope: TemplateScope) {
	const read = templateReads.get(transport(client));
	return read?.matches(scope) ? read : undefined;
}
