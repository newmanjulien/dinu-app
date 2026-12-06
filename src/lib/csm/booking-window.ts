export const BOOKING_WINDOW_MS = 48 * 60 * 60 * 1000;

/** The window limits appointment starts; the meeting may end beyond it. */
export function withinBookingWindow(start: string, now: number, minimumBookingNotice = 0) {
	const instant = Date.parse(start);
	const noticeMs = Math.max(0, minimumBookingNotice) * 60_000;
	return instant > now + noticeMs && instant <= now + BOOKING_WINDOW_MS;
}
