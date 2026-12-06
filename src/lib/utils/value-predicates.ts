/** Pure predicates; domain validators supply their own collection limits. */
export function hasEnumKey<K extends string>(table: Record<K, true>, value: unknown): value is K {
	return typeof value === 'string' && Object.hasOwn(table, value);
}

export function object(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}
export const text = (value: unknown): value is string => typeof value === 'string';
export const finite = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value);
export const natural = (value: unknown): value is number =>
	finite(value) && Number.isSafeInteger(value) && value >= 0;
export function array(value: unknown, check: (entry: unknown) => boolean, max: number) {
	if (!Array.isArray(value) || value.length > max) return false;
	for (const entry of value) if (!check(entry)) return false;
	return true;
}
