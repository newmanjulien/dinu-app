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
