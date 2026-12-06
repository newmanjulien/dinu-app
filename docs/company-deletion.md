# Account and company deletion

Current architecture: [data model](data-model.md). Release mechanics: [production releases](deployment.md).

This runbook describes account and company cleanup. Native, provider and browser
behavior require separate verification. Accounts normally leave through the app, and most companies remain active after individual departures.

## Consent and eligibility

Account deletion uses Clerk session reverification before any database state changes, then executes Clerk user deletion server-side from Convex (`accounts/deletionActions:execute`). The server determines the deletion mode from authenticated identity, current membership and live colleagues:

- An owner with another live colleague transfers ownership first.
- Other members delete their account with the confirmation phrase, keeping company business data.
- The last live member confirms both account and company deletion, regardless of personal role.
- Pending invitations and profiles with verified deletion tombstones are not live colleagues. Eligibility stops at the first live colleague and rejects conservatively after 100 memberships awaiting cleanup.

Company consent has three states:

| State    | Meaning                                                                                                | Expiry/cancellation                                                                                                         |
| -------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Deleting | Server action validated fresh reverification, phrase and eligibility and is calling Clerk `deleteUser` | Released immediately on definitive Clerk refusal; auto-reconciled after 60 seconds (or via Settings Retry/Cancel) if unsure |
| Cleaning | Server action, signed webhook, or reconciliation confirmed account deletion                            | Company stays unavailable while bounded cleanup progresses                                                                  |
| Complete | Company scope and final company/avatar reference were removed                                          | Permanent tombstone                                                                                                         |

Reversible `deleting` holds live only on `companies.deletion` with issuer, Clerk ID, execution ID, requested time and in-flight state. Indexed company queries discover them for reconciliation. Confirmed erasure creates a permanent `deletionTombstones(kind: company)` fence, a `cleanupJobs(kind: company)` worker and the inline `cleaning` state. Completing erasure removes the job and company, retaining the tombstone. Stale execution callbacks cannot release a newer hold. Native scheduled-job IDs may be absent during allocation, account ownership holds, or delegation to the company worker; completion deletes the cleanup job.

Before recording any hold, the Convex action verifies a fresh default Clerk session JWT (`verifyToken`), rejects impersonated sessions (`act`), and enforces Clerk’s strict `fva` freshness window (< 10 minutes). While the user types the confirmation phrase or completes email/passkey/password verification, no database hold exists and company activity is never paused. Account-only deletion creates no company hold.

When the Clerk DELETE succeeds (or returns 404), the action immediately records the issuer-qualified user tombstone and account cleanup job, confirms any explicit company hold with its own tombstone/job, and changes `companies.deletion` to `cleaning`. A definitive 4xx refusal immediately removes the `deleting` hold. On an ambiguous failure (timeout/5xx/429), the hold stays briefly paused while a 60-second `clerk.resolveDeleting` job (and ten-minute indexed stale-hold recovery) checks Clerk — advancing to `cleaning` if the user is gone or automatically releasing the hold if the user still exists. In the meantime, Settings surfaces explicit Retry and Cancel actions backed by live Clerk status checks.

## Retention and ownership

Verified deletion records a permanent issuer-qualified account marker and confirms dispatched company consent in the same mutation, including when no profile remains. Repeated webhooks are idempotent.

Account cleanup normally removes the profile/membership and safely releases the personal avatar; unresolved sole-owner recovery retains them as described below. Membership erasure removes its inline setup completion; personal `userPreferences` survives departure and company deletion, and is removed only by account cleanup. It retains company contracts, source/playbook template versions, independent output/provider evidence, email delivery events and invitations. Ordinary `operationReceipts` expire after 24 hours via daily maintenance; template-item creation fences last for the company lifetime; receipt expiry never erases business history or unresolved outcomes. Historical actor/uploader/creator IDs remain business history; live access/recipient resolution still checks current membership and deletion markers. The directory displays the company name when a departed creator has no live profile.

An externally deleted owner transfers to the oldest live remaining member and promotes the successor to Admin. A bounded 25-membership successor page persists its cursor before continuing; the profile remains until ownership is resolved. If no live successor exists, cleanup records `deletionTombstones.recoveryCompanyId`, pauses its account job and retains the deleted owner's profile, membership, avatar and `companies.ownerProfileId` anchor. The deletion marker continues to deny that identity access. The company does not become ownerless. Dispatched company consent instead authorizes company cleanup.

An operator resolves this hold through internal `accounts/companies:recoverOwner` with the company ID and a verified live replacement profile. The replacement must have no membership or already belong to that company; the mutation creates or promotes its membership to Admin and assigns ownership. It releases company-indexed tombstone holds in bounded batches, resets successor cursors and resumes normal account jobs to erase the retained membership/profile and safely release the avatar. This is not a public ownership-claim flow. The authority is [account cleanup](../src/convex/accounts/lib/accountCleanup.ts) and [owner recovery](../src/convex/accounts/companies.ts).

Company cleanup follows the [single ordered 12-phase list](../src/convex/platform/lib/cleanupValidators.ts): `invitations`, `hubspot`, `deliveries`, `pendingUploads`, `contractJobs`, `contracts`, `operationReceipts`, `exports`, `templateData`, `csmBookings`, `memberships`, `company`. The HubSpot phase detaches removal evidence in place, drains tenant quote/event/connection/credential/OAuth rows and waits only for actual provider leases. Budget exhaustion continues immediately rather than adding a false 60-second wait.

The `contractJobs` phase drains every in-flight contract job through the [shared contract tree](../src/convex/contracts/lib/cleanup.ts) before visiting live contracts. Each live contract is replaced atomically by its own child cleanup job; the parent then returns to `contractJobs`. Child phases remove email, buyer links/activity, durable discussion jobs before messages/threads/counters, export rows eligible for erasure and queued quote pushes. Contract cleanup retains submitted/settled provider history, attachment holds and operation receipts; company phases erase those tenant-wide owners afterward. Deep contract leaf tables need no company index. Word exports, HubSpot events and quote pushes retain company indexes for provider/history erasure.

Template cleanup removes certificates, validation/source chunks, item heads, versions, current template, sources/original files and revisions. Membership cleanup includes inline setup completion. The final company/avatar phase removes inline setup and HubSpot lifecycle; profiles, personal preferences and permanent tombstones have independent owners. Ordinary receipts expire after 24 hours; template-item creation fences last for the company lifetime. Both survive individual contract deletion and are erased with the company.

Every server storage producer first registers a five-minute `pendingUploads` claim with a company or profile owner. Adoption consumes the claim in the same mutation as the new owner reference. Replay discards only the incoming unadopted file; a lost commit response cannot delete adopted bytes. Adopted files have one exclusive owner, which removes its reference and deletes its bytes atomically without reverse-table lookups. A pending template source is already an adopted company-owned original and survives uploader departure. Company cleanup drains company-tagged claims in its `pendingUploads` phase; account cleanup drains profile-tagged claims even when the account must retain an ownership-recovery anchor. See [storage ownership](../src/convex/platform/storageOwnership.ts) and [shared storage helpers](../src/convex/platform/lib/storage.ts).

Fifteen-minute ephemeral maintenance drains expired pending claims in fixed-cutoff 25-row/1 MiB pages; the complete page and zero-delay continuation commit together. Adoption and expiry conflict on the same claim, so only one can win. File deletion failures roll back claim/progress changes. `fileSweeps`, storage-wide scans and the five reverse storage indexes are removed. Storage creation and registration are separate Convex operations: registration failure triggers best-effort direct deletion before any adopter receives the ID, but abrupt termination between operations can leave an unregistered blob. The pending registry cannot discover that narrow window; native failure behavior remains unverified.

## Bounded cleanup and recovery

Company/contract/expired-template source child drains share a 100-primary-row budget. Native remaining metrics reserve 4,000,000 read/write bytes, 64 queries/read/write documents, one continuation and 1,024 scheduled argument bytes. They leave room for cancellation, reference release, parent deletion and marker progress. These are reserves, not new customer limits.

Account/company/contract workers store their current job/generation. Resumption keeps pending/in-progress jobs, rearms missing/failed/cancelled/finished jobs and advances the generation. Stale generations are no-ops. Unexpected mutation failure rolls back the batch and leaves its durable owner discoverable. Company deletion cancels child scheduling, fences its generation and drains the child job through the shared tree; invitations have no expiry jobs. Contract email retirement checks native Workpool state, cancels queued work and preserves live provider dispatches. Finished work cannot indefinitely hold erasure when its completion callback is missing. Unified CSM jobs stop at missing-row/access/revision fences; already dispatched invitations or emails cannot be recalled.

Template upload expiry uses its own ID/state/deadline and remaining indexed chunk prefix. An active template source or a missing row makes a delayed callback a no-op. Each yielding invocation schedules one continuation; duplicate expiry callbacks can perform additional bounded work. It does not maintain an exclusive generation/job marker. Fifteen-minute maintenance independently pages expired pending/deleting states, reaching later uploads even if earlier workers fail.

Four crons own discovery: `platform/recovery:sweep` every ten minutes, `platform/maintenance:expireEphemeral` every fifteen minutes, `platform/maintenance:expireDaily` daily at 03:00 UTC, and `accounts/clerk:reconcile` daily at 05:00 UTC. Maintenance enqueues each bounded family in a separate transaction. Ephemeral maintenance covers invitations, export bytes, quote payloads, OAuth states, pending template sources and unadopted file claims; daily maintenance covers ordinary receipts and buyer activity.

The local recovery mutation works without Clerk configuration. Indexed first-row probes enqueue only nonempty deletion jobs, company ownership holds, discussion jobs, email and HubSpot families. Recovery pages have native read caps and advance past skipped rows; due jobs use fixed cutoffs, generation/native ownership and isolated per-row mutations. Held accounts stay outside due-job scans until a live successor or permanent company cleanup releases their tombstone hold; a company-indexed bounded pass recovers missed operator wakeups. Stale pre-Clerk holds separately enqueue bounded provider reconciliation between daily full-account audits.

Email discovery invokes the existing attempt-fenced recovery endpoint in isolated per-row subtransactions; caught row failures roll back that row’s writes while remaining rows and the next-page continuation can commit. Email recovery preserves reserved quota ready times and the same deferred attempt. Pending/running Workpool work stays owned; missing completion after dispatch becomes uncertain. Uncertain decisions never automatically resend, and uncertain approvals require an explicit retry after the ten-minute cooldown.

Clerk profile/company discovery targets 100 rows with explicit 100-row/2 MiB caps and preserves native pagination metadata. Filter the configured issuer, deduplicate IDs, then split provider requests at 100 IDs; canonical writes use separate 25-identity batches. Actual HTTP requests and response reads have a 25-second abort deadline, shorter than the 60-second deletion recovery grace. The concurrent `/users` array and `/users/count` GETs share the same repeated `user_id` filter; only the list has a limit. Only complete duplicate-free/requested-ID-only lists whose length equals the filtered `total_count` prove absence. Failures, malformed, partial or unrelated results prove nothing and do not starve later subsets/pages. Clerk response semantics and abort behavior still require native verification.

## Operating a stalled cleanup

First identify the exact deployment and inspect the durable owner, current phase/cursor/generation, job ID and native scheduled-function state. Fix the cause before running the corresponding internal resumer:

- Account/company/contract deletion: platform/cleanup:resume (or resumeOne with the exact job ID).
- Account ownership recovery holds: platform/cleanup:resumeHeld.
- Unfinished email recovery: email/deliveries:resume with the sending, failed or uncertain state.
- Expired pending/deleting source: templates/setup:expirePending with `{}` to discover both states; optional `state` is `pending` or `deleting`, with an optional pagination `cursor`.
- All conditional recovery families: platform/recovery:sweep.
- Expired unadopted uploads: platform/storageOwnership:expire with `{}`; each pass owns its fixed cutoff and native continuation cursor.

These are operational instructions, not authorization to mutate a deployment. Never delete dispatched consent or a completed account/company tombstone to clear an error. Prepared-consent expiry/cancellation is conditional on its current request identity; stale callbacks cannot undo dispatch. Delayed children cannot recreate missing parents.

## Strict-release marker obligations

The strict schema contains no raw-activity phase/cursor compatibility. Current account cleanup selectively erases profile-linked activity and receipt children; company deletion drains all current tenant activity and counters. The incompatible model requires a fresh database before release; see [deployment](deployment.md). Local implementation performs no target normalization or deletion.

Account cleanup preserves company setup through concurrent creator/owner deletion
and reversible deletion pauses. It resolves surviving owned companies before
profile erasure and promotes successors to admin. Missing ownership retains a
cleanup hold; operator recovery releases all company holds through the bounded
`by_recoveryCompanyId` index and resumes normal cleaners. Permanent company
cleanup releases obsolete holds. Ambiguous setup cannot be erased into duplicate
creation.
Support bookings are removed with their profile. The shared deletion spine preserves
these CSM ownership and late-commit guarantees.

I03 merges HubSpot removal progress and provider authority into `hubspotRemovals`. The HubSpot cleanup phase clears company/connection/actor references from each removal in place before deleting credentials. Already-authorized unknown DELETE evidence keeps its ID and account lock for late results and operator reconciliation; a detached operation can never authorize a new DELETE. The same bounded due-time recovery loop handles attached and detached rows. R02/T02 and T03 checked existing integration coverage; R04 source-reviewed the I09 recovery consolidation and repaired Clerk response handling. T04 passed existing integration suites and type checks; native Clerk and full company-erasure behavior remain unverified.

I10 changed pending/adopted file ownership and avatar transport after T04. Those changes have source/reference inspection only; R05 owns cumulative review and T05 owns automated checks. Earlier T04 results do not verify this storage cutover.
