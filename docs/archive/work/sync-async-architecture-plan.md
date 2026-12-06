# Sync vs. Async Architecture Refactor Plan

This plan defines the target end-state and staged implementation to unify how the Convex backend, SvelteKit server layer, and browser client choose between synchronous and asynchronous operations.

> **Execution ground rules (`AGENTS.md`):**
> - **Do not edit code until explicitly instructed.** This document is a plan/handoff only.
> - **Best end-state first; zero backwards compatibility.** Clean/simple outcomes beat minimal diffs. A clean Convex DB reset is assumed unless the user says otherwise.
> - **Always read `src/convex/_generated/ai/guidelines.md` before modifying Convex code.**
> - **Do not create new tests or expand the test suite** unless the user explicitly asks. Maintain affected existing tests/fixtures through refactors without weakening their guarantees.
> - **Targeted performance checks:** Run `npm run test:perf` whenever saving, scheduling, caching, or their fixtures change. Run the full verification gate (`npx convex codegen`, `npx tsc --project src/convex/tsconfig.json --noEmit`, `npm run verify`) at stage boundaries and report which guarantees were checked vs. unverified.
> - **Do not use Playwright/browser automation** unless strictly necessary.

---

## 1. Locked Decisions (User-Confirmed)

1. **Async invitation email dispatch via `emailPool` with encrypted short-lived token envelopes (`src/convex/accounts/invitationEmail.ts`):**
   - `invitationEmail.invite` remains a `'use node'` `action` (Convex mutations are deterministic and cannot generate CSPRNG tokens), generates the 32-byte token + SHA-256 `tokenHash`, encrypts the plaintext token with AES-256-GCM using `env.INVITATION_TOKEN_ENCRYPTION_KEY`, commits the invitation + `emailDeliveries` row, enqueues delivery onto `emailPool`, and returns `{ email, error }` immediately.
   - The encrypted token envelope is cleared on **every** terminal or cancellation path (`complete`, `onWorkComplete`, `companyInvitations.revoke`, `companies.removeMember`, `companyDeletion.clean`).
   - Eliminates the 4-minute blocking RPC, the 11-minute `INLINE_RECOVERY_GRACE` resend lockout, and `execution: { kind: 'inline' }`.
2. **Decoupled recovery & daily Clerk reconciliation (`src/convex/crons.ts`, `src/convex/platform/recovery.ts`, `src/convex/accounts/clerk.ts`):**
   - Merge `recovery.resume` into pure-mutation `recovery.sweep` (10-minute cron) and remove the `recovery.resume` call from `clerk.reconcile`.
   - Reduce `clerk.reconcile`'s full-table `profiles` → `clerk.users.getUserList` sweep from every 15 minutes (96×/day) to daily (`0 5 * * *`). Real-time `/clerk/webhook` and `clerk.resolveDeleting` + `recovery.sweep` handle live deletions and holds.
3. **Buyer Word download execution on Convex (`src/routes/api/buyer/[token]/download/+server.ts`):**
   - Move buyer `.docx` generation off Vercel serverless into a Convex `'use node'` action (unifying with rep exports in `src/convex/exports/lib/wordGeneration.ts`), protected by `@convex-dev/rate-limiter`, a fresh post-generation `authorizeDownload` check, and explicit short-lived `_storage` ownership/expiry (5-minute TTL reaped by `contractExports.expire`). Keep `/api/buyer/[token]/download` as a thin bounded endpoint with `request.signal` and timeout.

---

## 2. Target End-State Invariants

1. **Every async continuation is durable and recoverable:** No `ctx.scheduler.runAfter` or `runAt` job is the sole trigger for correctness (`authoringValidation.certify`, `discussionInvalidation`, `companyInvitations.expire`, deletions, external deliveries). Every async workflow has a durable state column/table and an indexed probe in one unified, pure-mutation `recovery.sweep`.
2. **One uniform external-API execution model (dedicated Workpools + `onComplete`):** External HTTP providers execute through priority-isolated `@convex-dev/workpool` instances sized to provider budgets:
   - `hubspotInteractivePool` (`maxParallelism: 3`) — quote pushes, buyer recipient refreshes
   - `hubspotBackgroundPool` (`maxParallelism: 3`) — timeline events/DOCX attachments, uninstall provider removal, journal poll
   - `calInteractivePool` (`maxParallelism: 3`) — user-initiated `csmBookings.send` (so recovery waves never starve the 43–45s booking preflight deadline)
   - `calBackgroundPool` (`maxParallelism: 3`) — `csmBookings.recoverAttempt`, `csmSetupAppointments.refresh`, `csmEvidence.work`, `csmMeetingPreparation.prepare` (total Cal concurrency 6, strictly below the 12-token burst cap in `csmCal.ts`)
   - `emailPool` (`maxParallelism: 4`) — Loops sends (approvals, decisions, invitations)
   All pools set `retryActionsByDefault: false` and use `onComplete` callbacks for crash settlement instead of bespoke `wake` chains, 24-round `_scheduled_functions` polling loops, or in-action `setTimeout` sleeps.
3. **Bounded, coalesced synchronous mutations:** Interactive mutations never fan out O(N) scheduled jobs or Workpool enqueues (bulk `contracts.save` inserts events and schedules **at most one** `pump`), never run unbounded reads/deletes (always use `cleanupBudget` for variable-size drains, and never use cursorless `for await` over skipped rows), and keep webhook ingress atomic (one mutation per webhook).
4. **Zero-waterfall SSR within hard `<title>` guarantees:** First-response resolved `<title>` on saved contracts and buyer links stays intact, seller preview never regresses behind Clerk token latency for public content, duplicate Convex reads and serial `routeBootstrap → routeContent` chains are eliminated, and discarded speculative SSR fetches are aborted cleanly.
5. **Non-blocking client reads & main-thread smoothness:** IndexedDB reads use `'readonly'` transactions (never `'readwrite'` lock contention under 250ms timeouts), independent client preflight checks run concurrently, search indexing and selection diffing never stall keystrokes, and live Convex subscriptions never overwrite active user input.

---

## 3. Intentional Complexity — Do NOT Break or Remove

Preserve these verified, load-bearing invariants (from `docs/performance-checks.md`, `docs/archive/work/first-response-contract-titles.md`, `docs/archive/work/end-state-cleanup-plan-v2.md`, `docs/email-delivery.md`):

- **First-response resolved `<title>` (`docs/archive/work/first-response-contract-titles.md`):** Both `(workspace)/contracts/(document)/[id]/+page.server.ts` and `(buyer)/+layout.server.ts` MUST resolve the final authorized browser-tab title in the initial HTML response (never a temporary generic title during loading, and never falling back to a success title on read/account failure).
- **Convex single-`.paginate()`-per-mutation limit:** A single Convex query/mutation cannot call `.paginate()` twice. Never fall through from one `.paginate()` phase into another `.paginate()` phase in the same mutation without either short-circuiting via `.first()` (skipping `.paginate()` when empty) or using an indexed cursorless drain that deletes every visited row.
- **Fresh read timestamp for buyer download authorization (`docs/archive/work/end-state-cleanup-plan-v2.md:62`):** Buyer download MUST verify link authorization at a fresh Convex read timestamp *after* DOCX generation completes so a revoked link cannot release bytes.
- **No automatic resend on uncertain email outcomes (`docs/email-delivery.md:54`):** Ambiguous Loops failures (`409`, `5xx`, timeout after dispatch) must settle to `uncertain` and never auto-retry; approvals retain their 10-minute cooldown + explicit retry warning, and decisions remain capped at 3 provably failed attempts.
- **CSM erasure-guard privacy invariant (`src/convex/csm/erasureGuards.ts:1`):** When an account/company is erased while `csmBookings.send` is in flight, the `csmBookingAttempts` row is deleted; `csmErasedInitialGuards` independently proves sender termination before allowing re-booking. `calInteractivePool`'s `onComplete` MUST still resolve `csmErasedInitialGuards` even when the `csmBookingAttempts` row is gone.
- **Loading bundle isolation (`npm run verify:loading-bundles`):** Document renderers, profilers, search controllers, and heavy panels must stay out of public/persistent admission roots, and SvelteKit must enforce server-only DOCX imports.
- **2-pass `hubspotQuotes.commit` (`payload-required`) & `storageOwnership.fileOwned`:** Keeps deduplicated quote pushes from leaking `_storage` blobs and protects files referenced across all owner tables.
- **Separate `stateRevision` vs `metadataRevision` and `operationReceipts` replay fences:** Never regress revision semantics or delete `operationReceipts` on single-contract deletion (24h TTL protects replay fences).
- **`authoringValidation.ts` compact binary facts (`templateSourceCertificates` / `templateSourceValidationChunks`):** Keeps authoring, contract saves, and comment invalidation off full prose chunks; keep async `certify` out of bulk import's single-transaction budget while hardening its recovery.

---

## 4. Phased Implementation Plan

Execute stages in order (`1 → 2A → 2B → 2C → 3 → 4 → 5`). Verify at every stage boundary so regressions never compound.

---

### Stage 1 — Unified Recovery, Durability Gaps & Mutation Limit Hardening

**Goal:** Eliminate every silent wedging risk, unify recovery into one pure-mutation cron, and fix all Convex limit/budget bugs before restructuring external-API execution pools.

#### 1.1 Unify `recovery.sweep` and decouple from `clerk.reconcile`
- **Files:** `src/convex/platform/recovery.ts`, `src/convex/crons.ts`, `src/convex/accounts/clerk.ts`, `src/convex/accounts/deletionActions.ts`, `src/convex/accounts/deletion.ts`, `src/convex/accounts/lib/deletionPolicy.ts`.
- **Changes:**
  1. Merge all probes from `recovery.resume` (`recovery.ts:91-135` — `deletedUsers`, `companyDeletions` `cleaning` & `deleting`, `contractCleanups`, `emailDeliveries`) directly into `recovery.sweep` (`recovery.ts:8-88`), and delete `recovery.resume`.
  2. Remove `await ctx.runMutation(internal.platform.recovery.resume, {})` from `clerk.reconcile` (`src/convex/accounts/clerk.ts:139`).
  3. Update `crons.ts:22-27`: change `clerk.reconcile` from `{ minutes: 15 }` to daily (`crons.cron('reconcile Clerk accounts', '0 5 * * *', internal.accounts.clerk.reconcile, {})`).
  4. Add explicit `25_000`ms timeouts (strictly `< DELETING_RECOVERY_DELAY` of `60_000`ms) to Clerk API calls in `accountDeletionActions.ts:88,149` and `clerk.ts:15-21`. If `@clerk/backend` does not pass `AbortSignal` through `deleteUser`/`getUser`/`getUserList`, call Clerk REST API directly via `fetch('https://api.accounts.clerk.com/v1/users/...')` with `AbortSignal.timeout(25_000)` and `Authorization: Bearer ${env.CLERK_SECRET_KEY}` so `deleteUser` can never hang past `DELETING_RECOVERY_DELAY` and race `clerk.resolveDeleting` / `releaseStaleDeleting`. Log diagnostics instead of silently ignoring errors in `clerk.ts:31-33`.

#### 1.2 Close the 3 async durability gaps
- **A. `authoringValidation.certify` recovery:**
  - **Files:** `src/convex/schema.ts`, `src/convex/templates/authoringValidation.ts`, `src/convex/platform/recovery.ts`.
  - Add `.index('by_validation_format', ['validation.format'])` to `templateVersions` in `schema.ts:308-334`.
  - Add `authoringValidation.recoverUncertified` (`internalMutation`): queries `templateVersions.withIndex('by_validation_format', q => q.eq('validation.format', 0))` in bounded batches (`.take(10)` + cursor/self-continuation if full), verifies each version is still its company's `currentTemplate.versionId`, and schedules `internal.templates.authoringValidation.certify`.
  - Probe `validation.format === 0` in `recovery.sweep`.
- **B. Durable `discussionInvalidation` (affected threads + message drains):**
  - **Files:** `src/convex/schema.ts`, `src/convex/discussions/invalidation.ts`, `src/convex/contracts/cleanup.ts`, `src/convex/accounts/companyDeletion.ts`, `src/convex/platform/recovery.ts`.
  - Add a durable table `discussionCleanupJobs` (discriminated union: `{ kind: 'invalidation', companyId, contractId, maxContentRevision, changeSet, cursor }` | `{ kind: 'drainMessages', companyId, contractId, threadIds }`) with indexes `by_companyId`, `by_contractId`, and `by_creation_time`.
  - In `deleteAffectedPage` (`discussionInvalidation.ts:134-189`): for small invalidations (e.g., `deletedThreadIds.length <= 4`), drain messages inline using `cleanupBudget(ctx)` before falling back to async (matching `deleteThreadAndMessages` at `L87-98`). Whenever message draining OR thread pagination overflows budget/page size (including `deleteThreadAndMessages` at `L95-97`), persist a durable `discussionCleanupJobs` row and schedule its worker (`runAfter(0)`). Patch `cursor` / remaining `threadIds` on progress and delete the row only when completely drained.
  - Add `discussionInvalidation.recover` (bounded pagination/budget) and probe `discussionCleanupJobs` in `recovery.sweep`.
  - Drain `discussionCleanupJobs` in `contractCleanup.ts` (`discussions` phase) and `companyDeletion.ts`.
- **C. `companyInvitations.expire` cron fallback:**
  - **Files:** `src/convex/schema.ts`, `src/convex/accounts/companyInvitations.ts`, `src/convex/platform/recovery.ts`.
  - Add `.index('by_status_and_expired_and_expiresAt', ['status', 'expired', 'expiresAt'])` to `companyInvitations` in `schema.ts:240-254`.
  - Add `companyInvitations.expireDue` (`internalMutation` using `cleanupBudget`, bounded + self-chaining) that flips `expired: true` and cancels any pending `expiryJobId` for rows matching `status === 'pending' && expired === false && expiresAt <= now`.
  - Probe this index in `recovery.sweep`.

#### 1.3 Fix mutation fan-out, budget, pagination & dead-code bugs
- **Coalesce HubSpot wake scheduling inside `contracts.save`:**
  - **Files:** `src/convex/contracts/lib/saving.ts:151-174`, `src/convex/hubspot/lib/records.ts:65-76`.
  - Add `{ schedule?: boolean }` option to `hubspotRecords.activity` (or a `recordActivities` batch helper) so `contracts.save` inserts all prepared `hubspotEvents` rows and schedules **at most one** delivery trigger (`hubspotDelivery.pump` or `wake`) once at the end of the loop if any inserted event is `'pending'`. Guarantees O(1) scheduled jobs even when 1,024 concessions change.
- **Budgeted `operationReceipts.pruneExpired`:**
  - **Files:** `src/convex/platform/operationReceipts.ts:83-98`.
  - Replace fixed `.take(PRUNE_BATCH)` (256) with `cleanupBudget(ctx).drain('operationReceipts', ctx.db.query('operationReceipts').withIndex('by_expiresAt', q => q.lt('expiresAt', now)))`, self-scheduling `runAfter(0, internal.platform.operationReceipts.pruneExpired, {})` when `!drained`.
- **Fix `contractCleanup.clean` budget guards & skipped-row handling safely:**
  - **Files:** `src/convex/contracts/cleanup.ts:205-279`, `src/convex/schema.ts`, `src/convex/exports/contracts.ts`.
  - **Do NOT use cursorless `for await` on `exports`** (because `uploadPending` rows are skipped without deletion, which would cause an infinite loop on retry!). Instead:
    1. Before calling `.paginate()` in `exports`, check `await budget.exhausted()` and run a cheap `.first()` check on `wordExports.by_contractId`. If there are **0** exports, advance straight to `phase = 'hubspotQuotes'; continue;` in the **same** mutation (zero `.paginate()` called, respecting Convex's 1-`.paginate()` rule!).
    2. When exports exist, check `await budget.exhausted()` inside the page loop (and track whether any `uploadPending` export was skipped so `contractExports.expire` deletes orphan `wordExports` + `hubspotExportDeliveries` rows once their contract is gone, instead of leaving them until company deletion).
  - For `hubspotQuotes`: add `.index('by_contractId_and_state', ['contractId', 'state'])` to `hubspotQuotePushes` in `schema.ts:57-65`. Query `withIndex('by_contractId_and_state', q => q.eq('contractId', id).eq('state', 'queued'))` with `cleanupBudget(ctx).drain(...)` (zero skipped non-queued rows; stop and return `retryDelay = 30_000` on the first actively running quote). This eliminates `.paginate()` from `hubspotQuotes` entirely and enforces `cleanupBudget` on every row.
- **Fix false 60s stall in `companyDeletion.ts:114-117`:**
  - Have `retireCompanyHubSpot` return `{ status: 'done' | 'budget' | 'waiting' }` (matching the `deliveries` phase at `companyDeletion.ts:118-134`) so budget exhaustion retries immediately (`retryDelay = 0`) and only active HubSpot leases wait `60_000`ms.
- **Paginate/self-chain all recovery pumps:**
  - **Files:** `src/convex/csm/setupAppointments.ts:1103-1114`, `src/convex/csm/bookings.ts:1310-1321`, `src/convex/csm/evidence.ts:455-473`, `src/convex/csm/meetingPreparation.ts:741-763`, `src/convex/csm/erasureGuards.ts:246-260`, `src/convex/hubspot/uninstall.ts:519-535`.
  - Replace fixed `.take(N)` dead-ends with paginated cutoff continuations (matching `hubspotDelivery.pump`'s `duePage` + `cursor` pattern) so due backlogs drain completely rather than starving behind leased rows.
- **Atomic `/cal/webhook` ingress:**
  - **Files:** `src/convex/csm/bookings.ts:1614-1639`, `src/convex/csm/meetingPreparation.ts`, `src/convex/csm/evidence.ts`.
  - Combine `csmMeetingPreparation.hint` and `csmEvidence.ingress` into one `internalMutation` so webhook receipt commits both atomically or rolls back cleanly on `503`.
- **Clean up minor wasted hops & dead code:**
  - `src/convex/templates/setup.ts:258-272`: change `reuse` from `internalMutation` to `internalQuery`.
  - `src/convex/templates/setup.ts:425`: only call `discardLater(ctx, originalFileId)` on error/non-adopted paths, not unconditionally after successful adoption.
  - `src/convex/templates/setup.ts:370-372`: remove the redundant 90-day `ctx.scheduler.runAfter` expiry job (30-min `templateSetup.expirePending` cron already owns expiration; keep immediate `expire` for superseded pending uploads at `L366-368`).
  - `src/convex/csm/evidence.ts:416-419`: import and call the shared helper behind `csmHistoricalAppointments.importLegacy` directly instead of `ctx.runAction` inside an action loop.
  - `src/convex/exports/lib/wordGeneration.ts:45-47`: wrap `discardFile` in its own `try/catch` inside `catch` so cleanup failures never mask the real `commit` error.
  - Delete unused `src/convex/platform/lib/chunks.ts` (`L1-37`).

- **Stage 1 Verification:** `npx convex codegen`, `npx tsc --project src/convex/tsconfig.json --noEmit`, `npm run test:backend`, `npm run test:perf`.

---

### Stage 2A — HubSpot Workpool Split & Pipeline Simplification

**Goal:** Isolate interactive HubSpot work from slow 150s background observations, standardize on `onComplete`, remove `wake` churn without regressing bulk `contracts.save`, and fix concurrent OAuth refresh failures.

- **Files:** `src/convex/convex.config.ts`, `src/convex/hubspot/delivery.ts`, `src/convex/hubspot/quotes.ts`, `src/convex/hubspot/quoteActions.ts`, `src/convex/hubspot/sender.ts`, `src/convex/hubspot/lib/records.ts`, `src/convex/hubspot/recipients.ts`, `src/convex/hubspot/uninstall.ts`, `src/convex/hubspot/journal.ts`, `src/convex/hubspot/lib/api.ts`, `src/convex/hubspot/oAuth.ts`, and `tests/backend/hubspot/` test harness registration.
- **Changes:**
  1. **Mount two HubSpot Workpools in `convex.config.ts`:**
     - `app.use(workpool, { name: 'hubspotInteractivePool' })` (`maxParallelism: 3`, `retryActionsByDefault: false`) for `hubspotQuoteActions.send` and `hubspotRecipients.refresh`.
     - `app.use(workpool, { name: 'hubspotBackgroundPool' })` (`maxParallelism: 3`, `retryActionsByDefault: false`) for `hubspotSender.send`, `hubspotUninstall.removeProvider`, and `hubspotJournal.poll`.
     - Remove old single `hubspotPool` and update `tests/backend/hubspot/` component registrations.
  2. **Consistent `onComplete` + direct enqueue for single items, coalesced `pump` for bulk saves:**
     - Add an `onComplete` callback (`internal.hubspot.quotes.completed`) to `hubspotQuotes` (matching `hubspotDelivery.completed`) and remove `pool.status()` polling inside `hubspotQuotes.pump`.
     - For **single-item commits** (`hubspotQuotes.commit`, `hubspotQuotes.check`, `hubspotRecipients.request*`, `hubspotUninstall` provider phase, single-event `hubspotRecords.activity` from `approvals`/`wordExports`, and single-row retries with `runAt`), enqueue directly onto `hubspotInteractivePool` / `hubspotBackgroundPool` (storing `workId`).
     - For **bulk concession saves** in `contracts.save` (which can insert up to 1,024 `hubspotEvents` rows), do **NOT** call `pool.enqueueAction` in the loop — insert all `hubspotEvents` rows (`workId: undefined`) and schedule **one** `ctx.scheduler.runAfter(0, internal.hubspot.delivery.pump, {})` call. `pump` paginates due rows (`<=20`/page) and enqueues them onto `hubspotBackgroundPool` cleanly across transactions.
     - Delete `hubspotDelivery.wake` and `hubspotQuotes.wake`, and remove the wasted `scheduleDelivery` call on terminal `sent` (`hubspotDelivery.ts:382`). Keep `hubspotDelivery.pump` and `hubspotQuotes.pump` as both the bulk-save drainer and the `recovery.sweep` safety net.
  3. **Smooth concurrent OAuth token refresh (`src/convex/hubspot/lib/api.ts:59-74`):**
     - When `refreshClaim` is held by another worker, wait in short bounded polls (e.g., 300ms / 600ms / 1000ms, ~2s total) and re-read `hubspotCredentials` before throwing `HubSpotError(429, 2000)`, so interactive `hubspotDeals.list`/`link`/`check` succeed seamlessly during background token rotation.
  4. **Reduce per-GET DB chatter in `hubspotSender.send` (`hubspotSender.ts:107-121`, `hubspotApi.ts:113-121`):**
     - Pass already-verified connection/token state into the bounded GET observation loop instead of re-running `authorizeRead` + `hubspotConnections.read` before every individual HTTP GET; re-verify only once per segment (or on `401` / checkpoint).
  5. **Convert `hubspotOAuth.start` (`hubspotOAuth.ts:52-75`)** from `action` to `mutation` using `@noble/hashes/sha2.js` (already in `package.json` and used in mutations), removing an unnecessary action-to-mutation hop (update caller `src/routes/api/hubspot/install/+server.ts:18` from `client.action` to `client.mutation`).

- **Stage 2A Verification:** `npx convex codegen`, `npx tsc --project src/convex/tsconfig.json --noEmit`, `npm run test:hubspot`, `npm run test:perf`.

---

### Stage 2B — Email Workpool, 2-Mutation Lifecycle & Async Invitations

**Goal:** Eliminate the 4-mutation per-email overhead, remove in-action `setTimeout` rate-limit sleeps, and move invitation dispatch onto `emailPool` with encrypted short-lived token envelopes (Locked Decision #1).

- **Files:** `src/convex/convex.config.ts`, `src/convex/schema.ts`, `src/convex/email/lib/validators.ts`, `src/convex/email/deliveries.ts`, `src/convex/email/lib/sender.ts`, `src/convex/contracts/email.ts`, `src/convex/accounts/invitationEmail.ts`, `src/convex/accounts/companyInvitations.ts`, `src/convex/accounts/companies.ts`, `src/convex/accounts/companyDeletion.ts`, `src/convex/contracts/approvals.ts`, `src/routes/(workspace)/team/+page.svelte`, `docs/deployment.md`, and affected backend tests.
- **Changes:**
  1. **Mount `emailPool` and declare `INVITATION_TOKEN_ENCRYPTION_KEY` in `convex.config.ts`:**
     - `app.use(workpool, { name: 'emailPool' })` (`maxParallelism: 4`, `retryActionsByDefault: false`).
     - Declare `INVITATION_TOKEN_ENCRYPTION_KEY: v.optional(v.string())` (32-byte base64/hex key validated on use) in `defineApp({ env: { ... } })`. Document provisioning in `docs/deployment.md` and set a test key in backend test setup.
  2. **Collapse 4 email mutations down to 2 (`claimForDispatch` + `complete`):**
     - Delete `emailDeliveries.prepare` (`emailDeliveries.ts:242-256`) and merge `claim` (`L275-302`) + `beginDispatch` (`L304-331`) into one atomic `claimForDispatch` mutation that checks eligibility, resolves live recipients, marks `state: { kind: 'sending', dispatch: { kind: 'dispatching', ...to } }`, and returns `{ delivery, recipients }` (or marks `skipped`/deletes orphan and returns `null`).
     - Update `emailSender.deliverEmail` to run: rate-limit check → `claimForDispatch` → Loops `send(...)` → `complete`.
  3. **Eliminate in-action `setTimeout` rate-limit sleeps (`emailSender.ts:16-29, 51-53`):**
     - Check `rateLimiter.limit(ctx, 'loops')` *before* `claimForDispatch`. If `!quota.ok` (with `retryAfter > 0`), do **not** sleep inside the action; call a lightweight `deferForQuota(id, attempt, retryAfter)` mutation that enqueues the next attempt onto `emailPool` with `runAfter: quota.retryAfter` (storing the new `workId`) and returns immediately, freeing the action worker slot.
  4. **Dispatch contract & invitation mail via `emailPool` with `onComplete`:**
     - Add `emailDeliveries.onWorkComplete` (`vOnCompleteArgs(...)`) to settle unexpected action crashes immediately (`failed` if pre-dispatch, `uncertain` if `dispatch.kind === 'dispatching'`), auto-retrying `decision` up to 3 provably failed attempts via `emailPool.enqueueAction(..., { runAfter })`, and always clearing any encrypted invitation token envelope.
     - Remove per-row +60s `recoveryJobId` timers (`emailDeliveries.ts:140-144`); `onComplete` handles crashes immediately, while `recovery.sweep` handles missed rows and the 10-minute `approval` `uncertain` → `retryEligible` cooldown flip.
  5. **Async `invitationEmail.invite` with AES-256-GCM token envelope:**
     - Keep `invitationEmail.invite` as a `'use node'` `action` (needed for `node:crypto` CSPRNG `randomBytes(32)` + AES-256-GCM encryption).
     - For each deduplicated email (up to 50), generate `token` + `tokenHash` + encrypted envelope `{ iv, ciphertext, tag }` using `INVITATION_TOKEN_ENCRYPTION_KEY` with AAD bound to `${companyId}:${normalizedEmail}:${tokenHash}` (so ciphertext cannot be replayed across rows).
     - Commit via `internal.accounts.companyInvitations.queueDeliveries` (batch or per-email mutation up to 50) that inserts/updates `companyInvitations` + `emailDeliveries` (storing the encrypted envelope and enqueuing `internal.accounts.invitationEmail.send` onto `emailPool` with `onComplete: internal.email.deliveries.onWorkComplete`), returning `InvitationDelivery[]` (`{ email, error: string | null }`) immediately.
     - `internal.accounts.invitationEmail.send` (`'use node'` `internalAction`) runs `deliverEmail`, decrypting the envelope inside the action to build the `/invitation?invitation=<token>` URL (verifying AAD against the delivery's `companyId`, `email`, and invitation's `tokenHash`).
     - Strip the encrypted envelope field (`encryptedToken: undefined`) in **every** exit path: `emailDeliveries.complete`, `emailDeliveries.onWorkComplete`, `companyInvitations.revoke`, `companies.removeMember`, `companyInvitations.expire`/`expireDue`, and `companyDeletion.clean`.
     - Remove `execution: { kind: 'inline' }` and `INLINE_RECOVERY_GRACE` (`11m` lockout) from `emailValidators.ts` and `emailDeliveries.ts`.
     - Verify `src/routes/(workspace)/team/+page.svelte:141-177, 306-330`: it already accepts `InvitationDelivery[]` (closing the modal when all emails are queued and displaying `'Sending…'` / `'Delivery unconfirmed'` / `'Waiting to join'` reactively from `invitations`). Disable the per-row `Resend` button while `invitation.deliveryStatus === 'sending'` so users don't trigger avoidable active-delivery errors.

- **Stage 2B Verification:** `npx convex codegen`, `npx tsc --project src/convex/tsconfig.json --noEmit`, `npm run test:backend`, `npm run test:components`, `npm run test:perf`.

---

### Stage 2C — CSM / Cal.com Priority Workpools & Watchdog Consolidation

**Goal:** Eliminate Cal.com 12-token rate-limit stampedes without starving live bookings, collapse 2–4 overlapping watchdogs per row into Workpool `onComplete` + `recovery.sweep`, and preserve the `csmErasureGuards` privacy invariant.

- **Files:** `src/convex/convex.config.ts`, `src/convex/schema.ts`, `src/convex/csm/bookings.ts`, `src/convex/csm/lib/bookingValidators.ts`, `src/convex/csm/setupAppointments.ts`, `src/convex/csm/evidence.ts`, `src/convex/csm/meetingPreparation.ts`, `src/convex/csm/erasureGuards.ts`, `src/convex/csm/lib/erasureGuardValidators.ts`, `src/convex/csm/lib/cal.ts`, and `tests/backend/csm/`.
- **Changes:**
  1. **Mount two Cal.com Workpools in `convex.config.ts`:**
     - `app.use(workpool, { name: 'calInteractivePool' })` (`maxParallelism: 3`, `retryActionsByDefault: false`) exclusively for `csmBookings.send`.
     - `app.use(workpool, { name: 'calBackgroundPool' })` (`maxParallelism: 3`, `retryActionsByDefault: false`) for `csmBookings.recoverAttempt`, `csmSetupAppointments.refresh`, `csmEvidence.work`, and `csmMeetingPreparation.prepare`.
     - Total concurrency = 6 (safely inside `csmCal.ts`'s 12-token burst cap), while background recovery waves can never delay a live user's booking past its 43–45s preflight deadline.
  2. **Route all 5 Cal.com workers through their pools with `onComplete`:**
     - `csmBookings.book` enqueues `csmBookings.send` onto `calInteractivePool` with `onComplete: internal.csm.bookings.onSendComplete`, storing `sendWorkId` (`vWorkId`).
     - `onSendComplete` handles **two** targets atomically:
       1. If the `csmBookingAttempts` row still exists and did not already settle terminally, transition it to `unknown` / enroll recovery immediately.
       2. Also query `csmErasedInitialGuards` by a new `.index('by_sendWorkId', ['sendWorkId'])` (replacing `sendJobId` with `sendWorkId` on `csmErasedInitialGuards`) — if an erasure guard exists because the user/company was erased mid-flight, immediately record `terminal: { sendWorkId, kind, observedAt }` and clear `observeAt`!
     - Remove the 24-round 30s `watch` polling loop (`csmBookings.ts:840-866`), remove `recoveryWake` (`csmBookings.ts:1188, 1210-1228`, which previously double-scheduled alongside `recoverAttempt`), and remove the 24-round 30s `observeDue` polling loop in `csmErasureGuards.ts:47-79` (keeping `csmErasureGuards.pump` in `recovery.sweep` as a fallback checking `calInteractivePool.status(ctx, g.sendWorkId)` if `onSendComplete` was ever missed).
  3. **Consolidate the remaining 3 CSM pipelines onto `calBackgroundPool` + `onComplete`:**
     - `csmSetupAppointments.ts`: enqueue `refresh` onto `calBackgroundPool` (storing `refreshWorkId`, `onComplete: internal.csm.setupAppointments.onRefreshComplete`). Keep `deadlineJobId` (`expire` at `min(end, freshUntil)`) since it's a wall-clock appointment deadline, and **remove** untracked `repair` mutations (`L1085-1102`) that duplicated `expire` and leaked uncancellable jobs.
     - `csmEvidence.ts`: enqueue `work` onto `calBackgroundPool` with `onComplete` and **persist `workId`** on `csmWebhookEvidence` (fixing `L254`'s untracked `jobId`) so `scrub`/`finish` can cancel queued work and `pump` has full visibility.
     - `csmMeetingPreparation.ts`: enqueue `prepare` onto `calBackgroundPool` with `onComplete` (clearing claim / scheduling backoff via `runAt` on failure). Remove the dual `wake` + `expireClaim` (`watchdogId`) timers; `onComplete` + `recovery.sweep` cover all recovery.
  4. **Check `csmBookings.send` preflight deadline (`csmBookings.ts:469, 887`):** Keep strict freshness checks, verifying `tests/backend/csm/provider.test.ts` and `tests/backend/csm/recovery.test.ts` pass cleanly with fake timers + Workpool execution.

- **Stage 2C Verification:** `npx convex codegen`, `npx tsc --project src/convex/tsconfig.json --noEmit`, `npm run test:backend`, `npm run test:perf`.

---

### Stage 3 — SvelteKit Server Layer, SSR Waterfalls & Buyer Export Unification

**Goal:** Eliminate redundant Convex SSR queries and serial `routeBootstrap → routeContent` chains while preserving first-response `<title>` and seller-preview concurrency, unify buyer DOCX export onto Convex Node actions with abuse protection, and bound all SvelteKit API routes.

#### 3.1 Eliminate Buyer SSR duplicate queries, serial stream & unaborted speculative reads
- **Files:** `src/routes/(buyer)/+layout.server.ts`, `src/convex/buyer/links.ts`, `src/lib/server/workspace/request-reads.ts`.
- **Changes:**
  1. **Start `buyerContent` (`api.buyer.links.routeContent`) immediately before `buyerPageCredential()`** under a dedicated child `AbortController` composed with `request.signal` and `ServerReadOwner`'s 5s deadline. Because `routeContent` is public-token authorized and does not depend on `audience`, starting it immediately eliminates the serial `buyerBootstrap → buyerContent` waterfall for **both** anonymous buyers and signed-in sellers.
  2. **Eliminate the duplicate `pageContext` + `routeBootstrap` query without delaying signed-in sellers:**
     - Extend `api.buyer.links.pageContext` with an optional `includeBootstrap: v.optional(v.boolean())` flag (passed as `!isDataRequest`) so it returns `{ ...context, bootstrap }` in **one** `resolveView` + `readOpening` pass.
     - For anonymous buyers (no Clerk cookies — `buyerPageCredential()` resolves synchronously as `{ kind: 'anonymous' }`), this cuts initial SSR from 3 Convex HTTP queries (2 serial) down to **2 parallel queries** (`pageContext(includeBootstrap: true)` + `routeContent`).
     - For signed-in sellers (Clerk cookies present, where `buyerPageCredential()` may take up to 1500ms), `routeContent` is already in flight in parallel with `buyerPageCredential()`, and `pageContext(includeBootstrap: true)` resolves both audience/title and bootstrap in one hop right after auth (preserving seller preview TTFB while still eliminating the duplicate `routeBootstrap` query).
  3. **Abort discarded speculative reads:** If `credential.kind === 'unknown'` or `pageContext` returns `'unavailable' | 'account-error'`, immediately call `contentAbort.abort()` so `routeContent` does not linger until the 5s deadline.
  4. Still verify `sameBuyerReadIdentity(bootstrap.identity, content.identity)` before resolving `buyerContent`, and preserve all `<title>` rules from `docs/archive/work/first-response-contract-titles.md`.

#### 3.2 Eliminate Workspace SSR `routeBootstrap → routeContent` serial waterfalls
- **Files:** `src/routes/(workspace)/template/+page.server.ts`, `src/routes/(workspace)/contracts/(document)/[id]/+page.server.ts`, `src/routes/(entry)/invitation/+page.server.ts`, `src/lib/server/workspace/request-reads.ts`, `src/lib/server/workspace/request.ts`.
- **Changes:**
  1. In `(workspace)/template/+page.server.ts`: fire `templateBootstrap` and `templateContent` (`audience: 'rep'`) **in parallel** once the memoized `WorkspaceRequest.token` resolves, using a child `AbortController` to abort `templateContent` if `templateBootstrap` returns `null`, and verifying `sameTemplateReadIdentity` when both settle.
  2. In `(workspace)/contracts/(document)/[id]/+page.server.ts`: keep `await metadata` blocking initial HTML (required for first-response `<title>`), but start `routeContent` **concurrently** with `metadata` (sharing the memoized Clerk token promise) under a child `AbortController` — aborting `routeContent` immediately if `metadata` returns `'unavailable'`, and verifying `sameSavedReadIdentity` when both settle.
  3. In `(entry)/invitation/+page.server.ts:23`: pass `request.signal` into `new ReadAttempt(15_000, request.signal)` so client disconnects abort the server-side Convex query.

#### 3.3 Unify Buyer DOCX export onto Convex & harden SvelteKit API routes (Locked Decision #3)
- **Files:** `src/routes/api/buyer/[token]/download/+server.ts`, `src/convex/exports/word.ts`, `src/convex/exports/lib/wordGeneration.ts`, `src/convex/buyer/links.ts`, `src/convex/exports/contracts.ts`, `src/convex/platform/storageOwnership.ts`, `src/convex/schema.ts`, `src/routes/api/hubspot/callback/+server.ts`, `src/routes/api/hubspot/install/+server.ts`, `src/routes/api/buyer/activity/+server.ts`, `src/lib/server/docx/import/package.ts`.
- **Changes:**
  1. **Buyer DOCX export on Convex (`wordExport.generateBuyer`):**
     - Add a rate limiter bucket in `src/convex/buyer/activityQuota.ts` (or `wordExportGeneration.ts`) via `@convex-dev/rate-limiter` (e.g., per `token` + hashed client/visitor key, bounded to e.g. 6 downloads/min with burst 3) checked in a preparation mutation before generating.
     - Add a lightweight `buyerExportFiles` table in `schema.ts` (`{ fileId: v.id('_storage'), expiresAt: v.number() }`, `.index('by_fileId', ['fileId'])`, `.index('by_expiresAt', ['expiresAt'])`), register it in `storageOwnership.fileOwned`, and drain expired rows in the existing 5-minute `contractExports.expire` cron (5-minute TTL).
     - Implement `wordExport.generateBuyer` (`'use node'` public `action`, or internal action behind a Convex/SvelteKit boundary):
       1. Rate-limit + read snapshot (`downloadSnapshot`, falling back to `currentState` + `templateContent` inside Convex if `too-large`, with zero Vercel HTTP serialization).
       2. Run `composeExport` + `generateWord`, store the `.docx` blob in `ctx.storage.store`, and commit a 5-minute `buyerExportFiles` row.
       3. Run a **fresh** `ctx.runQuery(internal.buyer.links.authorizeDownload, { token, displayIdentity })` post-generation (preserving the fresh-timestamp revocation check!). On authorization failure (or any error after store), discard the `_storage` file inside a `try/catch` and fail with `409`.
       4. Return `{ url, filename }` (signed `_storage` URL).
     - Simplify `src/routes/api/buyer/[token]/download/+server.ts` to validate `displayIdentity`, call `api.exports.word.generateBuyer` with `AbortSignal.any([request.signal, AbortSignal.timeout(55_000)])`, and stream the `_storage` response body directly to the browser with `Content-Type`, `Content-Disposition: attachment`, and `Cache-Control: private, no-store` (zero in-memory DOCX generation or buffering on Vercel).
     - Update `tests/backend/exports/buyer-download.test.ts` and `tests/client/downloads/buyer-download.test.ts` accordingly without weakening revocation, identity-mismatch, or valid-DOCX assertions.
  2. **HubSpot OAuth routes:**
     - In `src/routes/api/hubspot/callback/+server.ts:6-41`: validate `purpose`, `state`, `code`, and `!url.searchParams.has('error')` **before** awaiting `locals.auth().getToken({ template: 'convex' })` so invalid/cancelled callbacks never hit Clerk.
     - Add `AbortSignal.any([request.signal, AbortSignal.timeout(25_000)])` to `ConvexHttpClient` fetch options in both `/api/hubspot/install` and `/api/hubspot/callback` (and use `client.mutation(api.hubspot.oAuth.start, ...)` per Stage 2A).
  3. **Buyer activity response cleanup:**
     - In `src/routes/api/buyer/activity/+server.ts:51-59`: call `await response.body?.cancel().catch(() => {})` on non-`clauses` / error responses where the body isn't read.
  4. **Single-pass ZIP scan for DOCX import (`src/lib/server/docx/import/package.ts:75-158`):**
     - Collapse the 3 separate `extract(input, ...)` passes over the up-to-10 MB `Uint8Array` into one `Unzip` pass that enforces `DOCX_MAX_EXPANDED_BYTES` while retaining needed XML parts (`[Content_Types].xml`, `_rels/.rels`, `word/_rels/document.xml.rels`, `word/*.xml`) in memory, cutting synchronous CPU time during `/template-setup/upload`.

- **Stage 3 Verification:** `npx convex codegen`, `npx tsc --project src/convex/tsconfig.json --noEmit`, `npm run test:ssr`, `npm run test:backend`, `npm run test:perf`, `npm run verify:loading-bundles`.

---

### Stage 4 — Client-Side Caching, Main-Thread Responsiveness & Interactive Latency

**Goal:** Eliminate IndexedDB `'readwrite'` lock contention, remove avoidable serial awaits on interactive flows, smooth unsliced main-thread stalls, and fix async/sync UI state races.

#### 4.1 Fix IndexedDB `'readwrite'` contention & serialization overhead
- **Files:** `src/lib/workspace/read-storage.ts`, `src/lib/contracts/snapshot-storage.ts`, `src/lib/playbook/state/template-authoring-session.svelte.ts`, `src/lib/contracts/snapshot-cache.ts`, and affected fixtures in `tests/client/caching.test.ts` / `tests/client/snapshot-storage-observer.ts`.
- **Changes:**
  1. **Switch all IDB reads to `'readonly'` transactions:**
     - `WorkspaceReadStorage.readTemplateSource` (`workspace-read-storage.ts:246`), `readTemplateDetail` (`L287`), and `SnapshotStorage.getVersion` (`snapshot-storage.ts:174`) use `'readonly'` transactions.
     - Queue `usedAt` touches in an in-memory `Map<string, number>` (keeping immediate recency accurate in memory for LRU decisions within the same session!) and flush them lazily in one batched `'readwrite'` transaction after startup paint + input cooldown (expose a `flushUsage()` method if `tests/client/caching.test.ts` verifies persisted `usedAt` ordering).
  2. **Batch multi-key detail reads:**
     - Add `readTemplateDetails(keys)` on `WorkspaceReadStorage` that reads up to 64 keys inside **one** `'readonly'` transaction instead of `TemplateAuthoringSession.readDetails` (`template-authoring-session.svelte.ts:1203-1209`) fanning out 64 concurrent transactions via `Promise.all`.
  3. **Remove double `encodedBytes` scans on read:**
     - In `workspace-read-storage.ts:556-617`, compute `bytes` once on write, persist it on the record, and validate the stored numeric bound on read instead of running recursive JS `encodedBytes(v)` twice on every read.
  4. **Eliminate `store.getAll()` on LRU eviction (`snapshot-storage.ts:216`, `workspace-read-storage.ts:362`):**
     - Add a lightweight `'meta'` object store (`{ key, bytes, usedAt, storedAt }`) updated atomically inside the same `'readwrite'` transaction as `put`/`delete`. LRU eviction reads only tiny metadata entries instead of deserializing up to 32 MB of cached template payloads into RAM. Bump the IDB schema version cleanly.

#### 4.2 Remove avoidable client serial awaits & Safari clipboard activation loss
- **Files:** `src/lib/buyer/state/links.svelte.ts`, `src/lib/components/contracts/RepWorkspace.svelte`, `src/lib/contracts/state/review-controller.svelte.ts`, `src/lib/auth/account-lifecycle.svelte.ts`, `src/lib/discussions/state/reads.svelte.ts`, `src/convex/discussions/lib/commands.ts`.
- **Changes:**
  1. **`BuyerLinkController.copy` (`src/lib/buyer/state/links.svelte.ts:35-127`):**
     - **Fast path:** When `this.currentToken()` already returns a live `string`, call `navigator.clipboard.writeText(buyerUrl(token))` synchronously inside the click handler (zero `capture.run` / async pre-hops).
     - **First-time creation path (Safari/WebKit safe):** Feature-detect `typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function'`. When supported, start the creation promise (`savePending` → `ensureLatest`), track `createdError` explicitly, and pass `new ClipboardItem({ 'text/plain': urlBlobPromise })` to `navigator.clipboard.write(...)` synchronously in the gesture. If creation itself fails, surface the **creation/save error** (never the opaque Safari clipboard rejection!); if creation succeeds and clipboard fails, surface `"Link created, but couldn't copy it. Try again."` Fall back to `navigator.clipboard.writeText` in Firefox / `jsdom` (`tests/components/viewer/buyer-link-bar-copy-snappiness.test.ts`).
     - Avoid the redundant second `client.query(api.contracts.contracts.state)` when `savePending()` already returns the updated `ContractState` (use its `stateRevision` directly).
  2. **Parallelize independent `checkDeal()` + `savePending()`:**
     - In `RepWorkspace.prepareSavedContract` (`RepWorkspace.svelte:135-150`) and `ContractReviewController` (`review-controller.svelte.ts:166-198`), run `checkDeal()` and `savePending()` concurrently via `Promise.all` before dispatching export/quote/approval.
  3. **Concurrent editor flush on sign-out / company exit:**
     - In `AccountLifecycle` (`account-lifecycle.svelte.ts:212-224, 301-309`), flush registered editors concurrently with `Promise.all(editors.map((editor) => editor.prepareToLeave()))` instead of awaiting sequentially in a `for` loop.
  4. **Parallel/wider batching in `DiscussionReads.flush` (`src/lib/discussions/state/reads.svelte.ts:53-59`, `src/convex/discussions/lib/commands.ts:248`):**
     - Raise `markSeen` batch cap from 20 to 100 on the server (or dispatch chunks of 20 concurrently via `Promise.allSettled`) so marking a thread read doesn't serialize multiple round-trips.

#### 4.3 Smooth main-thread stalls around the cooperative renderer
- **Files:** `src/lib/document/search/search-session.svelte.ts`, `src/lib/document/search/document-search.ts`, `src/lib/document/runtime/source.svelte.ts`, `src/lib/document/domain.ts`, `src/lib/document/pagination/LayoutProfileSurface.svelte`, `src/lib/document/pagination/profile-dom.ts`.
- **Changes:**
  1. **Debounce / slice document search indexing (`search-session.svelte.ts:103-164`, `document-search.ts:41-159`):**
     - Debounce `setQuery()` search/index execution (80–100ms, aligned with `REFRESH_DELAY_MS = 100`) or incrementally build `DocumentSearchCache` per page via `DocumentScheduler` slices so typing the first character in a large contract doesn't block the keystroke frame allocating two `SearchPoint` objects per character across all pages.
  2. **Replace full `JSON.stringify` equality checks safely (`source.svelte.ts:84-90`, `document-domain.ts:99-268`):**
     - In `DocumentSourceController.refreshContent()`, replace `JSON.stringify` on every concession toggle with a cheap canonical selection fingerprint (sorted `itemId=optionId` pairs).
     - In `DocumentDomain`, short-circuit via **reference identity** (`blocks === prevBlocks`, which holds for frozen immutable block arrays!) before falling back to structural comparison — do **not** key solely on `templateVersionId`, because live authoring drafts and test fixtures can pass distinct block arrays under the same version ID.
  3. **Bound `LayoutProfileSurface` DOM profiling bursts safely (`LayoutProfileSurface.svelte:92-195`, `profile-dom.ts:64-293`):**
     - Do **not** cache `getComputedStyle` by CSS class alone (descendants inherit font-weight/style/size from parent runs like `strong`, `em`, `ins`, `del`, headings, and table cells). Instead, key any computed-metric cache on the full ancestor tag/formatting signature (or read style once on the parent paragraph when descendants share identical inline formatting) and yield via `DocumentScheduler` between multi-pass table measurements when the 4ms slice budget is exceeded. Verify all geometry/pagination component & snappiness tests pass unchanged.

#### 4.4 Fix client async/sync state races & missing guards
- **Files:** `src/lib/settings/SettingsTextFieldCard.svelte`, `src/lib/components/contracts/RepWorkspace.svelte`, `src/lib/components/contracts/HubSpotRelink.svelte`, `src/lib/components/contracts/HubSpotUninstall.svelte`, `src/lib/contracts/state/review-controller.svelte.ts`, `src/lib/features/company-setup/csm-setup-call.svelte.ts`.
- **Changes:**
  1. `SettingsTextFieldCard.svelte:42, 67-99`: track explicit `dirty` state (mirroring `ContractSettings.svelte:29-33`) so incoming live Convex updates don't clobber `draftValue` mid-edit, and disable or guard `<TextInput>` while saving.
  2. `RepWorkspace.svelte:734-743` (`"Check status"`): add an in-flight guard (`checkingQuoteStatus`) and check component `active` + `session.transportGeneration` before writing `_quoteError`.
  3. `HubSpotRelink.svelte:48-79` and `HubSpotUninstall.svelte:51-83`: add `mounted` + `session.transportGeneration` (and `session.blocked` on uninstall) guards before mutating state or calling `onClose()`.
  4. `ContractReviewController` (`review-controller.svelte.ts:149-298`): enforce controller-level mutual exclusion across `deciding`, `requesting`, and `completionBusy` inside `decide()`, `requestApproval()`, and `resolveCompletion()`.
  5. `csm-setup-call.svelte.ts:44-46`: set `lastRevisit = Date.now()` *after* `api.csm.setupAppointments.revisit` resolves (not before), so failed calls can retry on the next focus/revisit instead of being suppressed for 60 seconds.

- **Stage 4 Verification:** `npm run test:client`, `npm run test:components`, `npm run test:perf`. Maintain affected IDB/caching/snappiness fixtures in `tests/client/` and `tests/components/` without weakening assertions.

---

### Stage 5 — Documentation Parity & Full Verification Gate

1. **Update living docs** to match the new end state:
   - `docs/data-model.md` (new indexes on `templateVersions`, `companyInvitations`, `hubspotQuotePushes`, `csmErasedInitialGuards`; new `discussionCleanupJobs` and `buyerExportFiles` tables; encrypted invitation token lifecycle on `emailDeliveries`).
   - `docs/deployment.md` (`INVITATION_TOKEN_ENCRYPTION_KEY` provisioning).
   - `docs/email-delivery.md` (collapsed `claimForDispatch`, `emailPool` + `onComplete`, async encrypted-envelope invitation dispatch).
   - `docs/hubspot.md` (`hubspotInteractivePool` vs `hubspotBackgroundPool`, direct single-item enqueue + bulk `pump`, OAuth refresh backoff, `hubspotOAuth.start` mutation).
   - `docs/lifecycle.md` & `docs/retention.md` (unified `recovery.sweep`, daily `clerk.reconcile`, 25s Clerk API timeouts, 5-minute `buyerExportFiles` expiry, durable discussion cleanup).
   - `docs/performance-checks.md` (updated verification summary and manual acceptance checklist).
2. **Run the complete verification gate:**
   ```sh
   npx convex codegen
   npx tsc --project src/convex/tsconfig.json --noEmit
   npm run verify
   npm run format:check
   ```
3. **Report accurately:** Explicitly list every automated suite/guarantee checked (`test:ssr`, `test:backend`, `test:client`, `test:components`, `test:perf`, `check`, `build`, `verify:loading-bundles`, backend `tsc`, `convex codegen`) and what remains unverified locally (live Loops/HubSpot/Cal.com/Clerk provider timing, Safari transient clipboard activation, real Vercel runtime timeouts, real IndexedDB multi-tab contention).
