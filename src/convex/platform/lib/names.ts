import { apiError } from './apiErrors';
export function normalizedName(value: string, max = 32) {
	const result = value.trim();
	if (!result || result.length > max)
		throw apiError('PRECONDITION', `Name must be between 1 and ${max} characters.`);
	return result;
}
