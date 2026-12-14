import { ConvexError } from 'convex/values';

export type ApiErrorCode =
	| 'UNAUTHENTICATED'
	| 'FORBIDDEN'
	| 'NOT_FOUND'
	| 'CONFLICT'
	| 'VALIDATION'
	| 'RATE_LIMITED'
	| 'PRECONDITION'
	| 'PAYLOAD_TOO_LARGE'
	| 'OPERATION_INVALID'
	| 'UNAVAILABLE';

export type ApiErrorData = { code: ApiErrorCode; message: string };

export function apiError(code: ApiErrorCode, message: string) {
	return new ConvexError<ApiErrorData>({ code, message });
}

export function apiErrorMessage(error: unknown, fallback: string) {
	if (!(error instanceof ConvexError)) return fallback;
	if (
		error.data &&
		typeof error.data === 'object' &&
		'message' in error.data &&
		typeof error.data.message === 'string'
	)
		return error.data.message;
	return fallback;
}
