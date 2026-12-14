import { apiError } from '../../platform/lib/apiErrors';
import { type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { CompanyAccess } from '../../accounts/lib/auth';
import { bookingView, bookingProgress, setupCallView } from './bookingValidators';

export type Booking = Doc<'csmBookings'>;
/** Indexed admission is serialized. Provider reschedules may restore a prior booking during a retry. */
export async function activeBooking(
	ctx: QueryCtx,
	companyId: Id<'companies'>,
	profileId: Id<'profiles'>,
	mode: Booking['mode']
) {
	for (const status of ['scheduled', 'submitting'] as const) {
		const row =
			mode === 'setup'
				? await ctx.db
						.query('csmBookings')
						.withIndex('by_companyId_and_mode_and_status', (q) =>
							q.eq('companyId', companyId).eq('mode', mode).eq('status', status)
						)
						.order('desc')
						.first()
				: await ctx.db
						.query('csmBookings')
						.withIndex('by_profileId_and_mode_and_status', (q) =>
							q.eq('profileId', profileId).eq('mode', mode).eq('status', status)
						)
						.order('desc')
						.first();
		if (row) return row;
	}
	return null;
}
export async function setupBooking(ctx: QueryCtx, companyId: Id<'companies'>) {
	// A real confirmation qualifies setup even when another operation is still unresolved.
	for (const status of ['scheduled', 'completed', 'submitting'] as const) {
		const row = await ctx.db
			.query('csmBookings')
			.withIndex('by_companyId_and_mode_and_status', (q) =>
				q.eq('companyId', companyId).eq('mode', 'setup').eq('status', status)
			)
			.order('desc')
			.first();
		if (row) return row;
	}
	return ctx.db
		.query('csmBookings')
		.withIndex('by_companyId_and_mode', (q) => q.eq('companyId', companyId).eq('mode', 'setup'))
		.order('desc')
		.first();
}
export function bookingReceipt(row: Booking): Infer<typeof bookingView> {
	return {
		id: row._id,
		operationId: row.operationId,
		mode: row.mode,
		status: row.status,
		start: row.start,
		timeZone: row.timeZone,
		error: row.error ?? null
	};
}
export function setupProgress(row: Booking | null): Infer<typeof bookingProgress> {
	return {
		state:
			row?.status === 'scheduled' || row?.status === 'completed'
				? 'completed'
				: row?.status === 'submitting'
					? row.error === 'uncertain'
						? 'uncertain'
						: 'in-progress'
					: 'ready'
	};
}
export function setupCallFor(row: Booking | null): Infer<typeof setupCallView> {
	return row?.end &&
		(row.status === 'scheduled' || row.status === 'completed' || row.status === 'cancelled')
		? {
				state: row.status === 'cancelled' ? 'cancelled' : 'scheduled',
				start: row.start,
				end: row.end
			}
		: null;
}
export function assertBookingAccess(owner: CompanyAccess, mode: Booking['mode']) {
	if (mode === 'setup' && owner.company.templateSourceId)
		throw apiError('CONFLICT', 'Your contract template is already set up.');
	if (mode === 'support' && !owner.company.templateSourceId)
		throw apiError('VALIDATION', 'Support booking is available once your template is ready.');
}
export async function ownedBooking(
	ctx: QueryCtx,
	owner: CompanyAccess,
	bookingId: Id<'csmBookings'>
) {
	const row = await ctx.db.get('csmBookings', bookingId);
	if (!row || row.companyId !== owner.companyId || row.profileId !== owner.profile._id)
		throw apiError('UNAVAILABLE', 'Booking is unavailable.');
	return row;
}
