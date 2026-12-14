import { ConvexError } from 'convex/values';

export type AuthErrorCode =
	| 'unauthenticated'
	| 'account-deleted'
	| 'account-initializing'
	| 'membership-revoked'
	| 'company-unavailable'
	| 'company-deleting';

const workspaceScopeErrorCodes = new Set<string>([
	'account-deleted',
	'account-initializing',
	'membership-revoked',
	'company-unavailable',
	'company-deleting'
]);

export function getAuthErrorCode(error: unknown): AuthErrorCode | undefined {
	if (!error || typeof error !== 'object' || !('data' in error)) return undefined;
	const data = (error as { data?: unknown }).data;
	if (!data || typeof data !== 'object' || !('code' in data)) return undefined;
	const code = (data as { code?: unknown }).code;
	return typeof code === 'string' &&
		(code === 'unauthenticated' || workspaceScopeErrorCodes.has(code))
		? (code as AuthErrorCode)
		: undefined;
}

export function isWorkspaceScopeError(error: unknown): boolean {
	const code = getAuthErrorCode(error);
	return code !== undefined && code !== 'unauthenticated';
}

export function apiErrorCode(error: unknown): string | undefined {
	if (!(error instanceof ConvexError)) return undefined;
	if (
		error.data &&
		typeof error.data === 'object' &&
		'code' in error.data &&
		typeof error.data.code === 'string'
	)
		return error.data.code;
	return undefined;
}

export function apiErrorMessage(error: unknown, fallback: string) {
	if (!(error instanceof ConvexError)) return fallback;
	if (typeof error.data === 'string') return error.data;
	if (
		error.data &&
		typeof error.data === 'object' &&
		'message' in error.data &&
		typeof error.data.message === 'string'
	)
		return error.data.message;
	return fallback;
}
