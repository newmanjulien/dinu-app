/** Cal's organizer credential and responses stay entirely on the backend. */
import { RateLimiter } from '@convex-dev/rate-limiter';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import type { Infer } from 'convex/values';
import { readTextBody } from '../../../lib/utils/http-body';
import { components } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import { env, type ActionCtx } from '../../_generated/server';
import { MAX_CACHED_SLOTS } from './availability';
import type { providerBooking, providerScope } from './bookingValidators';

type CalOperation = 'configuration' | 'slots' | 'bookingRead' | 'bookingList' | 'create';
type CalFailureCategory =
	'configuration' | 'quota' | 'transport' | 'timeout' | 'body' | 'http' | 'response';
type CalFailureDetails = {
	operation: CalOperation;
	category: CalFailureCategory;
	status?: number;
	requestId?: string;
	retryAfter?: number;
};
/** Safe bounded diagnostics only: no response body, URL, credentials or personal evidence. */
class CalReadError extends Error {
	readonly details: CalFailureDetails;
	constructor(
		message: string,
		details: CalFailureDetails = { operation: 'bookingRead', category: 'response' }
	) {
		super(message);
		this.name = 'CalReadError';
		this.details = details;
	}
}
class CalRateLimitError extends CalReadError {
	constructor(
		readonly retryAfter: number,
		details: Omit<CalFailureDetails, 'retryAfter'> = { operation: 'bookingRead', category: 'quota' }
	) {
		super('The calendar is busy. Try again shortly.', { ...details, retryAfter });
		this.name = 'CalRateLimitError';
	}
}
export function calFailureDetails(error: unknown): CalFailureDetails | undefined {
	return error instanceof CalReadError ? error.details : undefined;
}
function retryDelay(value: string | null, now = Date.now()) {
	const delay =
		value && /^\d+(?:\.\d+)?$/.test(value.trim())
			? Number(value) * 1000
			: value
				? Date.parse(value) - now
				: NaN;
	return Number.isFinite(delay) && delay >= 0
		? Math.max(1000, Math.min(Math.ceil(delay), 24 * 60 * 60_000))
		: 60_000;
}
function providerRequestId(headers: Headers) {
	const value = headers.get('x-cal-request-id') ?? headers.get('x-request-id');
	return value && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value) ? value : undefined;
}

export type ProviderBooking = Infer<typeof providerBooking>;
export type ProviderScope = Infer<typeof providerScope>;
const encoder = new TextEncoder();
function positiveId(value: string | undefined) {
	if (!value || !/^[1-9]\d*$/.test(value)) return null;
	const id = Number(value);
	return Number.isSafeInteger(id) ? id : null;
}
/** Setup and support intentionally share this one explicitly configured event. */
function configuredScope(): ProviderScope | null {
	const eventTypeId = positiveId(env.CAL_EVENT_TYPE_ID);
	const organizerId = positiveId(env.CAL_ORGANIZER_ID);
	return eventTypeId && organizerId ? { eventTypeId, organizerId } : null;
}
export function creationScope(): ProviderScope | null {
	return env.CAL_API_KEY?.trim() &&
		env.CAL_WEBHOOK_SECRET?.trim() &&
		env.CAL_METADATA_SIGNING_SECRET?.trim()
		? configuredScope()
		: null;
}
export function sameProviderScope(a: ProviderScope, b: ProviderScope) {
	return a.eventTypeId === b.eventTypeId && a.organizerId === b.organizerId;
}
function signReference(secret: string, message: string) {
	return bytesToHex(hmac(sha256, encoder.encode(secret), encoder.encode(message)));
}
export async function verifySignature(secret: string, message: string, value: string) {
	if (!/^[a-f\d]{64}$/i.test(value)) return false;
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['verify']
	);
	return crypto.subtle.verify('HMAC', key, hexToBytes(value), encoder.encode(message));
}

const limiter = new RateLimiter(components.rateLimiter, {
	provider: { kind: 'token bucket', rate: 80, period: 60_000, capacity: 12 }
});
export function object(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function iso(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const match =
		/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(
			value
		);
	if (!match) return null;
	const [, y, m, d, h, min, s, fraction, zone] = match;
	const year = Number(y),
		month = Number(m),
		day = Number(d);
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
	if (
		month < 1 ||
		month > 12 ||
		day < 1 ||
		day > days[month - 1] ||
		Number(h) > 23 ||
		Number(min) > 59 ||
		Number(s) > 59 ||
		zone === '-00:00'
	)
		return null;
	const offsetHours = zone === 'Z' ? 0 : Number(zone.slice(1, 3));
	const offsetMinutes = zone === 'Z' ? 0 : Number(zone.slice(4, 6));
	if (offsetHours > 23 || offsetMinutes > 59) return null;
	// setUTCFullYear avoids Date.UTC's special interpretation of years 00–99.
	const date = new Date(0);
	date.setUTCFullYear(year, month - 1, day);
	date.setUTCHours(Number(h), Number(min), Number(s), Number((fraction ?? '').padEnd(3, '0')));
	const offset = (offsetHours * 60 + offsetMinutes) * 60_000 * (zone[0] === '-' ? -1 : 1);
	const instant = new Date(date.getTime() - offset);
	if (
		!Number.isFinite(instant.getTime()) ||
		instant.getUTCFullYear() < 0 ||
		instant.getUTCFullYear() > 9999
	)
		return null;
	return instant.toISOString();
}
export function validTimeZone(zone: string) {
	try {
		new Intl.DateTimeFormat('en', { timeZone: zone }).format();
		return zone.length <= 100;
	} catch {
		return false;
	}
}
function operationFor(path: string, method: string): CalOperation {
	return method === 'POST'
		? 'create'
		: path.startsWith('event-types/')
			? 'configuration'
			: path.startsWith('slots?')
				? 'slots'
				: path.startsWith('bookings?')
					? 'bookingList'
					: 'bookingRead';
}
/** No provider body, URL, attendee or credential is included in thrown errors/logs. */
export async function calRequest(
	ctx: ActionCtx,
	path: string,
	version: string,
	method: 'GET' | 'POST',
	body?: unknown,
	onDispatch?: () => void | Promise<void>
) {
	const operation = operationFor(path, method);
	if (!env.CAL_API_KEY)
		throw new CalReadError('Booking is unavailable.', { operation, category: 'configuration' });
	// Serialize before admission/dispatch: a local failure cannot be mistaken for a sent POST.
	let serialized: string | undefined;
	try {
		serialized = body === undefined ? undefined : JSON.stringify(body);
	} catch {
		throw new CalReadError('Invalid calendar request.', { operation, category: 'body' });
	}
	const admission = await limiter.limit(ctx, 'provider');
	if (!admission.ok) {
		if (!Number.isFinite(admission.retryAfter) || admission.retryAfter < 0)
			throw new CalReadError('Booking is unavailable.', { operation, category: 'quota' });
		throw new CalRateLimitError(admission.retryAfter, { operation, category: 'quota' });
	}
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), method === 'GET' ? 12_000 : 20_000);
	let responseDetails: CalFailureDetails | undefined;
	try {
		if (onDispatch) await onDispatch();
		const response = await fetch(`https://api.cal.com/v2/${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${env.CAL_API_KEY}`,
				'cal-api-version': version,
				'User-Agent': 'Dinu/1.0',
				...(body === undefined ? {} : { 'Content-Type': 'application/json' })
			},
			...(serialized === undefined ? {} : { body: serialized }),
			signal: controller.signal,
			redirect: 'error'
		});
		const requestId = providerRequestId(response.headers);
		responseDetails = {
			operation,
			category: 'body',
			status: response.status,
			...(requestId ? { requestId } : {}),
			...(response.status === 429 || response.headers.has('retry-after')
				? { retryAfter: retryDelay(response.headers.get('retry-after')) }
				: {})
		};
		let result: unknown;
		try {
			const reader = response.body?.getReader();
			const text = reader ? await readTextBody(reader, 2 * 1024 * 1024) : null;
			if (text === null) throw new Error('Invalid body');
			result = JSON.parse(text);
		} catch {
			if (
				method === 'POST' &&
				!controller.signal.aborted &&
				response.status >= 400 &&
				response.status < 500 &&
				response.status !== 429
			) {
				return { ok: false, status: response.status, body: null, details: responseDetails };
			}
			const details = {
				...responseDetails,
				category: controller.signal.aborted ? ('timeout' as const) : ('body' as const)
			};
			if (method === 'GET' && response.status === 429)
				throw new CalRateLimitError(responseDetails.retryAfter!, details);
			throw new CalReadError('Invalid calendar response.', details);
		}
		if (method === 'GET' && !response.ok) {
			const details = { ...responseDetails, category: 'http' as const };
			if (response.status === 429) throw new CalRateLimitError(details.retryAfter!, details);
			throw new CalReadError('The calendar could not be loaded.', details);
		}
		return { ok: response.ok, status: response.status, body: result, details: responseDetails };
	} catch (error) {
		if (error instanceof CalReadError) throw error;
		throw new CalReadError('The calendar request could not be completed.', {
			...(responseDetails ?? { operation }),
			category: controller.signal.aborted ? 'timeout' : 'transport'
		});
	} finally {
		clearTimeout(timer);
	}
}
export async function calRead(ctx: ActionCtx, path: string, version: string): Promise<unknown> {
	const response = await calRequest(ctx, path, version, 'GET');
	if (!object(response.body) || response.body.status !== 'success')
		throw new CalReadError('Invalid calendar response.', {
			...response.details,
			category: 'response'
		});
	return response.body.data;
}
export async function configuration(ctx: ActionCtx, expectedScope?: ProviderScope) {
	const scope = creationScope();
	if (!scope || (expectedScope && !sameProviderScope(scope, expectedScope))) return null;
	const event = await calRead(ctx, `event-types/${scope.eventTypeId}`, '2026-06-12');
	if (
		!object(event) ||
		event.id !== scope.eventTypeId ||
		!Array.isArray(event.users) ||
		!event.users.some((u) => object(u) && u.id === scope.organizerId) ||
		typeof event.lengthInMinutes !== 'number' ||
		!Number.isSafeInteger(event.lengthInMinutes) ||
		event.lengthInMinutes <= 0 ||
		typeof event.price !== 'number' ||
		event.price !== 0 ||
		event.requiresBookerEmailVerification === true ||
		event.bookingRequiresAuthentication === true ||
		event.isInstantEvent === true ||
		(object(event.recurrence) && event.recurrence.disabled !== true) ||
		(object(event.confirmationPolicy) && event.confirmationPolicy.disabled !== true) ||
		(object(event.seats) && event.seats.disabled !== true) ||
		!Array.isArray(event.bookingFields) ||
		event.bookingFields.some(
			(f) =>
				!object(f) ||
				(f.required === true &&
					!['name', 'email', 'location'].includes(String(f.field)) &&
					!(f.field === 'title' && f.hidden === true))
		) ||
		!Array.isArray(event.locations) ||
		event.locations.length !== 1
	)
		return null;
	const minimumBookingNotice =
		event.minimumBookingNotice === undefined || event.minimumBookingNotice === null
			? 0
			: typeof event.minimumBookingNotice === 'number' &&
				  Number.isSafeInteger(event.minimumBookingNotice) &&
				  event.minimumBookingNotice >= 0
				? event.minimumBookingNotice
				: null;
	if (minimumBookingNotice === null) return null;
	const location = event.locations[0];
	if (
		!object(location) ||
		location.type !== 'integration' ||
		location.integration !== 'google-meet'
	)
		return null;
	return {
		scope,
		duration: event.lengthInMinutes,
		minimumBookingNotice,
		location: { type: 'integration' as const, integration: 'google-meet' as const }
	};
}
export async function slots(
	ctx: ActionCtx,
	start: string,
	end: string,
	duration: number,
	scope: ProviderScope,
	minimumBookingNotice = 0
) {
	const q = new URLSearchParams({
		eventTypeId: String(scope.eventTypeId),
		start,
		end,
		timeZone: 'UTC',
		duration: String(duration),
		format: 'range'
	});
	const data = await calRead(ctx, `slots?${q}`, '2024-09-04');
	const invalid = () =>
		new CalReadError('Invalid calendar response.', { operation: 'slots', category: 'response' });
	if (!object(data)) throw invalid();
	const result: { start: string; end: string }[] = [];
	const earliest = Date.now() + Math.max(0, minimumBookingNotice) * 60_000;
	for (const day of Object.values(data)) {
		if (!Array.isArray(day)) throw invalid();
		for (const slot of day) {
			if (!object(slot)) throw invalid();
			const a = iso(slot.start),
				b = iso(slot.end);
			if (!a || !b || b <= a) throw invalid();
			if (Date.parse(b) - Date.parse(a) !== duration * 60_000)
				throw new CalReadError('Invalid calendar duration.', {
					operation: 'slots',
					category: 'response'
				});
			if (Date.parse(a) > earliest) result.push({ start: a, end: b });
			if (result.length > MAX_CACHED_SLOTS) throw invalid();
		}
	}
	return [...new Map(result.map((s) => [s.start, s])).values()].sort((a, b) =>
		a.start.localeCompare(b.start)
	);
}
/** Every provider response is scoped; booking metadata is an immutable signed association. */
export function bookingMetadata(
	row: Pick<Doc<'csmBookings'>, '_id' | 'operationId'>,
	scope: ProviderScope
) {
	if (!env.CAL_METADATA_SIGNING_SECRET) throw new Error('Booking is unavailable.');
	return {
		dinuBookingId: row._id,
		dinuSignature: signReference(
			env.CAL_METADATA_SIGNING_SECRET,
			JSON.stringify([
				env.CONVEX_CLOUD_URL,
				row._id,
				row.operationId,
				scope.eventTypeId,
				scope.organizerId
			])
		)
	};
}
export function matchesBookingMetadata(
	data: unknown,
	row: Pick<Doc<'csmBookings'>, '_id' | 'operationId'>,
	scope: ProviderScope
) {
	if (!object(data) || !object(data.metadata)) return false;
	const metadata = bookingMetadata(row, scope);
	return (
		data.metadata.dinuBookingId === metadata.dinuBookingId &&
		data.metadata.dinuSignature === metadata.dinuSignature
	);
}
export function parseBooking(data: unknown, scope: ProviderScope): ProviderBooking | null {
	if (
		!object(data) ||
		!validBookingUid(data.uid) ||
		data.eventTypeId !== scope.eventTypeId ||
		!Array.isArray(data.hosts) ||
		!data.hosts.some((host) => object(host) && host.id === scope.organizerId)
	)
		return null;
	const start = iso(data.start),
		end = iso(data.end),
		updatedAt = iso(data.updatedAt);
	const status = typeof data.status === 'string' ? data.status.toLowerCase() : '';
	const fromUid =
		data.rescheduledFromUid == null || data.rescheduledFromUid === ''
			? undefined
			: data.rescheduledFromUid;
	const toUid =
		data.rescheduledToUid == null || data.rescheduledToUid === ''
			? undefined
			: data.rescheduledToUid;
	if (
		!start ||
		!end ||
		end <= start ||
		!updatedAt ||
		!['accepted', 'pending', 'cancelled', 'rejected'].includes(status) ||
		(fromUid !== undefined && !validBookingUid(fromUid)) ||
		(toUid !== undefined && !validBookingUid(toUid))
	)
		return null;
	return {
		uid: data.uid,
		start,
		end,
		status: status as ProviderBooking['status'],
		updatedAt: Date.parse(updatedAt),
		...(fromUid ? { fromUid } : {}),
		...(toUid ? { toUid } : {})
	};
}
export function validBookingUid(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= 200;
}

/** Definitive HTTP 4xx rejections (except 429) prove the create POST did not book a slot.
 * Slot/notice/past 400s return 'conflict' (triggering availability refresh); active-booking limits
 * return 'limit'; all other 4xx responses return 'unavailable'. Transport failures, timeouts,
 * 429s, 5xx responses, and malformed 2xx payloads remain uncertain.
 */
export function noncreatingRejection(
	status: number,
	body: unknown
): 'conflict' | 'limit' | 'unavailable' | null {
	if (status < 400 || status >= 500 || status === 429) return null;
	const error = object(body) && object(body.error) ? body.error : null;
	const message = error && typeof error.message === 'string' ? error.message : '';
	const code = error && typeof error.code === 'string' ? error.code : '';
	if (
		status === 400 &&
		(message === 'User either already has booking at this time or is not available' ||
			message === 'One of the hosts either already has booking at this time or is not available' ||
			message === 'Attempting to book a meeting in the past.' ||
			/minimum booking notice|too soon|cannot be booked.*notice|no_available_users_found/i.test(
				`${code} ${message}`
			))
	)
		return 'conflict';
	if (
		status === 400 &&
		/^Attendee with this email can't book because the maximum number of active bookings has been reached\.( You can reschedule your existing booking \([a-zA-Z0-9_-]+\) to a new timeslot instead\.)?$/.test(
			message
		)
	)
		return 'limit';
	return 'unavailable';
}
