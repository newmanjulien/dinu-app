import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalJson } from '../../utils/canonical-json';
import type { SourceBlock } from './source-model';
import { validateStorageArrays } from './storage-limits';
import { PlaybookValidationError } from '../../playbook/validation-error';

export type CertifiedSource = Readonly<{
	fingerprint: string;
	jsonBytes: number;
}>;

/** Complete 64-hex source identity and UTF-8 JSON size, independent of storage wrappers. */
export interface ImmutableDocumentSource {
	readonly blocks: readonly SourceBlock[];
	/** 64-hex SHA-256 digest of the canonical source JSON array. */
	readonly identity: string;
	readonly blockBytes?: readonly number[];
	readonly jsonBytes: number;
}

const encoder = new TextEncoder();
const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/;
const sources = new WeakMap<readonly SourceBlock[], ImmutableDocumentSource>();

/** Native WebCrypto SHA-256 off the JS main thread, with @noble/hashes fallback for non-secure contexts. */
export async function sha256Hex(text: string): Promise<string> {
	const bytes = encoder.encode(text);
	const subtle = globalThis.crypto?.subtle;
	if (subtle) {
		const digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
		let hex = '';
		for (let i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, '0');
		return hex;
	}
	return bytesToHex(sha256(bytes));
}

function validCertified(certified?: CertifiedSource): certified is CertifiedSource {
	return Boolean(
		certified &&
		FINGERPRINT_PATTERN.test(certified.fingerprint) &&
		Number.isSafeInteger(certified.jsonBytes) &&
		certified.jsonBytes >= 2
	);
}

/** A frozen root alone is insufficient. Copy mutable trees without freezing callers. */
function snapshot<T>(value: T): T {
	if (typeof value === 'function' || typeof value === 'symbol')
		throw new PlaybookValidationError('Document source must contain plain data.');
	if (!value || typeof value !== 'object') return value;
	if (
		Array.isArray(value)
			? Object.getPrototypeOf(value) !== Array.prototype
			: Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null
	)
		throw new PlaybookValidationError('Document source must contain plain data.');
	const descriptors = Object.getOwnPropertyDescriptors(value);
	if (
		Reflect.ownKeys(value).some(
			(key) =>
				typeof key !== 'string' ||
				!('value' in descriptors[key]) ||
				(!descriptors[key].enumerable && !(Array.isArray(value) && key === 'length'))
		)
	)
		throw new PlaybookValidationError('Document source must contain enumerable plain data.');
	const frozenData = Object.isFrozen(value);
	if (Array.isArray(value)) {
		const keys = Object.keys(value);
		if (keys.length !== value.length || keys.some((key, index) => key !== String(index)))
			throw new PlaybookValidationError('Document source arrays must contain contiguous entries.');
		const copy = value.map((child) => snapshot(child));
		if (frozenData && copy.every((child, index) => child === value[index])) return value;
		return Object.freeze(copy) as T;
	}
	const entries = Object.entries(value).map(([key, child]) => [key, snapshot(child)] as const);
	if (frozenData && entries.every(([key, child]) => child === descriptors[key].value)) return value;
	return Object.freeze(Object.fromEntries(entries)) as T;
}

/** Immutable metadata follows the same plain-data proof, without freezing caller input. */
export function immutablePlainData<T>(value: T): T {
	validateStorageArrays(value);
	return snapshot(value);
}

/**
 * Certified server-snapshot intake skips recursive clone, canonical JSON, and SHA-256 rehashing
 * while registering the exact 64-hex WeakMap receipt so downstream compilation/validation reuses it.
 * Uncertified/disk callers still run full plain-data freezing and SHA-256 hashing onto the same key.
 */
export function immutableDocumentSource(
	blocks: readonly SourceBlock[],
	certified?: CertifiedSource
): ImmutableDocumentSource {
	const known = sources.get(blocks);
	if (known) return known;
	if (validCertified(certified)) {
		const frozen = Object.isFrozen(blocks) ? blocks : Object.freeze(blocks);
		const source: ImmutableDocumentSource = Object.freeze({
			blocks: frozen,
			identity: certified.fingerprint,
			jsonBytes: certified.jsonBytes
		});
		sources.set(frozen, source);
		return source;
	}
	validateStorageArrays(blocks);
	const frozen = snapshot(blocks);
	const serialized = frozen.map((block) => canonicalJson(block));
	const blockBytes = serialized.map((block) => encoder.encode(block).byteLength);
	const fullJson = `[${serialized.join(',')}]`;
	const source: ImmutableDocumentSource = Object.freeze({
		blocks: frozen,
		identity: bytesToHex(sha256(utf8ToBytes(fullJson))),
		blockBytes: Object.freeze(blockBytes),
		jsonBytes:
			2 + Math.max(0, frozen.length - 1) + blockBytes.reduce((sum, bytes) => sum + bytes, 0)
	});
	sources.set(frozen, source);
	return source;
}

/** Async variant for IndexedDB/disk verification using native WebCrypto SHA-256 when available. */
export async function immutableDocumentSourceAsync(
	blocks: readonly SourceBlock[],
	certified?: CertifiedSource
): Promise<ImmutableDocumentSource> {
	const known = sources.get(blocks);
	if (known) return known;
	if (validCertified(certified)) return immutableDocumentSource(blocks, certified);
	validateStorageArrays(blocks);
	const frozen = snapshot(blocks);
	const knownFrozen = sources.get(frozen);
	if (knownFrozen) return knownFrozen;
	const serialized = frozen.map((block) => canonicalJson(block));
	const blockBytes = serialized.map((block) => encoder.encode(block).byteLength);
	const fullJson = `[${serialized.join(',')}]`;
	const identity = await sha256Hex(fullJson);
	const source: ImmutableDocumentSource = Object.freeze({
		blocks: frozen,
		identity,
		blockBytes: Object.freeze(blockBytes),
		jsonBytes:
			2 + Math.max(0, frozen.length - 1) + blockBytes.reduce((sum, bytes) => sum + bytes, 0)
	});
	sources.set(frozen, source);
	return source;
}
