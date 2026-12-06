# CSM setup and support calls

Admins book the required setup call inline on `/template/setup`. Support booking
becomes available once the company's template is released; it never qualifies
as a setup call. Reps have no booking controls. The support widget appears on
Contracts cards, new-contract and Integrations routes, and stays hidden in
saved-contract/template editors, buyer links, Settings and team management.

The app uses its existing time-list controls, IANA timezone labels and inline
Tailwind styles. Selecting a time reveals **Book**; only that button submits.
There is no attendee form. Cal owns invitations, Google Meet and the cancellation
and reschedule links in invitations. Onboarding and routine navigation do not
open the support dialog. Success stays visible until Close, which restores focus.

## Backend ownership and admission

`src/convex/csm/bookings.ts` owns endpoints; `csm/lib/` owns validators and helpers.
The two tables are `csmBookings` and singleton `calAvailabilityCache`.

`book({membershipId, mode, operationId, start, timeZone})` authenticates the current
admin membership and returns `{bookingId, operationId}`. Exact operation replay
precedes new-work eligibility and never repeats a provider POST. Its receipt is
private to the booking's profile and company. Setup admission is company-scoped;
support admission is profile-scoped, so Admin A does not block Admin B.

New admission checks indexed `scheduled` and `submitting` ranges. Confirmed calls
have priority over unresolved work. A provider reschedule can restore a cancelled
booking during a retry; reads select a bounded indexed row rather than assuming
that externally restored facts are unique. The sender rechecks this admission
before POST. If a retry has already dispatched when a provider restores another
booking, both provider facts remain recorded; the app does not claim cross-service
atomicity or silently cancel either invitation.

Statuses are `submitting`, `scheduled`, `completed`, `cancelled` and `failed`.
A UID/end-fenced scheduled mutation changes a past scheduled call to `completed`.
It cannot expire a rescheduled successor. Completed support stops blocking new
support; completed setup continues to qualify intake, upload and release.

Every `templates.setup.status` variant includes shared `progress` and a
caller-private `receipt`; optional `bookingId` binds an exact private receipt.
Other admins see shared setup progress without private operation details.
Support uses `csm.bookings.current({mode, bookingId?})`. Client binding generations
reject late responses after a new operation, transport change or disposal. Only
live query results publish receipt state; mutation responses bind IDs.

## Availability and picker lifetime

`cachedAvailability({})` requires a verified identity and returns
`{status, duration, minimumBookingNotice, slots, slotsFetchedAt, refreshing}`
(`status: 'ready' | 'cold' | 'unavailable'`) without reading the clock or contacting
Cal. This read also supports onboarding before company creation.
`refreshAvailability({})` returns `null`; reactive cache updates deliver times.

The cache uses one configured event/organizer scope, a 30-minute configuration
TTL, two-minute slot TTL and a 60-second refresh lease. A monotonic generation
fences late owners. A scheduled expiry clears abandoned leases. Configuration
is fetched before UTC slots, extracts `minimumBookingNotice` (minutes), and uses
complete dates covering the rolling 48-hour start window. Strict instants,
minimum booking notice and duration are checked before deduplication; storage
holds at most 6,000 slots. Failures retain previously successful data.

Booking and webhook mutations prune occupied slots and invalidate freshness in
the same transaction. `refreshRequested` coalesces notifications both before
an action claims its lease and while a read is running. An invalidated response
cannot publish; release/expiry schedules one follow-up. Public and background
refreshes share this ownership and cannot invalidate each other just by joining.

The session-scoped reactive store (`src/lib/csm/availability.ts`, wrapped for Svelte 5
in `src/lib/csm/state/availability.svelte.ts`) holds zero Convex subscriptions while idle. Consumers (`OnboardingFlow`,
`CsmWidget`, `CsmBooking`) acquire leases while active to subscribe to
`cachedAvailability`, trigger `refreshAvailability` whenever the cache is cold
or older than 45 seconds (including on tab visibility return), and retain the
last ready UTC snapshot in memory for two minutes after the last consumer
detaches. Timezone changes re-group UTC slots locally with zero network calls;
background SWR updates preserve a still-valid `selectedSlot`; client clocks and
backend mutations enforce `minimumBookingNotice` and drop starts at the notice
boundary.

## Sending and recovery

`sendClaimedAt` records exclusive sender ownership before configuration, not a
provider dispatch timestamp. A claim is never replayed. An unclaimed-job watchdog
and a watchdog relative to the actual claim cover delayed and terminated senders.
Normal reconciliation waits for the one-minute sender grace period so a routine
revisit cannot invalidate configuration or an in-flight POST.

The sender uses cached native Google Meet configuration or fetches it once, then
makes one create POST without a slots preflight or conferencing PATCH. Provider
quota admission precedes the final membership, profile, revision and booking
admission check. A transferred owner cannot dispatch with the old captured
attendee. Blank profile names use an email-derived fallback. Confirmation checks
scope, signed association, attendee, requested start and duration.

Endpoint versions are configuration `2026-06-12`, slots `2024-09-04`,
create/direct read `2026-02-25`, and list `2026-05-01`. All requests share Cal's
80/minute, capacity-12 limiter. Requests and responses have time/byte limits;
diagnostics exclude raw bodies, credentials, URLs and attendee evidence.

A pre-dispatch failure or definitive HTTP 4xx rejection (except 429) fails the
operation and releases admission: slot/notice/past 400s fail as `conflict` and
queue an availability refresh, active-booking limits fail as `limit`, and other
4xx responses fail as `unavailable`. A dispatched transport failure, timeout,
429, 5xx or malformed 2xx response stays `submitting` with `error: uncertain`,
followed by one bounded GET-only reconciliation attempt. Empty, ambiguous or
failed GETs before the requested `start` do not prove noncreation and never
authorize another POST. Once `start` passes, a scheduled background check (or
manual check) that observes a clean, non-truncated empty provider list expires
`submitting` to `failed` (`error: expired`) so unresolved rows cannot deadlock
setup permanently.

`reconcileBooking` is private-owner authorized; `reconcileSetupBooking` is
company-admin authorized and requested on `/template/setup` admission/return
(background) or explicit status check (`manual: true`). Background
reconciliation uses a five-minute throttle; explicit manual status checks use a
separate 15-second cooldown (so post-send recovery does not silently block user
clicks) and return `'settled' | 'expired' | 'unchanged' | 'throttled'` for
inline UI feedback. Known UIDs use a direct GET and at most one linked successor
GET; unbound creation uses one 100-record bounded list with exact signed
association. Cancelled/completed rows can reconcile a linked successor after a
missed reschedule webhook. Commits check local revision, UID linkage and
same-UID provider time.

## Webhooks, deletion and configuration

`POST /cal/webhook` verifies the HMAC of bounded UTF-8 body bytes using
`x-cal-signature-256`, validates strict instants and the configured numeric event
and organizer, then commits one mutation. Invalid UTF-8 is rejected without
rewriting signed bytes. Supported events are `BOOKING_CREATED`,
`BOOKING_RESCHEDULED` and `BOOKING_CANCELLED`. Valid scoped events invalidate
availability even when no local booking is associated.

An existing UID or immutable signed booking metadata associates a row. Only a
linked predecessor-to-successor reschedule restores cancellation. Old-UID
cancellation cannot cancel the successor; an older same-UID fact or repeated
reschedule cannot revive a cancelled successor. Duplicate facts do not add
completion timers. Metadata contains `dinuBookingId` and `dinuSignature`, signing
deployment, booking ID, operation ID and configured scope rather than mutable
owner or times.

Account cleanup resolves surviving owned companies before profile erasure,
resetting successor pagination between companies and promoting each successor
to admin. Setup rows survive concurrent creator/owner deletion and reversible
company-deletion pauses. Opaque ownership may move to an owner held for recovery;
missing ownership holds the creator cleanup. Recovery releases all company holds
through `by_recoveryCompanyId` in bounded batches and resumes normal cleaners.
Permanent company cleanup releases obsolete holds. Support rows are erased with
the profile.
Company deletion drains booking rows; missing rows make late sends, timer and
provider commits no-ops. Erasure does not recall already dispatched invitations.

Configure `CAL_API_KEY`, positive numeric `CAL_EVENT_TYPE_ID` and
`CAL_ORGANIZER_ID`, `CAL_METADATA_SIGNING_SECRET` and matching delivery-only
`CAL_WEBHOOK_SECRET` on the backend. Setup and support share exactly one native
Google Meet integration location; split conferencing is refused. The obsolete
legacy tables, normalizers, review APIs and legacy signing key have been removed
for the fresh-database redesign. Matching clients and the intended fresh target
are required; no compatibility rollout is implemented.

Changing the metadata key or configured scope changes association verification
for existing rows; key rotation continuity is not implemented. Delivery signing
is separate. Live native Google Meet configuration, webhook field/metadata
propagation and provider behavior require separate acceptance evidence.
Local implementation/review has performed no deployment or provider operation.
See [assisted setup](assisted-template-setup.md) for exact pending-template release
and [the architecture plan](architecture-redesign-plan.md) for checkpoint status.
