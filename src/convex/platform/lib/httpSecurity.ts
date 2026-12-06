import { sha256 } from '@noble/hashes/sha2.js';

const encoder = new TextEncoder();

/** Constant-time string comparison via equal-length SHA-256 digests. */
export function timingSafeEqualString(a: string, b: string): boolean {
	const left = sha256(encoder.encode(a));
	const right = sha256(encoder.encode(b));
	let diff = 0;
	for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
	return diff === 0;
}

export function matchesIngestSecret(
	provided: string | null,
	expected: string | undefined
): boolean {
	return Boolean(provided && expected && timingSafeEqualString(provided, expected));
}
