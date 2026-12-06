# Accounts & Cross-Convex Code Quality and Performance Fixes

Prioritized summary of line-level performance and simplification fixes identified in `src/convex/accounts/` (all 24 files audited) plus the same patterns found in other `src/convex/` domains.

Items with negligible payoff or readability tradeoffs (such as wrapping pure buffered writes in `Promise.all`) were intentionally excluded and are listed at the bottom.

---

## Part 1: `src/convex/accounts/`

### High Priority

#### 1. Eliminate redundant `company` read + sequential `hubspotRemovals` read
- **File**: `src/convex/accounts/accounts.ts:176-180`
- **Problem**: `readSetupProgress` calls `lifecycle(ctx, access.companyId)` inside `Promise.all`, which re-reads the `company` document already loaded on `access.company` (`src/convex/hubspot/lib/installation.ts:13-15`), and then sequentially awaits `ctx.db.get('hubspotRemovals', state.removalId)`.
- **Fix**: Read `const removalId = access.company.hubspot?.removalId` directly (or via a pure helper on `access.company`) and fetch `installation` and `hubspotRemovals` in one `Promise.all`:
  ```ts
  const removalId = access.company.hubspot?.removalId;
  const [connection, removal] = await Promise.all([
  	installation(ctx, access.companyId),
  	removalId ? ctx.db.get('hubspotRemovals', removalId) : null
  ]);
  ```

#### 2. Drop wasted `deletedUsers` re-read after insert in `markDeleted`
- **File**: `src/convex/accounts/deletion.ts:297-309`
- **Problem**: `markDeleted` inserts a `deletedUsers` doc and immediately re-reads it with `await ctx.db.get('deletedUsers', markerId)` solely to pass it to `ensureCleanup`. When `!profile`, `complete` is `true` so `ensureCleanup` returns immediately after wasting that DB read. When `profile` exists, all fields needed to schedule cleanup (`_id: markerId`, `cleanupGeneration: 0`) are already known in memory.
- **Fix**: Remove the `ctx.db.get('deletedUsers', markerId)` call. When `profile` exists, call `scheduleCleanup` directly with `{ _id: markerId, cleanupGeneration: 0 }` (keeping `confirmAccountDeletion` sequential afterward).

---

### Medium Priority

#### 3. Eliminate double `companySetupState` read & duplicate upsert/query helpers
- **Files**:
  - `src/convex/accounts/lib/companySetupState.ts:4-52`
  - `src/convex/accounts/lib/invitationDeliverySummary.ts:30-37`
- **Problem**:
  - `companySetupState.ts` duplicates the `by_companyId` `.unique()` query 3 times (`L5-L8`, `L34-L37`, `L46-L49`).
  - `patchCompanySetup` always re-queries `companySetupState`, causing redundant reads in callers that already loaded the row (`invitationDeliverySummary.ts:35-36`).
  - `setSetupIntake` (`L17-L31`) duplicates `patchCompanySetup`'s patch-or-insert logic only because `patchCompanySetup` doesn't accept a pre-loaded row.
  - `completeInvitationDelivery` sequentially patches `companyInvitations`, reads `company`, calls `hasInvitedColleagues` (read #1 of `companySetupState`), and calls `patchCompanySetup` (read #2 of `companySetupState`).
- **Fix**:
  1. Extract `export function companySetupRow(ctx: QueryCtx, companyId: Id<'company'>)` and reuse it in `readCompanySetup`, `deleteCompanySetup`, and `patchCompanySetup`.
  2. Add an optional `existing?: Doc<'companySetupState'> | null` parameter to `patchCompanySetup` (`const row = existing === undefined ? await companySetupRow(ctx, companyId) : existing;`).
  3. Collapse `setSetupIntake` to `return patchCompanySetup(ctx, company._id, { setupIntake }, state.row);`.
  4. In `completeInvitationDelivery`, parallelize `[ctx.db.patch('companyInvitations', ...), ctx.db.get('company', invitation.companyId), companySetupRow(ctx, invitation.companyId)]` when `outcome === 'sent'`, then pass `setupRow` into `patchCompanySetup` when `company && setupRow?.colleaguesInvitedAt === undefined`.

#### 4. Eliminate double-patching `deletedUsers` & parallelize `resumeRecoveredCompany`
- **File**: `src/convex/accounts/deletion.ts:23-33`, `417-420`, `432-436`, `491-494`
- **Problem**: Three sites patch `deletedUsers` and immediately call `scheduleCleanup(ctx, marker)`, which patches the same `deletedUsers` doc a second time in the same mutation. `resumeRecoveredCompany` (`L491-L494`) also loops sequentially over up to 25 markers.
- **Fix**:
  - Add an optional `patch` argument to `scheduleCleanup(ctx, marker, patch?)` and merge it into the single `ctx.db.patch('deletedUsers', marker._id, { ...patch, cleanupJobId: jobId, cleanupGeneration: generation })`.
  - Use it on `L417-L420` (`{ successorCursor: candidates.continueCursor }`), `L432-L436` (`{ successorCursor: null }`), and `L491-L494`.
  - In `resumeRecoveredCompany`, parallelize across `markers` with `Promise.all(markers.map(...))`, keeping the `else` branch for `marker.complete === true` so already-complete markers still have `{ recoveryCompanyId: undefined }` patched.

#### 5. Defer `membershipForProfile` past early-return paths in `clean`
- **File**: `src/convex/accounts/deletion.ts:399-403`, `464-469`
- **Problem**: `membership` is fetched on `L399` but unused until `L464`, after 4 early-return paths (owned-company successor pagination, recovery hold, ownership transfer, and `csmBookings` batching), wasting a DB read on every intermediate pass.
- **Fix**: Move `membershipForProfile(ctx, profileId)` down to `L464` and run it in `Promise.all` with `ctx.db.get('profiles', profileId)`.

#### 6. Parallelize independent reads in `deletionOptions`
- **File**: `src/convex/accounts/deletion.ts:61-68`, `90`
- **Problem**: `membershipForProfile(ctx, profile._id)` and the `owned` company query both depend only on `profile._id`; `ctx.db.get('company', membership.companyId)` and `companyDeletion(ctx, membership.companyId)` both depend only on `membership.companyId`.
- **Fix**: Group into two `Promise.all` calls: `[membership, owned]`, then `[company, marker]`.

#### 7. Pass already-loaded `company.name` to `sellerAuthorName`
- **File**: `src/convex/accounts/companyInvitations.ts:107`, `262`
- **Problem**: `inbox` (`L107`) and `prepareDelivery` (`L262`) omit the 4th `companyName` argument when calling `sellerAuthorName`, triggering a redundant `ctx.db.get('company', companyId)` in `src/convex/accounts/lib/authorPresentation.ts:15` whenever the profile is missing or unnamed.
- **Fix**: Pass `company.name` on `L107` and `access.company.name` on `L262`.

#### 8. Parallelize independent read/scheduler pairs & capture `Date.now()` once in `prepareDelivery`
- **File**: `src/convex/accounts/companyInvitations.ts:189-256`
- **Problem**: Calls `Date.now()` 6 times (`L190`, `L191`, `L215`, `L223`, `L232`, `L234`), and sequentially awaits three independent pairs:
  1. `profiles` query (`L194-L197`) and `existing` invitation query (`L204-L209`)
  2. `removeDelivery` (`L226`) and `cancelJob` (`L227`)
  3. `createDelivery` (`L247-L251`) and `ctx.scheduler.runAt` (`L252-L256`)
- **Fix**: Capture `const now = Date.now()` once at the top and run each independent pair in `Promise.all`.

#### 9. Deduplicate & parallelize membership teardown (read-then-delete helpers)
- **Files**:
  - `src/convex/accounts/companies.ts:75-77`, `100-102`
  - `src/convex/accounts/deletion.ts:464-468`
  - `src/convex/accounts/companyDeletion.ts:251-254`
- **Problem**: `removeMember`, `leave`, and `deletion.clean` each sequentially await `deleteMembershipUiPreferences`, `deleteMembershipSetup` (both of which run indexed queries before deleting), and `ctx.db.delete('memberships', id)`. `companyDeletion.ts:251-254` also awaits `deleteMembershipSetup` and `deleteMembershipUiPreferences` sequentially per membership row.
- **Fix**:
  - Extract a shared `deleteMembership(ctx, membershipId)` helper using `Promise.all([deleteMembershipUiPreferences(ctx, membershipId), deleteMembershipSetup(ctx, membershipId), ctx.db.delete('memberships', membershipId)])`.
  - In `removeMember`, run `deleteMembership` in `Promise.all` with the profile lookup / pending invitation revocation branch (`L62-L74`).
  - In `companyDeletion.ts:251-254`, run `Promise.all([deleteMembershipSetup(ctx, row._id), deleteMembershipUiPreferences(ctx, row._id)])`.

#### 10. Remove redundant `Set` allocation & deduplicate reconciliation batch loop in `clerk.ts`
- **File**: `src/convex/accounts/clerk.ts:43-60`, `74-93`
- **Problem**:
  - `reconcileCompaniesPage` (`L90-L93`) allocates `new Set(batch)` on every batch iteration and checks `!batchSet.has(record.clerkId) || !existing.has(record.clerkId)`, even though `existingUsers(batch)` already guarantees `existing ⊆ batch` (`L28`).
  - `reconcileAccountsPage` (`L43-L60`) and `reconcileCompaniesPage` (`L74-L90`) duplicate the `CLERK_USER_BATCH_SIZE` chunking, `existingUsers` call, `missing` derivation, and nested `ACCOUNT_DELETION_BATCH_SIZE` `markMany` loop.
- **Fix**: Drop `batchSet` (check `!existing.has(record.clerkId) || record.requestedAt > cutoff` directly) and extract a local `markMissingIdentities` helper shared by both functions.

#### 11. Remove duplicate `*Data` validator/type aliases & single-use `.extend()` bases
- **Files**:
  - `src/convex/accounts/lib/invitationValidators.ts:33-82`
  - `src/convex/accounts/companyInvitations.ts:25-26`
- **Problem**: `invitationPreviewData`/`InvitationPreviewData` (`L46-L50`) and `invitationResolutionData`/`InvitationResolutionData` (`L74-L79`) are identical aliases of `invitationPreview`/`invitationResolution`; the `*Data` validator values are unused anywhere. Single-use locals (`previewDetails`, `resolutionAvailable`, `resolutionMembership`) omit `expiresAt` only to immediately call `.extend({ expiresAt })` once.
- **Fix**: Export only `invitationPreview`/`InvitationPreview` and `invitationResolution`/`InvitationResolution` (update imports in `companyInvitations.ts`), and inline `expiresAt` directly into each object validator.

---

### Low Priority (`src/convex/accounts/`)

- **`src/convex/accounts/profiles.ts:41`**: Reuse `access.profile` when `member.profileId === access.profile._id` in `colleagues` instead of calling `liveProfile(ctx, member.profileId)`.
- **`src/convex/accounts/companyInvitations.ts:35-41`, `128-129`, `142-152`**: Parallelize `cancelJob` + delivery lookup/removal in `cancelInvitation`; parallelize `[membershipForProfile, requireCompany]` in `accept`, and capture `const now = Date.now()` once in `accept`.
- **`src/convex/accounts/companyDeletion.ts:413-414`**: Parallelize `ctx.db.get('company', companyId)` and `deleteCompanySetup(ctx, companyId)` (keeping `ctx.db.delete('company', ...)` before `deleteUnownedFile` on `L416`).
- **`src/convex/accounts/companyDeletion.ts:60-83`, `249`, `354-360`, `371-377`**: Type `drainByCompany`'s `tables` as `readonly (keyof typeof companyQueries)[]`, reuse `companyQueries.memberships` on `L249`, and extract a `toDeletingRecord(marker)` helper for `pending` and `getDeleting`.
- **`src/convex/accounts/deletion.ts:154-157`, `373-376`**: Derive `ownsActiveHold` from `options.hold === 'deleting' || options.hold === 'inProgress'`, and remove the unused `const activityBudget = budget;` alias.
- **`src/convex/accounts/deletionActions.ts:28-31`**: Simplify `hasFreshReverification` to:
  ```ts
  const activeAge = factor2Age === -1 ? factor1Age : factor2Age;
  return activeAge !== -1 && activeAge < REVERIFICATION_MAX_AGE_MINUTES;
  ```
- **`src/convex/accounts/memberships.ts:25-35`**: Replace `else if (false !== args.collapsed)` with `else if (args.collapsed)` (or mirror `profiles.ts:78-82` with an early return).
- **`src/convex/accounts/lib/membershipSetupState.ts:4-13`, `32-38`**: Extract a local `membershipSetupRow` helper for the duplicated `by_membershipId` `.unique()` query.
- **`src/convex/accounts/lib/auth.ts:52-53`**: Combine the two consecutive `return null` guards into `if (!identity || !identity.email || identity.emailVerified !== true) return null;`.

---

## Part 2: Same Patterns in Other `src/convex/` Domains

### 1. Redundant `company` read via `lifecycle(ctx, access.companyId)` + sequential `hubspotRemovals` read
- **File**: `src/convex/hubspot/connections.ts:56-67`
- **Problem**: Exact mirror of `accounts.ts:176-180`. `access.company` is already loaded from `requireMembership(ctx)`, yet `lifecycle(ctx, access.companyId)` re-reads `company` and delays `hubspotRemovals` to a second `Promise.all`.
- **Fix**: Read `const removalId = access.company.hubspot?.removalId` directly and fetch `hubspotConnections` and `hubspotRemovals` in the first `Promise.all` (then only `otherAttachments` depends on `row`).

### 2. Insert immediately followed by `ctx.db.get` on the same ID
- **`src/convex/contracts/lib/cleanup.ts:31-42`**: Inserts `cleanupJobs` and immediately calls `job = await ctx.db.get('cleanupJobs', id)` just to pass it to `ensureCleanupScheduled`. Construct the object in memory with `{ _id: id, ... }` (matching `discussions/invalidation.ts:134-135` and `email/deliveries.ts:92-93`).
- **`src/convex/csm/bookings.ts:122-139`**: Inserts `calAvailabilityCache` with `refreshGeneration: 0`, immediately calls `ctx.db.get('calAvailabilityCache', cacheId)`, and then immediately patches that newly inserted row with `{ refreshGeneration: 1, refreshingSince: now }`. Insert with `refreshGeneration: 1` and `refreshingSince: now` directly when `!cache`, and only patch when `cache` already existed.
- **`src/convex/exports/contracts.ts:179-185`**: Builds `value`, inserts `wordExports`, immediately calls `ctx.db.get('wordExports', attemptId)`, and sequentially awaits `ctx.storage.getUrl(args.fileId)` after `recordDownload`. Pass `{ _id: attemptId, ...value }` (or only the fields `recordDownload` uses) and run `ctx.storage.getUrl(args.fileId)` in `Promise.all` with `recordDownload`.
- **`src/convex/platform/operator.ts:370-377`**: Inserts `templateSources`, patches `counters`, then immediately calls `ctx.db.get('templateSources', templateSourceId)` even though `{ ...templateSource, ...counters }` was already constructed on `L374`.

### 3. Sequential independent reads / storage calls
- **`src/convex/discussions/lib/service.ts:57-64`**: `authorView` awaits `sellerAuthorName(ctx, contract.companyId, profile)` and `ctx.storage.getUrl(profile.avatarId)` sequentially, and omits `companyName` even when `actor.access?.company.name` is already loaded. Run both in `Promise.all` and pass `actor.access?.company.name`.
- **`src/convex/templates/lib/release.ts:23-24`**: Run `requireCompany(ctx, companyId)` and `ctx.db.get('templateSources', pendingTemplateSourceId)` in `Promise.all`.
- **`src/convex/templates/authoringValidation.ts:52-56`**: Run `[requireCompany(ctx, companyId), currentPointer(ctx, companyId)]` in `Promise.all`, then `[ctx.db.get('templateVersions', versionId), ctx.db.get('templateSources', company.templateSourceId)]` in `Promise.all`.
- **`src/convex/contracts/lib/saving.ts:149-153`**: Replace the sequential `for (const deliveryId of staleDeliveryIds)` loop with `Promise.all` over the defined `staleDeliveryIds`.

### 4. Repeated `Date.now()` calls inside single handlers *(Low Priority)*
- Where multiple `Date.now()` calls occur in the same mutation handler (e.g., `src/convex/csm/bookings.ts`, `src/convex/hubspot/quotes.ts`, `src/convex/hubspot/uninstall.ts`, `src/convex/email/deliveries.ts`), capture `const now = Date.now()` once per handler for timestamp consistency and readability.

---

## Part 3: Intentionally Skipped

These items were reviewed and deliberately excluded from the fix list:

- **Pure-write `Promise.all`s in Convex mutations** (`companies.ts:89-90`, `companyDeletion.ts:294-297, 393-394`, `deletion.ts:188-208, 228-236, 248-249`): Convex buffers `patch`/`insert`/`delete` in the transaction without per-call read round-trips, so wrapping 2–3 pure writes in `Promise.all` adds noise for negligible latency gain.
- **Parallelizing `recoverOwner` (`companies.ts:111-132`)**: Infrequent internal operator recovery mutation; low leverage.
- **Merging 4xx refusal vs. ambiguous failure branches (`deletionActions.ts:93-116`)**: The two paths call different mutations, log different messages, and throw different user-facing errors; keeping them explicit is easier to audit in account-deletion code.
- **Hoisting `createClerkClient(...)` (`clerk.ts:15-18`)**: Synchronous JS object factory with negligible cost.
- **Composing `deletionValidators.ts` via `.pick()` / `.extend()`**: Stylistic only; flat `v.object({...})` definitions are easy to scan and lighter on TypeScript inference.
