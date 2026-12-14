# Assisted template setup

Admins book the setup call on `/template/setup` (visiting `/template`,
`/template/buyers`, or `/contracts/new` before release redirects there). After provider confirmation, they may answer optional intake questions, upload
a DOCX, or wait for the call. A valid upload is saved for Julien; it does not unlock
the template editor or instructions. Help stays available on demand.

Cancel before release: the booking becomes cancelled and a fresh operation may
book another time; the pending file stays saved. Rebooking restores waiting. Ending the call or a
temporary provider-refresh failure does not undo accepted booking qualification.
Release immediately completes template setup, even before the setup call starts or
ends. The released source is authoritative: the setup-call reminder disappears,
and required setup booking/rescheduling is no longer available. Existing booking
rows are retained and ordinary support calls remain available. Cancellation or
provider-refresh failures cannot relock the template or restore its setup reminder.
Instructions and the other onboarding steps still have their own completion checks.
Pending files expire 90 days
after upload, including while waiting for rebooking; retry reuse never extends this.
Replacing a pending file retires the old one only after the new import succeeds.

## Select the target

These are privileged operator instructions, not validation steps. No command below
deploys code; never add `--push`. Use already provisioned code and credentials.
Identify and announce the exact target before running any command. When an agent
executes production operations, apply the [deployment target guard](../.agents/skills/convex-deploy-guard/SKILL.md):
fresh explicit consent must name the action and production deployment. Local
implementation approval does not authorize production release.

Set `ASSISTED_CONVEX_URL` and `ASSISTED_CONVEX_ADMIN_KEY` privately for exactly one
target, and check that they agree before invoking the CLI:

| Target       | URL                                                        | Credential                                                     |
| ------------ | ---------------------------------------------------------- | -------------------------------------------------------------- |
| Local        | Exact running backend URL, such as `http://127.0.0.1:3210` | That backend's local admin key                                 |
| Personal dev | `https://EXACT-DEV-NAME.convex.cloud`                      | Deployment-scoped `dev:EXACT-DEV-NAME` deploy key              |
| Production   | `https://EXACT-PROD-NAME.convex.cloud`                     | Privileged deployment-scoped `prod:EXACT-PROD-NAME` deploy key |

Use the installed CLI from this repository. Passing both `--url` and `--admin-key`
selects those exact credentials; do not mix in `--prod`, `--deployment` or
`--deployment-name`, or depend on implicit `.env.local` selection. Keep keys out of
logs and shared command transcripts. The generic `scripts/ops/company-convex.mjs`
production-mutation refusal remains unchanged; this runbook does not extend it.

## Inspect, prepare and release

1. Independently confirm the company ID and target. Inspect that exact company:

   ```sh
   npx convex run --url "$ASSISTED_CONVEX_URL" --admin-key "$ASSISTED_CONVEX_ADMIN_KEY" platform/operator:inspectPendingTemplate '{"companyId":"COMPANY_ID"}'
   ```

   The result includes `releasedTemplateSourceId`, a booking summary and at most one
   `pending` record with `pendingTemplateSourceId`, `filename`, `uploadedAt`,
   `expiresAt`, `issues`, `fingerprint` and `originalUrl`. No pending record means
   there is nothing to release. Use its `originalUrl` privately
   to download the DOCX; inspect again if it is unavailable.

2. Normally use the upload as-is. If it needs replacement, correct the DOCX in Word
   and use the same company-admin uploader with existing authorized access to that
   company. There is no operator preparation screen or impersonation flow. Inspect
   again after upload and use the new source ID/fingerprint.

3. Release only the exact inspected source and fingerprint, on the same target:

   ```sh
   npx convex run --url "$ASSISTED_CONVEX_URL" --admin-key "$ASSISTED_CONVEX_ADMIN_KEY" platform/operator:releasePendingTemplate '{"companyId":"COMPANY_ID","pendingTemplateSourceId":"EXACT_PENDING_SOURCE_ID","expectedFingerprint":"EXACT_INSPECTED_FINGERPRINT"}'
   ```

   Success returns `{templateSourceId, versionId}`. Source activation, canonical
   first version and pending-pointer removal commit atomically. The customer's
   current route reveals its normal content reactively, with no Continue action.
   The command sends no new email or notification.

Wrong company/source/fingerprint, replaced or expired pending state, cancelled or
unconfirmed booking, deletion hold, parse errors or existing incompatible template
history refuse release. Reinspect and resolve the actual state; never substitute a
different source or infer confirmation from an ended/hidden header bar. An exact
already-released source/fingerprint retry returns the committed version, including
after later booking cancellation. No wipe, migration or deployment belongs in this
workflow.

## Confirmed setup-call messages

The company setup booking stores current accepted/cancelled facts and its Cal UID,
start/end and provider update time. A scheduled or completed setup booking
qualifies intake, upload and release. Failed refresh does not clear these facts;
a known cancellation requires rebooking. A completed call remains qualified.

The admin viewer includes `company.setupCall`, containing only `state`
(`scheduled` or `cancelled`), `start` and `end`, or `null`. Reps and released
templates receive `null`. The header uses the viewer response and a client clock
to hide reminders after the call ends. This display expiry does not undo setup
qualification. Booking problems remain beside booking controls.

## Booking configuration and recovery

Setup and support share one configured Cal event with exactly one native Google
Meet integration location. Configure numeric `CAL_EVENT_TYPE_ID` and
`CAL_ORGANIZER_ID`, `CAL_API_KEY`, `CAL_METADATA_SIGNING_SECRET` and matching
`CAL_WEBHOOK_SECRET` on the intended backend. No conferencing PATCH is used.
Live provider configuration, scope, payload fields and signed metadata propagation
remain separate acceptance checks.

The current API acknowledges `{bookingId, operationId}`. Shared progress and
private receipts are included in `templates.setup.status` (discriminated by `status`:
`'booking' | 'intake' | 'upload' | 'waiting' | 'released'`); there is no replacement
appointment graph. `/template/setup` is included in pre-auth startup registration
(`templates.setup.status` + `csm.bookings.cachedAvailability`), and `/onboarding`
prewarms `calAvailabilityCache` on demand while the user chooses or creates a company.
Sender ownership is exclusive, and ambiguous creation is
reconciled by bounded GET only. Empty or failed reads do not release the booking
block or authorize a second POST. The setup route requests throttled reconciliation
on admission and return. Cancelled/completed rows can discover a linked successor
when a reschedule webhook was missed.

The architecture redesign assumes a fresh database and matching backend/client.
The old receipt/appointment/evidence tables, historical import/normalization,
erasure-guard/review endpoints and `CAL_LEGACY_METADATA_SECRET` have been removed.
Do not invoke historical procedures from archived plans. Metadata key/scope
rotation continuity is not implemented. No deployment, provider operation or
live verification was performed by local implementation/review.

See [CSM ownership and provider contract](delegation.md) for the implemented
schema, admission, cache, webhook, deletion and recovery details,
[invariants](invariants.md) for load-bearing cross-boundary rules, and
[the architecture plan](architecture-redesign-plan.md) for verification receipts. The exact-target pending-template inspection/release procedure
above remains separate from redesign implementation.
