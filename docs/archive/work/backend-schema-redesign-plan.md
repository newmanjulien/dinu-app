# Backend Schema Redesign Plan

> **Status:** Reviewed & hardened planning document — no implementation performed yet.
> **Scope:** Ground-up redesign of the Convex backend (`src/convex/`) and its callers (`src/lib/`, `src/routes/`, `scripts/`, `tests/`).
> **Compatibility policy:** Per `AGENTS.md`, we do not care about backwards compatibility, dual formats, or live-data migrations. Always build for the cleanest end state; deployment uses a fresh database (`docs/deployment.md`).

---

## 1. Executive Summary & Quantitative Baseline

As of this audit, `src/convex/` has grown to **55 tables**, **152 secondary indexes (+1 search index)**, **12 crons**, and **~26,100 LOC across 133 TypeScript files**.

Measuring the backend by domain reveals a stark architectural inversion:

| Subsystem | Tables | Indexes | Files | LOC | Share of Backend |
| --- | ---: | ---: | ---: | ---: | ---: |
| **CSM / Cal.com booking** | 5 | 27 | 23 | 7,433 | **28.5%** |
| **HubSpot integration** *(incl. contract link/refresh)* | 15 | 37 | 25 | 5,710 | **21.9%** |
| **Templates & Playbook** | 9 | 12 | 15 | 3,349 | 12.8% |
| **Buyer Links, Activity & Discussions** | 9 | 31 | 13 | 2,298 | 8.8% |
| **Contracts, Approvals & Exports** | 4 | 13 | 16 | 2,274 | 8.7% |
| **Deletion, Cleanup, Recovery & Receipts** | 5 | 12 | 12 | 1,840 | 7.0% |
| **Accounts, Auth & Invitations** | 7 | 16 | 19 | 1,552 | 5.9% |
| **Email delivery** | 1 | 4 | 5 | 983 | 3.8% |
| **Core wiring** (`schema`, `http`, `crons`, `config`, `uploadHttp`) | — | — | 5 | 795 | 3.0% |
| **Total** | **55** | **152 (+1 search)** | **133** | **~26,100** | **100%** |

**Core finding:** Two peripheral integrations (CSM Cal.com booking + HubSpot) account for **50.4% of backend code** and **20 of 55 tables**. Booking a 30-minute onboarding/support call on Cal.com is the single largest subsystem in the codebase — larger than Templates, Contracts, Approvals, Buyer Links, and Discussions combined.

### Target End State

| Metric | Current | Target | Reduction |
| --- | ---: | ---: | ---: |
| Convex tables | 55 | **33** | −40% |
| Secondary indexes (+ search) | 152 (+1) | **~72 (+1)** | −53% |
| Crons (`src/convex/crons.ts`) | 12 | **4** | −67% |
| Backend LOC (`src/convex/`) | ~26,100 | **~13,000–14,000** | −46–50% |
| Bespoke async/recovery engines | 9+ | **2** (`@convex-dev/workpool` + `cleanupJobs`) | −78% |
| Idempotency mechanisms | 7+ | **1** (`operationReceipts`) + domain-specific dedup | Unified |
| `_storage` orphan checks on delete | 5-table fanout + `fileSweeps` | **Direct `ctx.storage.delete`** via `pendingUploads` | −5 indexes, −5 queries/delete |

---

## 2. Why the Current Schema Needs a Ground-Up Rethink (Full Context)

Future agents reading this plan need to understand *why* each table is kept, merged, or deleted — especially where Convex's document-level reactivity, OCC, security boundaries, and transaction limits matter.

### 2.1 Five Systemic Problems in the Current Backend

#### Problem A: Formal distributed-proof machinery on low-stakes integrations
1. **CSM / Cal.com (`src/convex/csm*.ts` — 5 tables, 27 indexes, 23 files, 7,433 LOC):**
   - **What the user actually experiences:** Before template release, an admin books a 30-minute onboarding call with the founder via a custom Svelte slot picker (`CsmBooking.svelte`), sees a tiny `{ state: 'scheduled' | 'cancelled', start, end }` reminder bar in `WorkspaceShell.svelte`, and can rebook if cancelled. Post-release, admins can book fire-and-forget support calls from the Lifebuoy widget. Cal.com already handles availability, double-booking prevention, Google Meet links, calendar invites, and reschedule/cancel emails.
   - **What the backend currently runs:** Six separate lease/generation/watchdog state machines across `csmBookings.ts` (1,673 LOC), `csmSetupAppointments.ts` (1,142 LOC), `csmMeetingPreparation.ts` (763 LOC), `csmEvidence.ts` (592 LOC), `csmSetupReview.ts` (347 LOC), and `csmErasureGuards.ts` (260 LOC):
     - `csmMeetingPreparations` (5 indexes, 763 LOC) has **zero UI readers**; it only exists to patch Google Meet onto bookings after creation when Cal.com is configured with a 2-location split (`google-meet` + `attendeeDefined`). Configuring Google Meet as the single native location in Cal.com (which `csmCal.ts:245-248` already supports) eliminates the entire table and worker.
     - `csmWebhookEvidence` (7 indexes, 592 LOC) + `csmSetupChain.ts` (169 LOC) + `csmSetupReview.ts` (347 LOC) implement a SHA-256 content-addressed webhook inbox, 9-node bidirectional reschedule graph proofs, sticky overflow flags, and 30-minute cursored operator review sessions with literal-`true` attestations — instead of trusting HMAC-signed (`x-cal-signature-256`) Cal.com webhooks directly.
     - `csmErasedInitialGuards` (3 indexes, 260 LOC) permanently locks a company out of booking an onboarding call if an admin deletes their account during the ~1s `POST /v2/bookings` HTTP window, until an operator manually investigates `_scheduled_functions`.
     - **877 LOC of dead legacy migration code is still live:** `csmHistory.ts` (hardcoded `HISTORICAL_EVENT_ID = 2928313`, `CAL_LEGACY_METADATA_SECRET`), `csmHistoricalAppointments.ts`, `csmMaintenance.ts`, plus legacy schema fields (`format: 1`, `eventTypeId`, `lineage`, `priorLineage`, `reviewRequired`, `source: 'legacy'`, `legacyReference`, `bookingConfirmation`, `successorHint`, `historicalReference`, `RECOVERY_HINT`, `phase: 'legacyUncertain'`) and 3 uncalled endpoints (`csmBookings.recoverWebhook`, `csmSetupAppointments.legacyWebhook`, `csmSetupAppointments.notify`).
2. **HubSpot (`src/convex/hubspot*.ts` — 15 tables, 37 indexes, 25 files, 5,710 LOC):**
   - `hubspotJournal` + `hubspotPortalLifecycle` (`hubspotJournal.ts`, 437 LOC, 5-min cron): depends on HubSpot's unconfigured, unverified `2026-09` Webhooks Journal API (`docs/hubspot.md:49,53`), gated behind `HUBSPOT_JOURNAL_ENABLED`, yet injects chronology checks into `hubspotOAuth.ts` and `hubspotUninstall.ts`.
   - `hubspotRemovals` ↔ `hubspotAccountRemovals` (`hubspotUninstall.ts`): circular 1:1 split with two separate recovery loops (`progress` + `recoverProvider`) and two `recovery.sweep` probes solely so a provider `DELETE` lock can survive if an admin uninstalls HubSpot *and* deletes the entire company inside the same 25s HTTP window. Making `companyId`/`connectionId`/`actorId` optional on a single `hubspotRemovals` table handles the exact same detach edge case in place.
   - `hubspotExportDeliveries` (`hubspotExportDeliveries.ts`): 1:1 shadow of `kind: 'downloaded'` rows in `hubspotEvents`. Its `remoteFileId` literally duplicates `hubspotEvents.fileId` (written in the same transaction in `hubspotDelivery.ts:384-392`), and `contractCleanup.ts:212-216` already queries `hubspotEvents.by_attemptId` right next to it.
   - `hubspotLinkBlocks`: tombstones `(contractId, generation)` pairs to pause events on unlinked/relinked deals. On live contracts, `hubspotDeliveryPolicy.ts:44-49` already verifies `sameDestination(current.hubspot, event) && current.hubspot.availability === 'available'`. On deleted contracts, `contractCleanup.ts:244-253` **deletes `hubspotLinkBlocks` anyway** (contradicting `docs/hubspot.md:17`).
   - `hubspotConnections.status` (`hubspotConnections.ts:51-67`) executes **7 DB queries** across `hubspotConnections`, `hubspotQuoteInstallations`, `hubspotLifecycles`, `hubspotRemovals`, and `hubspotAccountRemovals` just to render one integration's status, and `hubspotOAuth.ts:132-151` fences one callback across 3 separate version counters (`credentials.generation`, `lifecycles.version`, `quoteInstallations.epoch`).

#### Problem B: 1:1 sidecar table explosion
Splitting a 1:1 sidecar is only justified in Convex when a hot or secret write would otherwise invalidate reactive subscriptions (or expose secrets) on a broadly read parent document. This pattern was over-applied to write-once or onboarding-only fields:
- `company` (singular, while every other entity table is plural) → split into `companySetupState` (4–5 onboarding writes when there are zero contracts; `colleaguesInvitedAt` written once ever) and `hubspotLifecycles` (4 write-rarely fields: `version`, `removalId?`, legacy `removedAt`).
- `hubspotConnections` → split from `hubspotQuoteInstallations` (1:1 add-on flag on the exact same OAuth connection and scopes).
- `memberships` → split into `membershipSetupState` (**one** write-once timestamp, `setupCompletedAt`, adding an extra DB read on `homeBootstrap` and 5 deletion hooks) and `membershipUiPreferences` (one boolean).
- `profiles` → `profileUiPreferences` (two booleans) is **always** read together with `membershipUiPreferences` in `accounts.readUiPreferences` (`accounts.ts:100-109`), despite `profiles` ↔ `memberships` being strictly 1:1 (`schema.ts:176`).
- `savedContracts` → split into `contractHubspotAssociations` (provides **zero** OCC/reactivity isolation because `contractState.ts:20-40` unconditionally joins it on every read and `patchContract` patches `savedContracts.metadataRevision` on every association change!) and `contractDirectory` (a full 1:1 shadow table duplicating fields from 4 tables: `savedContracts`, `contractHubspotAssociations`, `discussionThreads`, `buyerLinks`, plus a dedicated `buyerLinkCreatorId` index solely for one onboarding hint in `accounts.ts:166`).
- `templateSources` → split from `templateSourceCertificates` solely because setup-only DOCX `issues[]` diagnostics sit on `templateSources`.

#### Problem C: Nine divergent async worker, outbox, and recovery engines
`@convex-dev/workpool` is mounted in `src/convex/convex.config.ts:37`, yet:
- `hubspotEvents` (`hubspotDelivery.ts`) uses Workpool + `onComplete` + custom `wake`/`duePage`/`pump` + 5m lease + 4 recovery probes.
- `hubspotQuotePushes` (`hubspotQuotes.ts`) uses Workpool **without** `onComplete`, polling `pool.status(ctx, row.workId)` inside a copy-pasted `wake`/`duePage`/`pump` + 3 recovery probes + separate 15m expiry cron + a dedicated `by_providerFailure_expiresAt` index solely to clear a ~200-byte diagnostic object.
- `emailDeliveries` (`emailDeliveries.ts`, 585 LOC) does not use Workpool at all — it merges two incompatible execution models (`scheduled` for contract emails vs `inline` for invitations) into one union, manages per-row `sendJobId`/`recoveryJobId`, mirrors delivery status onto `companyInvitations.deliveryStatus` via `invitationDeliverySummary.ts` (with an unused `by_companyId_and_deliveryStatus` index), and `companyInvitations` schedules a **per-invitation `expiryJobId`** solely to flip `expired: true`.
- `csm*` (5 tables), `hubspotRemovals` + `hubspotAccountRemovals`, and `contractBuyerRefreshes` each run bespoke `ctx.scheduler` + lease/watchdog loops.
- `recovery.ts` has **two separate entrypoints**: `recovery.sweep` (10m cron in `crons.ts:5` for CSM + HubSpot) vs `recovery.resume` (invoked indirectly by the 15m `clerk.reconcile` action in `clerk.ts:139` for deletions + `emailDeliveries`).

#### Problem D: Redundant idempotency, broken rate-limiter shadow tables, and 5-table `_storage` fanout
1. **7+ idempotency mechanisms:**
   - `operationReceipts` (flat 24h TTL, input-verified).
   - `playbookItemCreationReceipts` (separate permanent table using a different key format `auth.scopedOperation` and a different UUID regex, creation-only).
   - `playbookItems.lastOperation` (no input verification).
   - `playbookItemRevisions.lastOperation` & `renderKey` (**dead redundancy** — written on every revision in `playbookItemRevisions.ts:68-69`, stripped by `historicalRevision()`, and overwritten by `head` in `hydrateHead()`).
   - `savedContracts.lastOperation` (written alongside `operationReceipts`, never read by backend replay logic; `.callerId` is **never read anywhere in the repo**).
   - Plus `buyerActivityReceipts`, `csmBookingAttempts`, `wordExports.by_key`, `hubspotEvents.by_key`.
   - `operationReceipts.ts` also mixes in `actorOf` and WebCrypto `sha256` while other files use `@noble/hashes/sha2.js`.
2. **Rate-limiter shadow tables (`buyerActivityQuotaKeys`, `discussionQuotaKeys` — 2 tables, 8 indexes, 1 daily cron):**
   - Exist solely to call `limiter.reset(...)` on `@convex-dev/rate-limiter` buckets that **refill in 60 seconds and contain zero PII**.
   - **Active OCC anti-pattern:** `buyerActivityQuota.ts:19-22` configures `shards: 8` on `activityCompany` and `discussionCompany` to prevent OCC contention, then lines 69–72 & 102–108 read/replace a **single unsharded row** per company in the shadow table on hot writes, defeating the sharding. Also carries dead `linkId` field and dead `prepareDiscussionQuota().work` return property.
3. **5-table `_storage` ownership fanout + `fileSweeps` (`storageOwnership.ts`):**
   - Every `deleteUnownedFile()` call executes **5 parallel indexed queries** across `templateSources.by_originalFileId`, `profiles.by_avatarId`, `company.by_avatarId`, `wordExports.by_fileId`, and `hubspotQuotePushes.by_fileId`, plus a daily `_storage` table scan tracked in `fileSweeps`.
   - Reason: `avatars.ts` uses client-side `generateUploadUrl` + arbitrary client-supplied `avatarId` in `commitAvatar`, and actions need to guard against commit-timeout races.
4. **Template/Playbook drift:**
   - 4 copies of the exact same SHA-256 template `fingerprint` (`company`, `templateSources`, `templateSourceCertificates`, `templateVersions`).
   - `playbookItems.format: v.literal(1)` (dead cutover field), optional `currentRevisionId` (only optional because `createAuthoringItem` inserts a dummy `ArrayBuffer(0)` head to grab `_creationTime`, then inserts the revision, then replaces the head), frozen→mutable fork in `playbookItems.ts:242-255` inserting a clone then immediately `ctx.db.replace`-ing it in the same transaction, and fragile JSON-punctuation byte-delta arithmetic on `templateVersions` (`templates.ts:413-438`, `operator.ts:310-382`).

#### Problem E: Deletion architecture driving schema pollution
- Deletion state is duplicated across **5 places**: `company.deletion` (mirrored in lockstep with `companyDeletions` in 4 mutations), `companyDeletions`, `profiles.deletedAt`, `deletedUsers`, and `contractCleanups` (which has a dead `waitingDueAt` field).
- `companyDeletion.ts` manually enumerates 14 hardcoded phases draining ~38 tables flatly by `companyId` (forcing `companyId` + `by_companyId` indexes onto deep leaf tables), while `contractCleanup.ts` independently re-implements draining the exact same contract-child tables in 7 phases.

---

## 3. Load-Bearing Convex Invariants to Preserve (Do NOT Break These)

Every item below was verified against the live codebase, Convex guidelines (`src/convex/_generated/ai/guidelines.md`), and performance test suite (`tests/vitest.perf.config.ts`). Any agent executing this plan **must** respect all 10 invariants:

1. **Keep `contractCounters` separate from `contracts` and `buyerLinks`, and never delete it on zero discussions (Document-Level Reactivity).**
   - Convex invalidates reactive subscriptions at the **document level**, not field level.
   - `buyerLinks` is read by `buyerLinks.currentState`, `pageContext`, `discussions.list`, `contracts.state`, `contracts.batchState`, and `contracts.routeBootstrap`. `contracts` (absorbing `contractDirectory`) is read by `contracts.state`, `contracts.home`, `contracts.browse`, and `accounts.homeBootstrap`.
   - Neither `buyerActivityCounters` (`nextVisitorNumber`) nor `discussionCapacity` (`threads`, `messages`, `bytes`) is read by *any* reactive query, yet both are written on every new visitor open or every comment/reply/edit/delete/drain.
   - **Rule:** Merge them into one write-only `contractCounters` sidecar (never put them on `contracts` or `buyerLinks`). **Critical:** Unlike `discussionCapacity.ts:38-39` today, do **not** delete the `contractCounters` row when `discussionThreads === 0 && discussionMessages === 0` — patch discussion counters to `0` so `nextVisitorNumber` is preserved until contract/company deletion.
2. **Keep `buyerLinks.currentView` self-contained (Buyer/Seller Reactivity Isolation).**
   - Public buyer tabs (`buyerLinks.currentState`) read `buyerLinks` + `companies.name` — they **never** read `contracts`.
   - If `buyerLinks.currentState` read `contracts` directly for `title`, `buyerName`, or `templateVersionId`, then every private seller draft edit, approval request/decision, quote push, or unread-comment toggle on `contracts` would invalidate every open buyer tab.
   - **Rule:** Keep `buyerLinks.currentView` storing `{ templateVersionId, title, buyerName, buyerRefreshable, concessions, contentRevision, displayIdentity }`.
3. **Never read `Date.now()` inside Convex reactive queries (`invitations` expiry).**
   - Per `guidelines.md:90`, reading wall-clock time in a query freezes the evaluated timestamp and never reactively invalidates.
   - **Rule:** Replace `companyInvitations.expired: boolean` + per-row `expiryJobId` with `status: 'pending' | 'accepted' | 'revoked' | 'expired'`, sweep expired rows in the 15m `maintenance.expireEphemeral` cron via `by_status_and_expiresAt`, return `expiresAt` from `invitations.inbox` so clients filter with their display clock (matching `buyerActivity.recent`), and enforce `expiresAt <= Date.now()` inside `invitations.accept`.
4. **Move `avatars` off `generateUploadUrl` BEFORE removing `storageOwnership.ts` / reverse `_storage` indexes (Security & Orphan Invariant).**
   - Today `avatars.commitAvatar` accepts an arbitrary client-supplied `avatarId: v.id('_storage')`. Without `fileOwned()` checking all 5 tables, a malicious user could claim another user's/company's `avatarId` and then replace their own avatar — causing direct `ctx.storage.delete(oldAvatarId)` to delete the victim's file. Aborted browser uploads to `generateUploadUrl` also never create a `pendingUploads` row and would leak permanently.
   - **Rule:** Convert avatar uploads (≤ 2 MiB) to an authenticated `httpAction` (`POST` + `OPTIONS` CORS routes in `http.ts`, Clerk JWT in `settings/+page.svelte`) that validates auth/MIME/size and calls `ctx.storage.store(blob)` server-side. Register all 4 server-side `storage.store()` sites (`avatars`, `templateSetup`, `wordExportGeneration`, `hubspotQuoteActions`) in `pendingUploads`, atomically delete the `pendingUploads` row inside the adopting commit mutation, and explicitly consume + `ctx.storage.delete(args.fileId)` on replay/dedup paths where a newly stored blob is not adopted (`templateSetup.prepare`, `contractExports.commit`, `hubspotQuotes.commit`). In action `catch` blocks (commit-timeout race), `pendingUploads.discard({ fileId })` deletes the blob *only* if the `pendingUploads` row still exists. *(Note: the sub-millisecond crash window between `storage.store()` and `pendingUploads.register` is an explicit, negligible tradeoff for dropping `fileSweeps` + 5 reverse indexes.)*
5. **Keep `hubspotConnections` ephemeral per installation (Unique `connectionId` Fencing).**
   - `hubspotUninstall.ts:38-42` queries `hubspotRemovals.withIndex('by_connectionId').unique()`, and `contractPolicy.ts`, `hubspotDeals.ts`, `hubspotDeliveryPolicy.ts`, and `hubspotQuotes.ts` rely on `link.connectionId === connection._id` to distinguish installations. Reusing one persistent `hubspotConnections` row across uninstall/reinstall would break second uninstalls and silently re-activate stale contracts from a prior installation.
   - **Rule:** Keep `hubspotConnections` deleted on uninstall (so `_id` stays unique per installation), absorb `hubspotQuoteInstallations` (`quotes?`) onto `hubspotConnections`, and move the 2 write-rarely lifecycle fields (`hubspotVersion`, `hubspotRemovalId?`) onto `companies`.
6. **Keep invitations out of `emailDeliveries` & mount a dedicated `emailPool` (Token Security, Sync UX, Pool Isolation).**
   - `invitationEmail.ts:34-57` generates a 32-byte raw invite token in memory, stores only `sha256(token)` in `tokenHash`, sends inline, and returns synchronous per-email `InvitationDelivery[]` errors to `team/+page.svelte`. Putting invitations onto Workpool would either persist plaintext secret tokens in Workpool args or break synchronous UI errors.
   - **Rule:** Decouple invitations from `emailDeliveries` completely (send inline; update `invitations.deliveryStatus` + `companies.setup.colleaguesInvitedAt` directly; let the 15m cron flip stuck `deliveryStatus === 'sending'` > 5m to `'failed'`). Keep `emailDeliveries` 100% contract-only (approval + decision emails) on a dedicated `emailPool` in `convex.config.ts` (separate from `hubspotPool` so HubSpot backlogs never starve approval emails). Keep `retry: false` on both Workpools so HubSpot `429 Retry-After` and never-auto-retry-after-POST `uncertain` semantics remain intact, and keep lease waits during uninstall/deletion since `pool.cancel` cannot abort a running action.
7. **Handle Cal.com v2 reschedule/cancel webhook semantics & concurrent admin locking in `csmBookings`.**
   - On `BOOKING_RESCHEDULED`, Cal.com v2 emits a **new** `payload.uid` with the old UID in `payload.rescheduleUid`, and then emits `BOOKING_CANCELLED` for the **old** UID (which may still carry `metadata.dinuBookingId`).
   - **Rule:** Match `BOOKING_RESCHEDULED` via `by_calUid(payload.rescheduleUid)` (as well as `metadata.dinuBookingId`); on `BOOKING_CANCELLED`, **ignore** the webhook whenever `row.calUid && row.calUid !== payload.uid`. Include `by_profileId` on `csmBookings` for `accountDeletion.ts`, and enforce at most one active (`submitting | scheduled`) setup booking per company in `csmBookings.book`.
8. **Preserve write-time 16 MiB read-envelope accounting on `templateVersions`.**
   - `ctx.meta.getTransactionMetrics()` only measures the *current* mutation (`saveTemplateItem` reads 1 item, not 4,000), so it cannot by itself guarantee that future full-version reads (`routeContent`, `downloadSnapshot`) fit under Convex's 16 MiB read limit. Also `buyerLinks.downloadSnapshot` (`buyerLinks.ts:553`) checks `readBytes > 12_000_000` to return `{ kind: 'too-large' }` cleanly, and 6 client files (`templateValidators.ts`, `templates.ts`, `content-wire.ts`, `immutable-source-storage.ts`, `saved-startup.ts`, `buyer/startup.ts`) currently include `snapshotBytes` in IndexedDB exact-match keys.
   - **Rule:** Replace the 4 fragile JSON-comma byte-delta counters (`snapshotBytes`, `contentReadBytes`, `headReadBytes`, `structureResultBytes`) with **one simple `revisionBytes` sum** (`+= documentBytes(nextRevision) - documentBytes(prevRevision)` — zero JSON-punctuation arithmetic) so full-version read capacity (`templateSource.chunkReadBytes + revisionBytes`) stays exact for `authoringReadCapacity` and `downloadSnapshot`, and explicitly update the 6 client/wire files to drop `snapshotBytes` from cache keys (keying on `versionId` + `fingerprint` instead).
9. **Never orphan `wordExports` or in-flight contract cleanups during company deletion.**
   - `wordExports` rows with pending HubSpot attachment uploads survive individual contract deletion (`contractCleanup.ts:217-228`), and `contracts.remove` deletes `contracts` immediately while `cleanupJobs(kind: 'contract')` drains children asynchronously.
   - **Rule:** Keep `by_companyId` on `wordExports` (same as `hubspotEvents` and `hubspotQuotePushes`), and require company deletion to drain all in-flight `cleanupJobs(kind: 'contract', companyId)` via the shared contract-tree drainer *before* draining live `contracts`.
10. **Preserve reload-`openingId` lookup in buyer activity & `hubspotCredentials`/`currentTemplate`/`userPreferences` isolation.**
    - Reloaded buyer tabs send subsequent `active` and `clauses` requests with the reload's `openingId` UUID, which must map back to the parent visit (`buyerActivity.ts:138-194, 209-223`). Keep `buyerActivityOpenings` (using `visitorKey`, not `browserId`) and `buyerActivityReceipts` cleanly separated rather than overloading `buyerActivityReceipts` with a leaky union.
    - Keep `hubspotCredentials` separate from `hubspotConnections`, `currentTemplate` separate from `companies`, and `userPreferences` separate from `profiles`/`memberships`.

---

## 4. Complete Table-by-Table Disposition (All 55 Current Tables → 33 Target Tables)

### Domain 1: Identity & Workspace (8 → 5 tables)
| Current Table | Action | Target Table & Notes |
| --- | --- | --- |
| `profiles` | Keep | **`profiles`** — drop `by_avatarId` (owned via `pendingUploads`). |
| `company` | Rename + Absorb | **`companies`** — plural name; absorb `companySetupState` as `setup?: { pendingTemplateSourceId?, colleaguesInvitedAt?, setupBookingId?, intake? }`; absorb `hubspotLifecycles` as `hubspot?: { version, removalId? }`; store pre-Clerk deletion hold (`executionId`, `requestedAt`, `inFlight`, `issuer`, `clerkId`, `status`) directly on `companies.deletion` (eliminating all 4 dual-write lockstep sites); drop `templateSourceFingerprint` and `by_avatarId`. |
| `companySetupState` | Merge → `companies` | Deleted. |
| `memberships` | Absorb | **`memberships`** — add `setupCompletedAt?: number`. |
| `membershipSetupState` | Merge → `memberships` | Deleted. |
| `profileUiPreferences` | Merge | **`userPreferences`** — keyed by `profileId`, stores `{ helpPreferences, supportWidgetCollapsed }`. *(Note: `supportWidgetCollapsed` now persists per profile across company leave/remove; update tests expecting reset.)* |
| `membershipUiPreferences` | Merge → `userPreferences` | Deleted. |
| `companyInvitations` | Rename + Simplify | **`invitations`** — `status: 'pending' \| 'accepted' \| 'revoked' \| 'expired'`; drop `expired: boolean`, per-row `expiryJobId`, unused `by_companyId_and_deliveryStatus`, and `emailDeliveries` coupling (`deliveryId`). 15m cron sweeps expired rows via `by_status_and_expiresAt` and flips stuck `deliveryStatus === 'sending'` (>5m) to `'failed'`. |

### Domain 2: Templates & Playbook (9 → 7 tables)
| Current Table | Action | Target Table & Notes |
| --- | --- | --- |
| `templateSources` | Absorb + Simplify | **`templateSources`** — absorb `templateSourceCertificates` metadata (`validationChunkCount`, `validationDataBytes`, `validationReadBytes`); store setup-only `issues[]` only while `state === 'pending'` (cleared on activation); eagerly certified at upload/bootstrap; drop `by_originalFileId`. |
| `templateSourceCertificates` | Merge → `templateSources` | Deleted (also deletes `authoringValidation.certify` scheduled job & `ready: boolean` gate). |
| `templateSourceChunks` | Keep | **`templateSourceChunks`** — unchanged (index `by_templateSourceId_and_order`). |
| `templateSourceValidationChunks` | Keep | **`templateSourceValidationChunks`** — unchanged (index `by_templateSourceId_and_order`; drop redundant `chunkIds[]`). |
| `playbookItems` | Simplify | **`playbookItems`** — required `currentRevisionId`, explicit `createdAt` (eliminates dummy `ArrayBuffer(0)` insert-then-replace), drop `format: 1`, keep `renderKey: operationId` (used by 8 frontend files), move replay to `operationReceipts`. |
| `playbookItemRevisions` | Simplify | **`playbookItemRevisions`** — drop dead `lastOperation` and `renderKey`. |
| `templateVersions` | Simplify | **`templateVersions`** — drop `validation: { format: 0\|1, fingerprint }`; replace 4 JSON-comma byte-delta counters with one exact `revisionBytes` sum (`documentBytes(revision)` delta) for 16 MiB read-envelope & `downloadSnapshot` guards; fix frozen→mutable insert-then-replace double write. |
| `currentTemplate` | Keep | **`currentTemplate`** — unchanged. |
| `playbookItemCreationReceipts` | Delete | Replaced by `operationReceipts` (stores `{ itemId }`; re-read `playbookItems` on replay so post-create edits/deletes still return `'conflict'`/`'missing'`; drop the 3 emptiness checks in `templates.ts`, `templateSetup.ts`, `operator.ts`). |

### Domain 3: Contracts, Buyer View & Discussions (12 → 7 tables)
| Current Table | Action | Target Table & Notes |
| --- | --- | --- |
| `savedContracts` | Rename + Absorb | **`contracts`** — absorb `contractDirectory` (`hasUnreadComment`, `buyerLinkToken?`, `search_title`, `by_companyId_and_hasUnreadComment_and_savedAt`, `by_companyId_and_creatorId`, using `_creationTime` instead of `createdAt`) + `contractHubspotAssociations` (`hubspot?: hubspotLink`, index `['companyId', 'hubspot.connectionId', 'hubspot.dealId']`). Replace `lastOperation` with `lastOperationId?: string`. |
| `contractDirectory` | Merge → `contracts` | Deleted (deletes `contractDirectory.ts` and all `writeDirectory*` sync hooks). |
| `contractHubspotAssociations` | Merge → `contracts` | Deleted. |
| `buyerActivityCounters` | Merge | **`contractCounters`** — 1:1 non-reactive write-only sidecar `{ contractId, nextVisitorNumber, discussionThreads, discussionMessages, discussionBytes }` indexed `by_contractId`. Patch discussion fields to `0` on empty — never delete until contract/company cleanup. |
| `discussionCapacity` | Merge → `contractCounters` | Deleted. |
| `buyerLinks` | Keep + Index tweak | **`buyerLinks`** — keep self-contained `currentView`; replace `by_companyId` with `by_companyId_and_creatorId` (serves `accounts.setupHints` `hasActiveLinkForCreator` without `contractDirectory.buyerLinkCreatorId`). |
| `buyerActivityOpenings` | Keep | **`buyerActivityOpenings`** — kept cleanly separated from `buyerActivityReceipts` (preserves reloaded-tab `(contractId, openingId) → visitId` lookup for `active` and `clauses` events; uses `visitorKey`; drops `by_companyId` once contract-tree drainer handles cascades). |
| `buyerActivityReceipts` | Keep | **`buyerActivityReceipts`** — unchanged clause-event idempotency & distinctness witness; drops `by_companyId`. |
| `buyerActivityQuotaKeys` | Delete | Deleted (restores 8-shard OCC isolation in `@convex-dev/rate-limiter`, drops daily cron & cleanup phase). |
| `discussionQuotaKeys` | Delete | Deleted (60s non-PII buckets in `@convex-dev/rate-limiter` need no shadow table). |
| `discussionThreads` | Keep | **`discussionThreads`** — drop `by_companyId` once contract-tree drainer cascades by `contractId`. |
| `discussionMessages` | Keep | **`discussionMessages`** — drop `by_companyId` once contract-tree drainer cascades by `contractId`. |

### Domain 4: Exports & Email (3 → 2 tables)
| Current Table | Action | Target Table & Notes |
| --- | --- | --- |
| `wordExports` | Keep | **`wordExports`** — drop `by_fileId` (owned via `pendingUploads`); **keep `by_companyId`** (rows with pending HubSpot uploads survive individual contract deletion). |
| `hubspotExportDeliveries` | Merge → `hubspotEvents` | Deleted. |
| `emailDeliveries` | Simplify | **`emailDeliveries`** — 100% contract-only (approval + decision emails), running on a dedicated `emailPool` (`@convex-dev/workpool`, `retry: false`, `onComplete`). Drops `inline` execution, `invitationEmailEvent`, `sendJobId`, `recoveryJobId`, `emailDeliveries.resume`/`resumeOne`; approval `uncertain` 10m cooldown enforced via stored `retryAt` on `restartDelivery` & displayed client-side. |

### Domain 5: Integrations — HubSpot & CSM (18 → 8 tables)
*(Note: `contractHubspotAssociations` and `hubspotExportDeliveries` are counted in Domains 3 & 4 above, accounting for all 20 integration tables.)*
| Current Table | Action | Target Table & Notes |
| --- | --- | --- |
| `hubspotConnections` | Ephemeral + Absorb | **`hubspotConnections`** — stays ephemeral per installation (deleted on uninstall so `_id` remains unique per install); absorbs `hubspotQuoteInstallations` as `quotes?: { enabled, installedAt, installerId }`. |
| `hubspotLifecycles` | Merge → `companies` | Deleted (moves `{ version, removalId? }` onto `companies.hubspot`; drops legacy `removedAt` path in `hubspotDeals.ts:127-128`). |
| `hubspotQuoteInstallations` | Merge → `hubspotConnections` | Deleted. |
| `hubspotCredentials` | Keep | **`hubspotCredentials`** — secret & 30m refresh-lease isolation. |
| `hubspotOAuthStates` | Keep | **`hubspotOAuthStates`** — 10m CSRF/callback states; single `version` fence. |
| `hubspotRemovals` | Absorb | **`hubspotRemovals`** — merges local drain + provider DELETE state; `companyId`/`connectionId`/`actorId` optional so `companyDeletion` can detach in place. |
| `hubspotAccountRemovals` | Merge → `hubspotRemovals` | Deleted. |
| `hubspotEvents` | Absorb + Unify | **`hubspotEvents`** — add `attachmentUntil?: number` for `kind: 'downloaded'` (reuse `fileId`); fold `wordExports.expiresAt` shortening (30d → 1h) into `hubspotUninstall` `phase: 'events'` and `hubspotDelivery.settle`; unified `hubspotPool` `onComplete` runner (`retry: false`). |
| `hubspotQuotePushes` | Simplify + Unify | **`hubspotQuotePushes`** — share unified `hubspotPool` `onComplete` runner (`retry: false`) with `hubspotEvents`; drop `pool.status` polling, `by_fileId`, and `by_providerFailure_expiresAt`. |
| `hubspotLinkBlocks` | Delete | Deleted (redundant on live contracts; already deleted on contract removal). |
| `hubspotJournal` | Delete | Deleted (unactivated `2026-09` API + 5m cron + 437 LOC). |
| `hubspotPortalLifecycle` | Delete | Deleted (only populated by `hubspotJournal`). |
| `contractBuyerRefreshes` | Trim | **`contractBuyerRefreshes`** — keep for reactivity isolation, trimmed to `{ contractId, connectionVersion, generation, attempt, leaseUntil, dueAt, suppressed }` (`connectionVersion` ensures reconnecting with `crm.objects.companies.read` un-suppresses `suppressed: true`; drops `by_companyId` & 5 duplicate destination fields). |
| `csmBookingAttempts` | Replace | **`csmBookings`** — single table for setup & support bookings (`companyId`, `profileId`, `mode`, `operationId`, `calUid?`, `start`, `end?`, `timeZone`, `status: 'submitting' \| 'scheduled' \| 'cancelled' \| 'failed'`, `error?`, `updatedAt`), **4 indexes** (`by_companyId_and_mode`, `by_calUid`, `by_operationId`, `by_profileId`). |
| `csmSetupAppointments` | Merge → `csmBookings` | Deleted. |
| `csmWebhookEvidence` | Delete | Deleted (trust HMAC-verified `/cal/webhook` directly with reschedule/cancel UID guards). |
| `csmMeetingPreparations` | Delete | Deleted (use single native Google Meet location in Cal.com). |
| `csmErasedInitialGuards` | Delete | Deleted. |

### Domain 6: Platform & Lifecycle (5 → 4 tables)
| Current Table | Action | Target Table & Notes |
| --- | --- | --- |
| `operationReceipts` | Keep + Expand | **`operationReceipts`** — single unified 24h idempotency fence across contracts, approvals, buyer links, discussions, HubSpot, and Playbook mutations. |
| `fileSweeps` | Replace | **`pendingUploads`** — `{ fileId: Id<'_storage'>, expiresAt: number }`, indexed `by_fileId` and `by_expiresAt`. Replaces `fileSweeps`, 5-table `fileOwned()` fanout, and all 5 reverse `_storage` indexes. |
| `contractCleanups` | Unify | **`cleanupJobs`** — unified bounded-drain queue (`kind: 'contract' \| 'company' \| 'account'`, target ID, `companyId?`, `phase`, `cursor?`, `generation`, `jobId?`) using **one shared contract-tree drainer**. Indexed `by_companyId_and_kind` so company deletion drains all in-flight contract cleanups before live contracts. |
| `companyDeletions` | Split → `companies.deletion` + `cleanupJobs` + Tombstone | Pre-Clerk hold (`status: 'deleting'`, `executionId`, `requestedAt`, `inFlight`, `issuer`, `clerkId`) lives directly on `companies.deletion`; active drain moves to `cleanupJobs(kind: 'company')` once Clerk confirms; permanent post-deletion fence moves to `deletionTombstones`. |
| `deletedUsers` | Split → `cleanupJobs` + Tombstone | Active drain moves to `cleanupJobs(kind: 'account')`; permanent Clerk fence + `recoveryCompanyId?` moves to **`deletionTombstones`** (`kind: 'user' \| 'company'`, `key`, `deletedAt`, `recoveryCompanyId?`). |

**Total check:**
- Current: `8 + 9 + 12 + 3 + 18 + 5 = 55 tables`
- Target: `5 + 7 + 7 + 2 + 8 + 4 = 33 tables`

---

## 5. Known Frontend, SSR, Scripts & Test Blast Radius

Audited across the full repository (including `api as backend` aliases and `v.id(...)` validators):

- **CSM frontend callers (9 files):**
  - `api.csm*` (5 files): `src/lib/csm/components/CsmBooking.svelte`, `csm-owner.svelte.ts`, `csm-availability.ts`, `src/lib/onboarding/OnboardingFlow.svelte`, `src/lib/csm/state/setup-call.svelte.ts` (delete revisit polling).
  - Setup-call / replacement UI shapes (4 files): `src/lib/csm/booking.ts`, `src/lib/templates/components/TemplateSetup.svelte` (`replacement` / `admission` props), `src/lib/csm/components/CsmSetupCallBar.svelte`, `src/lib/workspace/WorkspaceShell.svelte` / `WorkspaceSkeleton.svelte`.
- **HubSpot frontend/SSR callers (8 files):** `WorkspaceScope.svelte`, `hubspot-deals.svelte.ts`, `ContractCreation.svelte`, `HubSpotRelink.svelte`, `RepWorkspace.svelte`, `HubSpotUninstall.svelte`, `BuyerShell.svelte`, plus SSR OAuth routes `src/routes/api/hubspot/{install,callback}/+server.ts`.
- **Avatar upload caller (1 file):** `src/routes/(workspace)/settings/+page.svelte:44-56` (switch from `generateUploadUrl` + `commitAvatar` to authenticated `POST` to `${convexSite}/avatars/upload` with Clerk bearer token).
- **Client `snapshotBytes` cache-key callers (6 files):** `src/convex/templates/lib/validators.ts:14`, `src/convex/templates/templates.ts:589`, `src/lib/document/source/content-wire.ts:30`, `src/lib/data/immutable-source-storage.ts:105-126`, `src/lib/data/startup/saved.ts:73`, `src/lib/buyer/startup.ts:54`.
- **Invitation inbox UI (1 file):** `src/lib/onboarding/JoinCompanyStep.svelte` (filter `invitations.inbox` results with display clock using returned `expiresAt`).
- **Table rename churn outside `src/convex/`:**
  - `company` → `companies`: **6 files** (13 `Id<'company'>` refs: `snapshot-cache.ts`, `playbook/structure.ts`, `editors.svelte.ts`, `visible-contracts.svelte.ts`, `DeleteAccountModal.svelte`, `template-authoring-session.svelte.ts`).
  - `savedContracts` → `contracts`: **20 files** (33 `Id<'savedContracts'>` refs + 1 `v.id('savedContracts')` in `src/lib/discussions/validators.ts`).
  - `companyInvitations` → `invitations`: **1 `Id<>` ref** (`JoinCompanyStep.svelte`) + **5 API callers** (`InvitationLink.svelte`, `JoinCompanyStep.svelte`, `OnboardingFlow.svelte`, `workspace-lists.svelte.ts`, `src/routes/(workspace)/team/+page.svelte`).
- **Scripts coupling:** Only **`scripts/seed/reconcile-production-seed.mjs`** directly references table names (`profiles`, `company`, `memberships`, `playbookItems`, `templateVersions`) and `internal.templates.authoringValidation.certify`. (`seed-convex.mjs`, `audit-convex.mjs`, `company-convex.mjs`, `operator-types.ts` only call `platform/operator:bootstrap` / `platform/operator:readSeed`.)
- **Performance tests (`tests/vitest.perf.config.ts` — 7 files):**
  - `tests/backend/contracts/creation.test.ts` — proxies `ctx.db` and asserts `rootWrites: 1`, `directoryWrites: 1`, `writes: 2`, `content: 0`; calls `internal.templates.authoringValidation.certify`.
  - `tests/backend/contracts/saving.test.ts` — proxies `ctx.db` and asserts `snapshotItems === selected.length`, `snapshotBlocks: 0`, `rootWrites: 1`, `directoryWrites: 1`, `receiptWrites: 1`, `CompiledDocument` not called (and all 0 on no-op/replay).
  - `tests/backend/accounts/startup.test.ts` — asserts `accounts.viewer` excludes `hasCreatedContract`/`colleaguesInvited`; `homeBootstrap` shape; `profiles.initialize` called once.
  - `tests/backend/csm/provider.test.ts` — asserts parallel availability fetch, 0 provider calls when gated, 1 POST on book, GET reconciliation on timeout (drop Meet PATCH assertion once `csmMeetingPreparations` is deleted).
  - `tests/client/{caching,scheduling,csm-availability}.test.ts` — client-side caching/scheduler assertions.

---

## 6. Phased Execution Plan

Phases are ordered from largest isolated complexity outward so later cross-cutting phases (table renames, unified deletion spine) operate on an already-clean codebase. Each phase should leave `npm run check` passing.

### Phase 1: Collapse CSM / Cal.com (5 tables → 1, −~7,000 LOC)
*Ops prerequisite: configure Google Meet as the single native location on the Cal.com event type.*
1. Replace `csmBookingAttempts`, `csmSetupAppointments`, `csmWebhookEvidence`, `csmMeetingPreparations`, `csmErasedInitialGuards` in `schema.ts` with `csmBookings` (**4 indexes:** `by_companyId_and_mode`, `by_calUid`, `by_operationId`, `by_profileId`).
2. Delete obsolete `csm*.ts` modules (`csmHistory.ts`, `csmHistoricalAppointments.ts`, `csmMaintenance.ts`, `csmMeetingPreparation.ts`, `csmMeetingValidators.ts`, `csmEvidence.ts`, `csmEvidenceValidators.ts`, `csmErasureGuards.ts`, `csmErasureGuardValidators.ts`, `csmSetupAppointments.ts`, `csmSetupChain.ts`, `csmSetupLifecycle.ts`, `csmSetupReview.ts`, `csmSetupState.ts`, `csmSetupValidators.ts`, `csmReplacements.ts`, `csmAttemptState.ts`, `csmRecoveryPolicy.ts`, `csmProviderFailures.ts`, `csmIdentity.ts`) and remove `CAL_LEGACY_METADATA_SECRET` from `convex.config.ts`.
3. Implement clean `csmBookings.ts`, `csmCal.ts`, `csmValidators.ts`:
   - `availability` & `onboardingAvailability`: keep parallel Cal.com slot fetching.
   - `book`: idempotent on `operationId`; for `mode === 'setup'`, enforce at most one active (`submitting | scheduled`) setup booking per company (serializing concurrent admins); insert `submitting` row, call `POST /v2/bookings` with `metadata: { dinuBookingId }`, patch to `scheduled` (binding company setup booking pointer) or `failed` (with a single GET reconciliation fallback if the HTTP call times out). Rebooking after cancellation replaces the company's setup booking pointer directly.
   - `/cal/webhook` (`http.ts`): verify `x-cal-signature-256`; on `BOOKING_RESCHEDULED` match `by_calUid(payload.rescheduleUid)` or `metadata.dinuBookingId` and update `calUid`/`start`/`end`/`status = 'scheduled'`; on `BOOKING_CANCELLED` **ignore if `row.calUid && row.calUid !== payload.uid`** (prevents old-UID cancel from cancelling a rescheduled booking).
4. Update the 9 frontend CSM/setup files (`CsmBooking.svelte`, `csm-owner.svelte.ts`, `csm-availability.ts`, `OnboardingFlow.svelte`, `csm-booking.ts`, `TemplateSetup.svelte`, `CsmSetupCallBar.svelte`, `WorkspaceShell.svelte`, `WorkspaceSkeleton.svelte`), `accounts.viewer`, `templateSetup.status`, `operator.inspectPendingTemplate`, and remove `csm-setup-call.svelte.ts` revisit polling.
5. Remove the 5 CSM probes from `recovery.ts`, `csmEvidence.cleanup` from `crons.ts`, and deleted CSM table drains from `accountDeletion.ts` & `companyDeletion.ts` (replacing with `csmBookings.by_profileId` / `by_companyId_and_mode`).

### Phase 2: Consolidate HubSpot, Decouple Invitations & Unify Workpool Delivery
1. **HubSpot schema collapse (leaving `contractHubspotAssociations` for Phase 5):**
   - Keep `hubspotConnections` ephemeral per installation (deleted on uninstall so `_id` remains unique); fold `hubspotQuoteInstallations` into `hubspotConnections.quotes?`; move `hubspotLifecycles` (`{ version, removalId? }`) onto `company.hubspot` (renamed to `companies.hubspot` in Phase 5). Simplify `hubspotConnections.status` (7 queries → 2–3), simplify `hubspotOAuth.ts` (3 version fences → 1), and drop legacy `removedAt` in `hubspotDeals.ts`.
   - Merge `hubspotAccountRemovals` into `hubspotRemovals` with optional `companyId`/`connectionId`/`actorId` (detach in place during company erasure). Collapse the two uninstall recovery loops into one.
   - Fold `hubspotExportDeliveries.attachmentUntil` into `hubspotEvents` (reuse `fileId`); fold `wordExports.expiresAt` shortening (30d → 1h) into `hubspotUninstall` `phase: 'events'` (for `kind === 'downloaded'`) and `hubspotDelivery.settle`; delete `hubspotExportDeliveries.ts`, `hubspotExportDeliveryValidators.ts`, and uninstall `phase: 'exportDeliveries'`.
   - Delete `hubspotLinkBlocks`, `hubspotJournal`, `hubspotPortalLifecycle`, `hubspotJournal.ts`, the 5m journal cron, and `HUBSPOT_JOURNAL_ENABLED` / chronology hooks in OAuth & uninstall.
   - Trim `contractBuyerRefreshes` to `{ contractId, connectionVersion, generation, attempt, leaseUntil, dueAt, suppressed }` (where `connectionVersion` un-suppresses contracts after a scope-upgrade reconnect).
2. **Unified Workpool delivery & pool isolation:**
   - Mount a dedicated `emailPool` alongside `hubspotPool` in `convex.config.ts` (prevents HubSpot backlogs from starving approval emails). Keep `retry: false` on both pools to preserve `429 Retry-After` and never-auto-retry-after-POST `uncertain` rules, and retain running-lease checks on cancel/delete.
   - Standardize `hubspotEvents` and `hubspotQuotePushes` onto one shared `hubspotPool` `onComplete` runner (removing `pool.status` polling in `hubspotQuotes.ts` and `by_providerFailure_expiresAt`).
   - Move `emailDeliveries` (contract approval & decision emails only) onto `emailPool` with `onComplete` (dropping `inline` execution, `invitationEmailEvent`, `sendJobId`, `recoveryJobId`, `emailDeliveries.resume`/`resumeOne`; enforce the 10m `uncertain` approval retry cooldown via `retryAt` on `restartDelivery` + client display).
3. **Decouple & simplify `companyInvitations`:**
   - Remove invitations from `emailDeliveries` completely: keep inline sending with raw token strictly in memory and synchronous `InvitationDelivery[]` return; update `deliveryStatus` and `colleaguesInvitedAt` directly (delete `invitationDeliverySummary.ts`).
   - Replace `expired: boolean` + per-row `expiryJobId` with `status: 'pending' | 'accepted' | 'revoked' | 'expired'` + `by_status_and_expiresAt` (swept in 15m cron, which also marks stuck `deliveryStatus === 'sending'` > 5m as `'failed'`); drop unused `by_companyId_and_deliveryStatus`; return `expiresAt` in `inbox` and filter with client display clock in `JoinCompanyStep.svelte`.
4. **Unify `recovery.ts`:** fold `recovery.resume` into `recovery.sweep` and remove the hidden trigger from `clerk.reconcile`.

### Phase 3: Remove Rate-Limiter Shadow Tables & Merge Write-Only Contract Counters
1. Delete `buyerActivityQuotaKeys`, `discussionQuotaKeys`, the daily `buyerActivityQuota.expire` cron, quota cleanup phases in `contractCleanup.ts` & `companyDeletion.ts`, and dead `work`/`linkId` code. Use `@convex-dev/rate-limiter` directly with true 8-shard OCC isolation.
2. Replace `buyerActivityCounters` + `discussionCapacity` with one write-only `contractCounters` table (`contractId`, `nextVisitorNumber`, `discussionThreads`, `discussionMessages`, `discussionBytes`) indexed `by_contractId` — patching discussion fields to `0` on empty (never deleting the row until contract/company cleanup) and preserving zero reactive invalidations on `contracts` and `buyerLinks`.
3. Keep `buyerActivityOpenings` (using `visitorKey`) and `buyerActivityReceipts` cleanly separated so reloaded-tab `(contractId, openingId) → visitId` lookup stays simple and fast.

### Phase 4: Simplify Templates, Playbook & Idempotency (9 → 7 tables)
1. **Eager certification:**
   - Encode and write `templateSourceValidationChunks` inline during `templateSetup.prepare` and `operator.bootstrap` (updating `assertStorageCapacity` in `operator.ts` to include validation chunks).
   - Fold validation chunk metadata onto `templateSources`; keep `issues[]` only while `state === 'pending'` (cleared on activation); delete `templateSourceCertificates`, `authoringValidation.certify`, `templateVersions.validation`, and the `ready: boolean` gate across authoring queries.
2. **Playbook heads, revisions & versions:**
   - Make `playbookItems.currentRevisionId` required with explicit `createdAt` (eliminate dummy `ArrayBuffer(0)` insert-then-replace in `createAuthoringItem`, freeing ~4,000 doc writes in `operator.bootstrap`); drop `format: 1`.
   - Drop dead `lastOperation` and `renderKey` from `playbookItemRevisions`.
   - Replace the 4 JSON-comma byte-delta fields (`snapshotBytes`, `contentReadBytes`, `headReadBytes`, `structureResultBytes`) on `templateVersions` with one simple `revisionBytes` sum (`documentBytes(revision)` delta) preserving the 16 MiB write-time read-envelope and `downloadSnapshot` `{ kind: 'too-large' }` guards; update the 6 client/wire files to key IndexedDB caches on `versionId` + `fingerprint` instead of `snapshotBytes`; fix the frozen→mutable insert-then-replace double write in `playbookItems.ts`.
3. **Unify idempotency onto `operationReceipts`:**
   - Delete `playbookItemCreationReceipts` and `auth.scopedOperation`; route Playbook create/update/delete replay through `operationReceipts` (keeping `renderKey: operationId` on `playbookItems`, storing `{ itemId }` in `operationReceipts.result`, and re-reading `playbookItems` on replay so post-create edits/deletes still return `'conflict'`/`'missing'`; remove the 3 `playbookItemCreationReceipts` emptiness checks).
   - Move `actorOf` out of `operationReceipts.ts` and standardize on `@noble/hashes/sha2.js` everywhere.

### Phase 5: Consolidate Core Entities & Clean Table Renames
1. **Accounts & Companies:**
   - Rename `company` → `companies`; fold `companySetupState` into `companies.setup`; drop `company.templateSourceFingerprint`.
   - Fold `membershipSetupState.setupCompletedAt` onto `memberships`; delete `membershipSetupState.ts`.
   - Merge `profileUiPreferences` + `membershipUiPreferences` into `userPreferences` (keyed by `profileId`); delete `membershipUiPreferences.ts`.
   - Rename `companyInvitations` → `invitations`.
2. **Contracts:**
   - Rename `savedContracts` → `contracts`.
   - Fold `contractDirectory` and `contractHubspotAssociations` directly onto `contracts` (`hubspot?`, `hasUnreadComment`, `buyerLinkToken?`, `search_title`, `by_companyId_and_hasUnreadComment_and_savedAt`, `by_companyId_and_creatorId`, `by_companyId_and_hubspot`; drop `createdAt` in favor of `_creationTime`; simplify `lastOperation` → `lastOperationId?`).
   - Delete `contractDirectory.ts` and all `writeDirectory*` sync hooks.
   - Replace `buyerLinks.by_companyId` with `by_companyId_and_creatorId` to serve `accounts.setupHints` (`hasActiveLinkForCreator`).
3. Update frontend/SSR callers (6 `companies` files, 20 `contracts` files, 6 `invitations` files) and `scripts/seed/reconcile-production-seed.mjs`.

### Phase 6: Server-Owned Storage (`pendingUploads`) & Unified Deletion Spine
1. **Storage ownership:**
   - Convert avatar upload (`avatars.ts` + `src/routes/(workspace)/settings/+page.svelte`) from `generateUploadUrl` to an authenticated `httpAction` (`POST` + `OPTIONS` CORS routes in `http.ts`) calling `ctx.storage.store(blob)`.
   - Introduce `pendingUploads` (`fileId`, `expiresAt`); register on all 4 server-side `storage.store()` sites (`avatars`, `templateSetup`, `wordExportGeneration`, `hubspotQuoteActions`); delete atomically inside commit mutations; consume & `ctx.storage.delete(args.fileId)` on unadopted replay/dedup paths; discard safely in action `catch` blocks only if still pending; expire via cron.
   - Delete `fileSweeps`, `storageOwnership.ts`'s 5-table `fileOwned()` fanout, and all 5 reverse `_storage` indexes (`profiles.by_avatarId`, `companies.by_avatarId`, `templateSources.by_originalFileId`, `wordExports.by_fileId`, `hubspotQuotePushes.by_fileId`). Owner replace/delete calls `ctx.storage.delete(fileId)` directly.
2. **Unified deletion & cleanup:**
   - Store the pre-Clerk company deletion hold (`status: 'deleting'`, `inFlight`, `issuer`, `clerkId`, `executionId`, `requestedAt`) directly on `companies.deletion` (with sparse indexes for `clerk.reconcileCompanies` and `confirmAccountDeletion`/`readOwnedHold`), eliminating the dual-write lockstep with `companyDeletions`.
   - Replace `contractCleanups` and the draining state of `companyDeletions` & `deletedUsers` with `cleanupJobs` (`kind: 'contract' | 'company' | 'account'`) + permanent `deletionTombstones` (`kind: 'user' | 'company'`, `key`, `deletedAt`, `recoveryCompanyId?`).
   - Implement **one shared contract-tree drainer** invoked by both single-contract deletion and company deletion (deleting `waitingDueAt` and duplicated drain tables). **Critical ordering:** company deletion drains all in-flight `cleanupJobs(kind: 'contract', companyId)` via the shared contract-tree drainer *before* draining live `contracts`.
   - Drop redundant `by_companyId` indexes on deep child tables that now cascade cleanly via `contractId` or `templateSourceId` (`buyerActivityOpenings`, `buyerActivityReceipts`, `contractCounters`, `discussionThreads`, `discussionMessages`, `contractBuyerRefreshes`, `templateSourceChunks`, `templateSourceValidationChunks`). **Keep `by_companyId` on `wordExports`, `hubspotEvents`, and `hubspotQuotePushes`** (all three can outlive individual contract deletion).
3. **Consolidate `crons.ts` (12 → 4 crons):**
   - `recovery.sweep` (10m) — due Workpool retries, HubSpot removals, `cleanupJobs`
   - `maintenance.expireEphemeral` (15m) — `pendingUploads`, `hubspotOAuthStates`, `wordExports` bytes, `hubspotQuotePushes` payloads, pending `templateSources`, expired `invitations`, stuck `invitations` (`deliveryStatus === 'sending'` > 5m)
   - `maintenance.expireDaily` (daily) — `operationReceipts`, `buyerActivityOpenings` / `buyerActivityReceipts`
   - `clerk.reconcile` (15m) — Clerk user reconciliation & stale `companies.deletion` hold recovery

### Phase 7: Fixture Maintenance, Documentation & Full Verification
1. Maintain affected test fixtures & assertions (per `AGENTS.md`: never weaken guarantees; update assertions only to reflect intended improvements):
   - `tests/backend/contracts/{creation,saving}.test.ts`: remove `directoryWrites: 1` (preserving `rootWrites: 1` and `content: 0`), remove `authoringValidation.certify` calls.
   - `tests/backend/csm/provider.test.ts`, `tests/backend/hubspot/*`, `tests/backend/exports/*`, `tests/support/*`: align to the clean CSM/HubSpot/storage schema.
   - Update `scripts/seed/reconcile-production-seed.mjs` and verify `npm run seed:verify`.
2. Run `npm run verify` (`npm test` + `npm run test:perf` + `npm run build` + `npm run verify:loading-bundles`) and report exactly which automated guarantees passed and which remain manual/unverified (e.g., live Cal.com 1-location Google Meet config, live HubSpot OAuth/quotes, browser checks, fresh DB cutover).
3. Rewrite `docs/data-model.md` to accurately reflect the 33-table end state.

---

## 7. Pre-Execution Confirmation Checklist

Before starting Phase 1, confirm:
1. **Cal.com event type configuration:** Cal.com is (or will be) configured with Google Meet as its single native location so `csmMeetingPreparations` can be removed without losing Meet links.
2. **HubSpot `2026-09` Journal:** Confirm dropping the unactivated `hubspotJournal` + `hubspotPortalLifecycle` tables until/unless that API is actually needed.
3. **Execution cadence:** Phase-by-phase with check-ins, or run multiple phases sequentially.
