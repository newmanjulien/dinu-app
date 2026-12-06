import { canonicalJson } from '../../utils/canonical-json';
import {
	immutableDocumentSource,
	immutablePlainData,
	type CertifiedSource,
	type ImmutableDocumentSource
} from './immutable-source';
import type { SourceBlock } from './source-model';

type Content = { blocks: readonly SourceBlock[] };
export interface ImmutableSourceOwner {
	retainSource(
		blocks: readonly SourceBlock[],
		certified?: CertifiedSource
	): {
		source: ImmutableDocumentSource;
		release: () => void;
	};
}
type SourceEntry = {
	source: ImmutableDocumentSource;
	pins: number;
	versions: Set<{ pins: number }>;
};
export type FrozenDefinition<T extends Content> = Readonly<{
	source: ImmutableDocumentSource;
	content: T;
	/** Complete canonical JSON payload, including immutable metadata; excludes disk wrappers. */
	payloadBytes: number;
}>;
type VersionEntry<T extends Content> = {
	definition: FrozenDefinition<T>;
	source: SourceEntry;
	metadataIdentity: string;
	metadataBytes: number;
	pins: number;
};

const encoder = new TextEncoder();

/**
 * INVARIANT: `sources` is keyed strictly by 64-hex SHA-256 `templateSourceFingerprint` (never by
 * multi-MB canonical JSON strings). Canonical `blocks` array identity is shared across versions
 * and `/template` so `DocumentCompiler` and `validatedSources` WeakMaps compile each source once,
 * active `retainSource`/`retainVersion` pins are immune to eviction, and uncertified/disk callers
 * still hash raw blocks onto the exact same 64-hex key.
 */
export class ImmutableContentStore<T extends Content> {
	private sources = new Map<string, SourceEntry>();
	private versions = new Map<string, VersionEntry<T>>();
	private closed = false;
	constructor(
		private readonly recordLimit = 24,
		private readonly byteLimit = 32 * 1024 * 1024
	) {}
	private sourceEntry(blocks: readonly SourceBlock[], certified?: CertifiedSource) {
		if (this.closed) throw new Error('The immutable content owner was retired.');
		const receipt = immutableDocumentSource(blocks, certified);
		let entry = this.sources.get(receipt.identity);
		if (!entry) {
			entry = { source: receipt, pins: 0, versions: new Set() };
			this.sources.set(receipt.identity, entry);
		} else {
			this.sources.delete(receipt.identity);
			this.sources.set(receipt.identity, entry);
		}
		return entry;
	}
	retainSource(blocks: readonly SourceBlock[], certified?: CertifiedSource) {
		const entry = this.sourceEntry(blocks, certified);
		entry.pins++;
		this.trim();
		let released = false;
		return {
			source: entry.source,
			release: () => {
				if (released) return;
				released = true;
				entry.pins--;
				this.trim();
			}
		};
	}
	version(id: string): FrozenDefinition<T> | undefined {
		const entry = this.versions.get(id);
		if (!entry || this.closed) return;
		this.versions.delete(id);
		this.versions.set(id, entry);
		return entry.definition;
	}
	private versionEntry(id: string, content: T, certified?: CertifiedSource) {
		if (this.closed) throw new Error('The immutable content owner was retired.');
		const known = this.versions.get(id);
		if (known?.definition.content === content) return known;
		const prototype = Object.getPrototypeOf(content);
		const descriptors = Object.getOwnPropertyDescriptors(content);
		if (
			(prototype !== Object.prototype && prototype !== null) ||
			Reflect.ownKeys(content).some(
				(key) =>
					typeof key !== 'string' || !('value' in descriptors[key]) || !descriptors[key].enumerable
			)
		)
			throw new Error('Frozen content must contain enumerable plain data.');
		const { blocks, ...inputMetadata } = Object.fromEntries(
			Object.entries(descriptors).map(([key, descriptor]) => [key, descriptor.value])
		) as T;
		const receipt = immutableDocumentSource(blocks, certified);
		const metadata = certified
			? Object.freeze({ ...inputMetadata })
			: immutablePlainData(inputMetadata);
		const metadataIdentity = canonicalJson(metadata);
		if (known) {
			if (
				known.definition.source.identity !== receipt.identity ||
				known.metadataIdentity !== metadataIdentity
			)
				throw new Error('The frozen version content changed.');
			this.versions.delete(id);
			this.versions.set(id, known);
			return known;
		}
		// Install only after all metadata proof and immutable-version checks succeed.
		const source = this.sourceEntry(receipt.blocks, certified);
		const metadataBytes = encoder.encode(metadataIdentity).byteLength;
		// Wire types use mutable arrays; the published plain data is deeply frozen.
		const canonical = Object.freeze({ ...metadata, blocks: source.source.blocks }) as T;
		const entry: VersionEntry<T> = {
			source,
			metadataIdentity,
			metadataBytes,
			pins: 0,
			definition: Object.freeze({
				source: source.source,
				content: canonical,
				payloadBytes:
					source.source.jsonBytes + metadataBytes + (Object.keys(metadata).length ? 10 : 9)
			})
		};
		this.versions.set(id, entry);
		source.versions.add(entry);
		return entry;
	}
	rememberVersion(id: string, content: T, certified?: CertifiedSource) {
		const entry = this.versionEntry(id, content, certified);
		this.trim();
		return entry.definition;
	}
	/** Withdrawal removes reuse immediately; retained consumers own their own release. */
	forgetVersion(id: string) {
		const entry = this.versions.get(id);
		if (!entry) return;
		this.versions.delete(id);
		entry.source.versions.delete(entry);
		this.trim();
	}
	/** Active content is protected independently of the disposable reuse budget. */
	retainVersion(id: string, content: T, certified?: CertifiedSource) {
		const entry = this.versionEntry(id, content, certified);
		entry.pins++;
		this.trim();
		let released = false;
		return {
			definition: entry.definition,
			release: () => {
				if (released) return;
				released = true;
				entry.pins--;
				this.trim();
			}
		};
	}
	private activeSource(entry: SourceEntry) {
		return entry.pins > 0 || [...entry.versions].some((version) => version.pins > 0);
	}
	private trim() {
		for (;;) {
			const sources = [...this.sources.values()].filter((entry) => !this.activeSource(entry));
			const versions = [...this.versions.values()].filter((entry) => !entry.pins);
			const bytes =
				sources.reduce((sum, entry) => sum + entry.source.jsonBytes, 0) +
				versions.reduce((sum, entry) => sum + entry.metadataBytes + 10, 0);
			if (
				sources.length <= this.recordLimit &&
				versions.length <= this.recordLimit &&
				bytes <= this.byteLimit
			)
				return;
			const unused = sources.find((entry) => !entry.versions.size);
			if (unused) {
				this.sources.delete(unused.source.identity);
				continue;
			}
			const oldest = [...this.versions].find(([, entry]) => !entry.pins);
			if (!oldest) return;
			this.versions.delete(oldest[0]);
			oldest[1].source.versions.delete(oldest[1]);
		}
	}
	clear() {
		this.versions.clear();
		this.sources.clear();
	}
	close() {
		this.closed = true;
		this.clear();
	}
}
