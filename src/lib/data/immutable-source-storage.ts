import { ImmutableStorage, type StorageOptions } from './immutable-storage';
import { sourceContentKey } from './content-addresses';
import { jsonUtf8Bytes, storageRecordBytes, STORAGE_BYTE_FORMAT } from '$lib/utils/json-bytes';
import {
	materializeContent,
	type FrozenContentIdentity,
	type ImmutableContentWire
} from '$lib/document/source/content-wire';
import type { SourceBlock } from '$lib/document/source/source-model';
import { validTemplate } from '$lib/templates/content-validation';
import {
	immutableDocumentSource,
	immutableDocumentSourceAsync,
	immutablePlainData
} from '$lib/document/source/immutable-source';

type Source = { kind: 'source'; fingerprint: string; blocks: SourceBlock[] };
type Definition<T extends { blocks: SourceBlock[] }> = {
	kind: 'version';
	wire: Omit<ImmutableContentWire<T>, 'blocks'>;
};
const object = (value: unknown): value is Record<string, unknown> =>
	Boolean(value && typeof value === 'object' && !Array.isArray(value));
const exact = (value: Record<string, unknown>, keys: readonly string[]) =>
	Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const fingerprint = (value: unknown): value is string =>
	typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

const verifiedContent = Symbol('verified disk content');
/** Opaque receipt: only the issuing adapter's private map can admit it. */
export type VerifiedContentReceipt<T extends { blocks: SourceBlock[] }> = Readonly<{
	[verifiedContent]: T;
}>;

function validDefinition<T extends { blocks: SourceBlock[] }>(
	value: unknown,
	id: string
): value is Definition<T> {
	if (
		!object(value) ||
		!exact(value, ['kind', 'wire']) ||
		value.kind !== 'version' ||
		!object(value.wire) ||
		!exact(value.wire, ['identity', 'definitionFingerprint', 'metadata']) ||
		!object(value.wire.identity) ||
		!object(value.wire.metadata)
	)
		return false;
	const identity = value.wire.identity;
	return (
		exact(identity, [
			'templateVersionId',
			'templateSourceId',
			'templateSourceFingerprint',
			'versionAuthoringGeneration',
			'versionStructuralGeneration',
			'blockCount',
			'itemCount',
			'blocksJsonBytes'
		]) &&
		identity.templateVersionId === id &&
		typeof identity.templateSourceId === 'string' &&
		identity.templateSourceId.length > 0 &&
		fingerprint(identity.templateSourceFingerprint) &&
		fingerprint(value.wire.definitionFingerprint) &&
		[
			'versionAuthoringGeneration',
			'versionStructuralGeneration',
			'blockCount',
			'itemCount',
			'blocksJsonBytes'
		].every((key) => Number.isSafeInteger(identity[key]) && (identity[key] as number) >= 0)
	);
}

/** Two immutable kinds share one bounded native store and its retirement/lookup lifecycle. */
export class ImmutableSourceStorage<T extends { blocks: SourceBlock[] }> {
	private engine: ImmutableStorage<Source | Definition<T>>;
	private readonly metadataSizes = new WeakMap<object, number>();
	private readonly receipts = new WeakMap<
		VerifiedContentReceipt<T>,
		Readonly<{ id: string; scope: string; content: T; wire: ImmutableContentWire<T> }>
	>();
	constructor(private readonly options: StorageOptions) {
		this.engine = new ImmutableStorage({
			...options,
			countLimit: options.countLimit * 2,
			sourceKey: (value) =>
				object(value) &&
				value.kind === 'version' &&
				object(value.wire) &&
				object(value.wire.identity)
					? sourceContentKey(String(value.wire.identity.templateSourceFingerprint))
					: undefined,
			validate: (value, key) =>
				String(key).startsWith('source:')
					? object(value) &&
						exact(value, ['kind', 'fingerprint', 'blocks']) &&
						value.kind === 'source' &&
						fingerprint(value.fingerprint) &&
						sourceContentKey(value.fingerprint) === key &&
						Array.isArray(value.blocks)
					: validDefinition<T>(value, String(key)),
			group: {
				limit: options.countLimit,
				key: (key) => (String(key).startsWith('source:') ? 'source' : 'version')
			}
		});
	}
	demand() {
		this.engine.demand();
	}
	hasVersion(id: string) {
		return this.engine.hasVersion(id);
	}
	hasSource(id: string) {
		return this.engine.hasVersion(sourceContentKey(id));
	}
	requestHints() {
		return this.engine.requestHints();
	}
	close() {
		this.engine.close();
	}
	retire() {
		this.engine.retire();
	}
	remove(id: string, current: () => boolean) {
		this.engine.remove(id, current);
	}

	async readSource(
		id: string,
		signal?: AbortSignal,
		options?: { skipTemplateValidation?: boolean }
	): Promise<SourceBlock[] | undefined> {
		if (!fingerprint(id)) return;
		const key = sourceContentKey(id);
		const value = await this.engine.get(
			key,
			(value): value is Source =>
				object(value) &&
				exact(value, ['kind', 'fingerprint', 'blocks']) &&
				value.kind === 'source' &&
				value.fingerprint === id &&
				Array.isArray(value.blocks) &&
				(options?.skipTemplateValidation ||
					validTemplate(
						{ blocks: value.blocks, blockCount: value.blocks.length, items: [], itemCount: 0 },
						''
					)),
			signal
		);
		if (!value || value.kind !== 'source') return;
		const source = await immutableDocumentSourceAsync(value.blocks);
		signal?.throwIfAborted();
		if (source.identity !== id) {
			this.engine.reject(key);
			return;
		}
		return source.blocks as SourceBlock[];
	}

	async readVersion(
		id: string,
		scope: string,
		validate: (value: unknown, identity: FrozenContentIdentity) => value is T,
		signal?: AbortSignal
	) {
		const value = await this.engine.get(
			id,
			(value): value is Definition<T> => validDefinition<T>(value, id),
			signal
		);
		if (!value || value.kind !== 'version') return;
		const blocks = await this.readSource(value.wire.identity.templateSourceFingerprint, signal, {
			skipTemplateValidation: true
		});
		signal?.throwIfAborted();
		if (!blocks) {
			this.engine.reject(id);
			return;
		}
		const wire = { ...value.wire, blocks };
		const content = await materializeContent<T>(wire);
		signal?.throwIfAborted();
		if (!content || !validate(content, wire.identity)) {
			this.engine.reject(id);
			return;
		}
		if (!this.engine.current()) return;
		Object.freeze(content);
		const { blocks: _blocks, ...metadata } = content;
		const receipt = Object.freeze({ [verifiedContent]: content });
		this.receipts.set(
			receipt,
			Object.freeze({
				id,
				scope,
				content,
				wire: Object.freeze({
					identity: immutablePlainData(wire.identity),
					definitionFingerprint: wire.definitionFingerprint,
					metadata: Object.freeze(metadata),
					blocks: null
				})
			})
		);
		return receipt;
	}
	/** Verification belongs to this live adapter and the exact validation scope/version. */
	acceptedVersion(receipt: VerifiedContentReceipt<T>, id: string, scope: string) {
		const accepted = this.receipts.get(receipt);
		return this.engine.current() && accepted?.id === id && accepted.scope === scope
			? accepted
			: undefined;
	}

	put(id: string, content: T, wire: ImmutableContentWire<T>, current: () => boolean) {
		if (
			id !== wire.identity.templateVersionId ||
			!fingerprint(wire.identity.templateSourceFingerprint) ||
			!fingerprint(wire.definitionFingerprint) ||
			!current()
		)
			return;
		const sourceReceipt = immutableDocumentSource(content.blocks);
		const metadata = immutablePlainData(wire.metadata);
		const source: Source = {
			kind: 'source',
			fingerprint: wire.identity.templateSourceFingerprint,
			blocks: sourceReceipt.blocks as SourceBlock[]
		};
		const definition: Definition<T> = {
			kind: 'version',
			wire: {
				identity: immutablePlainData(wire.identity),
				definitionFingerprint: wire.definitionFingerprint,
				metadata
			}
		};
		if (!validDefinition<T>(definition, id)) return;
		let metadataBytes = this.metadataSizes.get(metadata);
		if (metadataBytes === undefined) {
			metadataBytes = jsonUtf8Bytes(metadata);
			this.metadataSizes.set(metadata, metadataBytes);
		}
		const sourceBytes = jsonUtf8Bytes(source, new Map([[source.blocks, sourceReceipt.jsonBytes]])),
			definitionBytes = jsonUtf8Bytes(definition, new Map([[metadata, metadataBytes]]));
		// Reject an oversized pair before either candidate can evict useful content. Maximum
		// timestamp widths conservatively account for both complete persisted envelopes.
		const recordBytes = (id: string, snapshot: object, bytes: number) =>
			storageRecordBytes(
				{
					id,
					snapshot,
					byteFormat: STORAGE_BYTE_FORMAT,
					bytes: 0,
					usedAt: Number.MAX_SAFE_INTEGER,
					...(this.options.maxAge === undefined ? {} : { savedAt: Number.MAX_SAFE_INTEGER })
				},
				new Map([[snapshot, bytes]])
			);
		if (
			recordBytes(sourceContentKey(source.fingerprint), source, sourceBytes) +
				recordBytes(id, definition, definitionBytes) >
			this.options.byteLimit
		)
			return;
		this.engine.put(
			[
				{ id: sourceContentKey(source.fingerprint), snapshot: source, payloadBytes: sourceBytes },
				{ id, snapshot: definition, payloadBytes: definitionBytes }
			],
			current
		);
	}
}
