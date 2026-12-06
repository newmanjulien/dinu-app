# HubSpot & Convex Performance and Code Cleanup Fixes

Summary of code-level performance and simplification fixes identified from auditing all 31 files in `src/convex/hubspot/` and scanning the rest of `src/convex/`, `src/lib/`, and `src/routes/` for the same patterns.

Items with semantic tradeoffs that should be skipped are listed at the end under **Intentionally Excluded**.

---

## Part 1: `src/convex/hubspot/` — High Priority

### 1. Delivery execution roundtrips (`delivery.ts` + `sender.ts`)
- **`src/convex/hubspot/sender.ts:350-401`**: `ctx.runQuery(internal.hubspot.delivery.data, { id })` runs unconditionally on every delivery even though `data` is only used when `event.kind === 'downloaded' && !event.fileId && event.attemptId`.
  - **Fix**: Move `delivery.data` (and its `!data` -> `settle('blocked')` check) inside the `event.kind === 'downloaded' && !event.fileId && event.attemptId` branch.
- **`src/convex/hubspot/sender.ts:370, 429`**: `await authority()` (`delivery.authorizeRead`, 4 DB reads) runs right before `delivery.dispatch`, which already enforces a strict superset of `authorizeRead` atomically inside the mutation.
  - **Fix**: Remove `await authority()` on lines 370 and 429 (keep `reserve()` before `delivery.dispatch`).
  - *Note*: On a rare lease-expiry race right before dispatch, this changes the settled `diagnostic`/`delay` from `settle('retry', ..., 60_000, 'Bounded delivery segment yielded')` to `settle('blocked')`; the final `status` computed by `deliveryMode` is identical.
- **`src/convex/hubspot/delivery.ts:139-155` & `src/convex/hubspot/sender.ts:86, 153-160`**: `claim` already loads `CredentialConnection` via `deliveryFacts(ctx, row)` and discards it; `sender.ts` immediately runs `connections.read` to fetch the same rows again.
  - **Fix**: Return `{ event, connection: facts.connection! }` from `claim` and remove the `connections.read` call in `sender.ts`.
  - *Note*: Update any unit tests calling `internal.hubspot.delivery.claim` directly for the new return shape.

### 2. Double `deliveryFacts` in `delivery.ts` `settle`
- **`src/convex/hubspot/delivery.ts:293, 354-377`**: `settle` calls `deliveryFacts(ctx, row)` (3–4 DB reads) and then unconditionally calls `deliveryFacts(ctx, updated)` a second time on line 377 for every non-positive outcome, even though only `args.outcome === 'reconnect'` mutates `hubspotConnections`.
  - **Fix**: Only re-run `deliveryFacts(ctx, updated)` when `args.outcome === 'reconnect'`; when `linkUnavailable` became `true`, pass `{ ...facts, linkValid: false }`; otherwise reuse `facts`.

### 3. Redundant reads in `deals.ts` (`operationOutcome`, `prepare`, `commit`, `list`)
- **`src/convex/hubspot/deals.ts:117-244`**: `operationOutcome` reads `credentialConnection(ctx, args.expectedConnectionId)` and `savedContracts` and discards both; `prepare` (line 151) re-queries `installation` + `attachCredentials`; `commit` (lines 167–183) recomputes `key`/`inputs` and re-reads `credentialConnection`.
  - **Fix**: Return `{ key, inputs, connection }` from `operationOutcome` when no prior outcome exists (safe because `installation()` enforces at most one `hubspotConnections` row per company via `by_companyId` `.unique()`). Reuse `connection` directly in `prepare`, and reuse `key`, `inputs`, and `connection` in `commit`. Keep `accessibleContractState` only in `commit` so `prepare` does not take on extra reads.
- **`src/convex/hubspot/deals.ts:441-449`**: `list` passes `candidates.map((deal) => deal.id)` to `pageEligibility` even when `search` is truthy (where `linked` is ignored on line 448).
  - **Fix**: Pass `dealIds: search ? [] : candidates.map((deal) => deal.id)` so search avoids 1–3 `hasOtherHubspotAssociation` index reads while preserving `pageEligibility`'s post-fetch membership/connection revocation check.

### 4. Sequential & redundant reads in `quotes.ts` (`gated`, `commit`, `enqueueQuote`, `pump`)
- **`src/convex/hubspot/quotes.ts:87-105`**: `gated` awaits `availableCompany` and `liveCompanyMember` (which queries `memberships.by_profileId`) sequentially, then runs a `Promise.all` that also fetches `ctx.db.get('memberships', row.membershipId)` and verifies `member.profileId === row.profileId && member.companyId === row.companyId`.
  - **Fix**: Replace `liveCompanyMember` with `liveProfile(ctx, row.profileId)` and fetch `availableCompany`, `liveProfile`, `ctx.db.get('memberships', row.membershipId)`, `ctx.db.get('savedContracts', row.contractId)`, and `contractCleanups` in a single `Promise.all`.
- **`src/convex/hubspot/quotes.ts:340-344, 384-397, 523-562`**:
  - `commit` re-reads the inserted `hubspotQuotePushes` row (line 340), calls `enqueueQuote` which re-runs `gated` (~6–7 reads despite `commit` already verifying everything), and then calls `ctx.db.get('hubspotQuotePushes', id)` again (line 343, even when `prior` was unchanged).
  - `pump` calls `gated` at line 527 and calls it a second time inside `enqueueQuote` at line 559.
  - **Fix**: Add an optional `skipGate = false` parameter to `enqueueQuote` (passing `true` from `commit` and `pump` after line 527), return the updated `Push` from `enqueueQuote`, and pass `prior` directly to `summary(...)` when non-null.

### 5. Serialized DB roundtrips in `recipients.ts`
- **`src/convex/hubspot/recipients.ts:36-53, 68-72, 115-127`**: `eligible` awaits `availableCompany` and `activeDestination` sequentially; `requestBuyerRefresh` chains `eligible` -> `coordinator`; `currentAttempt` chains `savedContracts` -> `availableCompany` -> `activeDestination` -> `coordinator`.
  - **Fix**: Change `coordinator` to take `contractId`, parallelize `availableCompany` + `activeDestination` in `eligible`, parallelize `eligible` + `coordinator` in `requestBuyerRefresh`, and in `currentAttempt` parallelize `savedContracts` + `coordinator` and validate `root`/`refresh` before calling `eligible`.

### 6. Serialized & duplicate credential lookups (`lib/credentials.ts`, `connections.ts`, `oAuth.ts`, `uninstall.ts`)
- **`src/convex/hubspot/lib/credentials.ts:36-38`**: `credentialConnection` awaits `ctx.db.get('hubspotConnections', id)` before `credentialsFor(ctx, connection._id)` even though `id` is already known.
  - **Fix**: Fetch both in `Promise.all([ctx.db.get('hubspotConnections', id), credentialsFor(ctx, id)])` and share a pure merge helper with `attachCredentials`.
- **`src/convex/hubspot/connections.ts:134-144, 161-170`**: `claimRefresh` and `refreshed` call `credentialConnection` (which reads `hubspotCredentials` and drops `_id`) and immediately call `credentialsFor` a second time to get `credentials._id`.
  - **Fix**: Fetch `ctx.db.get('hubspotConnections', args.id)` and `credentialsFor(ctx, args.id)` once in `Promise.all` and reuse `credentials`.
- **`src/convex/hubspot/connections.ts:56-67`**: `status` calls `lifecycle(ctx, access.companyId)` (re-reading `company`) even though `requireMembership(ctx)` already loaded `access.company`.
  - **Fix**: Use `access.company.hubspot` directly and fetch `hubspotConnections` + `hubspotRemovals` in one `Promise.all`.
- **`src/convex/hubspot/oAuth.ts:87-125`**: `commit` awaits `requireInstallAllowed` and the `hubspotConnections` query sequentially, and calls `credentialsFor(ctx, existing._id)` twice (lines 93 and 125).
  - **Fix**: Run `requireInstallAllowed` and the `hubspotConnections` query in `Promise.all`, read `credentialsFor` once before line 92, and reuse it for both the generation check and the patch/insert.
- **`src/convex/hubspot/uninstall.ts:243-260`**: `authorizeDelete` sequentially awaits `credentialConnection`, `availableCompany`, and `otherAttachments`, then calls `credentialsFor` a second time on line 259 when `args.tokens` is present.
  - **Fix**: Fetch `hubspotConnections`, `credentialsFor`, `availableCompany`, and `otherAttachments` in one `Promise.all` and reuse `credentials`.

---

## Part 2: `src/convex/hubspot/` — Medium Priority

- **`src/convex/hubspot/quotes.ts:262-302`** (`commit`): Run the 6 `by_canonicalKey_and_state` `.first()` dedup queries in `Promise.all` and pick the first non-null result in the same priority order.
- **`src/convex/hubspot/quotes.ts:628-643`** (`dispatch`): Check cheap synchronous `row` guards (`state`, `dispatchedAt`, `claim`, `leaseUntil`) before calling `gated(ctx, row)`.
- **`src/convex/hubspot/quotes.ts:161-185, 224-260, 421, 460`**: Extract shared receipt-replay and pushable-contract validation helpers used by both `prepare` and `commit`; hoist `const pumpState = v.union(...)`.
- **`src/convex/hubspot/quoteActions.ts:91-96`** (`send`): Run `ctx.storage.get(push.fileId)` and `connectionToken(ctx, data.connection)` in `Promise.all`.
- **`src/convex/hubspot/quoteRecovery.ts:27-35, 134-138`** (`data`, `resolve`): In `data`, check `push.state` before DB reads and parallelize `availableCompany` + `installation`; in `resolve`, parallelize `availableCompany` + `savedContracts`.
- **`src/convex/hubspot/lib/installation.ts:33-45, 47-68`**: Parallelize `'connected'`/`'reconnect'` queries in `otherAttachments` (faster on the common non-shared case), and parallelize `lifecycle` + `by_accountId_and_blocking` in `requireInstallAllowed`.
- **`src/convex/hubspot/deals.ts:299-312, 470-482, 495-511`**:
  - In `eligibility`, drop unused `attachCredentials` and parallelize `savedContracts` + `installation`.
  - In `checkTarget` and `unavailable`, check `env.HUBSPOT_ENABLED !== 'true'` (in `checkTarget`) and `!contract.hubspot` before loading `installation`/`attachCredentials`.
- **`src/convex/hubspot/delivery.ts:125-138, 178-197, 207-220, 233-244`**: Short-circuit on `env.HUBSPOT_ENABLED`/`env.HUBSPOT_DELIVERY_ENABLED` before DB reads in `claim`, `authorizeRead`, and `dispatch`; parallelize `availableCompany` + `credentialConnection` in `authorizeRead` and `checkpoint`.
- **`src/convex/hubspot/lib/deliveryPolicy.ts:14-34`**: Skip `contractDirectory`/`savedContracts` lookup when `event.linkUnavailable` is truthy, and parallelize it with `credentialConnection` otherwise.
- **`src/convex/hubspot/lib/attachments.ts:34-56`**: Accept optional `attachmentUntil` in `prepareActivity`/`activity` to write it on initial insert, and return `baseExpiry` immediately when `!attempt.fileId` (still patch on replay if an existing event's `attachmentUntil` needs extending).
- **`src/convex/hubspot/oAuth.ts:112-149`**: Compute the final `quotes` object before `insert`/`replace` so `hubspotConnections` is written once instead of twice.
- **`src/convex/hubspot/operations.ts:35-52`**: Pass `{ ...event, ...changes }` to `enqueueDelivery` instead of re-reading `hubspotEvents` via `ctx.db.get`.
- **`src/convex/hubspot/uninstall.ts:167-170, 197-211` & `src/convex/hubspot/lib/removals.ts:55-87`**: Return the updated `removal` (or `null`) from `advanceProvider` so `progress` doesn't re-read it; parallelize `credentialConnection`, `availableCompany`, and `otherAttachments` in `claimProvider`.
- **`src/convex/hubspot/lib/removals.ts:29-30, 44-50`**: Parallelize `lifecycle` + `otherAttachments`; fold `disableQuotes` into the single `hubspotConnections` patch; run the `hubspotConnections` patch, `company` patch, and `scheduleRemoval` in `Promise.all`.
- **`src/convex/hubspot/lib/oAuth.ts:15-19`**: Run `requireInstallAllowed` and the `hubspotConnections` query in `Promise.all`.
- **`src/convex/hubspot/cleanup.ts:96`**: Replace sequential `for ... await ctx.db.delete` over up to 50 expired states with `Promise.all`.
- **`src/convex/hubspot/lib/api.ts:43-65`**: Simplify `tokenExchange` using `record(await response.json())`, dropping redundant `in` checks and computing `expiresAt` once.

---

## Part 3: `src/convex/hubspot/` — Low Priority

- **`src/convex/hubspot/quotes.ts:599-624, 726-730, 753-762, 853-891`** & **`src/convex/hubspot/quoteActions.ts:234-236`**:
  - In `start`, parallelize `availableCompany` + `installation` for `'verifying'`, and call `attachCredentials` before patching `leaseUntil`/`dueAt`.
  - In `settle` and `check`, pass `{ ...row, ...changes }` instead of calling `ctx.db.get`.
  - Capture `const now = Date.now()` once per loop/block in `expire` and `send`'s catch block.
- **`src/convex/hubspot/uninstall.ts:225-227, 281-285, 377`** & **`src/convex/hubspot/lib/removals.ts:118-124`**:
  - Reuse `credentialFields.pick('accessToken', 'refreshToken', 'expiresAt')` in `authorizeDelete`.
  - Remove dead `removal.provider === 'shared'` branch in `providerResult`.
  - Parallelize `scheduleRemoval` calls in `resume`, and parallelize `deleteCredentials` + `ctx.db.delete('hubspotConnections', ...)` in `finishRemoval`.
- **`src/convex/hubspot/lib/api.ts:317-319`**, **`src/convex/hubspot/lib/records.ts:24-38, 69-85`**, **`src/convex/hubspot/sender.ts:402-409`**:
  - Hoist the association-categories array to a module-level `Set` in `lib/api.ts`.
  - Hoist `new TextEncoder()` and fast-path short strings in `boundActivityDetail`; parallelize `activeDestination` + `by_key` in `prepareActivity` when `options.knownActive === undefined`.
  - Hoist the static `verbs` map to module scope in `sender.ts`.
- **`src/convex/hubspot/oAuth.ts:48-58, 77-86`**, **`src/convex/hubspot/delivery.ts:24-57, 135-136, 185-186, 241-242, 328, 339`**, **`src/convex/hubspot/lib/deliveryQueue.ts:13-14`**, **`src/convex/hubspot/cleanup.ts:77-86`**, **`src/convex/hubspot/deals.ts:28`**:
  - Extract shared `assertOAuthState` helper in `oAuth.ts`.
  - Hoist `pumpStatus` validator, share a `deliveryEnabled()` helper, and cache `observationExpired(row, now)` in `delivery.ts`.
  - Return `budget.drain(...)` directly in `cleanup.ts`.
  - Remove unused `readDeal` import in `deals.ts`.

---

## Part 4: Same Patterns Outside `src/convex/hubspot/`

### 1. Sequential `for ... await` loops over bounded DB/storage/scheduler batches
- **`src/convex/platform/recovery.ts:74-94`**: Parallelize independent `.first()` probes across `recoveryStates` and `probes` before scheduling.
- **`src/convex/contracts/lib/saving.ts:149-153, 185-189`**: Parallelize stale `emailDeliveries` lookup/removal and the `ctx.db.insert('hubspotEvents', ...)` batch.
- **`src/convex/exports/contracts.ts:209-216`**: Parallelize patch + `ctx.storage.delete` over up to 20 expired exports.
- **`src/convex/platform/storageOwnership.ts:55-58`**: Parallelize `ctx.db.delete` + `ctx.storage.delete` over up to 25 expired uploads.
- **`src/convex/templates/setup.ts:545-557, 571-575`**: Parallelize `['pending', 'deleting']` `.first()` probes and `ctx.scheduler.runAfter` across `result.page`.
- **`src/convex/accounts/deletion.ts:287-297`**: Parallelize independent tombstone patches + `cleanupJobs` lookups/patches/scheduling per batch.
- **`src/convex/discussions/invalidation.ts:114-121, 190-196, 261-268`**, **`src/convex/accounts/deletion.ts:265-271`**, **`src/convex/email/deliveries.ts:416-425`**: Consider `Promise.all` (with per-item `.catch` for subtransactions) where independent items do not contend on the same documents.

### 2. Post-write `ctx.db.get` re-reads (and insert-then-patch)
- **`src/convex/templates/lib/sourceStorage.ts:99-103`**: Inserts each `templateSourceChunks` row sequentially and immediately calls `ctx.db.get` just to compute `documentBytes(saved)`. Parallelize inserts and avoid re-reading if byte accounting can use the inserted payload + system field overhead (or parallelize the `get`s if exact stored bytes are required).
- **`src/convex/exports/contracts.ts:179-184`**: Inserts `wordExports`, immediately re-reads via `ctx.db.get`, then patches `expiresAt` back onto the same row.
- **`src/convex/contracts/contracts.ts:420-430`**: Inserts `contracts`, then immediately re-reads via `ctx.db.get` to build `contractFromRoot(...)`.
- **`src/convex/platform/operator.ts:370-380`**: Inserts `templateSources`, patches `counters`, immediately re-reads via `ctx.db.get`, then runs a sequential `for (const item of items)` `createAuthoringItem` loop.

### 3. Per-call `new TextEncoder()` allocations
Hoist a module-level `const encoder = new TextEncoder()` in:
- **Convex**: `src/convex/accounts/lib/invitationTokens.ts:13`, `src/convex/buyer/activity.ts:37`, `src/convex/buyer/links.ts:95`, `src/convex/discussions/lib/service.ts:12`, `src/convex/email/lib/loops.ts:86`, `src/convex/platform/lib/contentOmission.ts:44`, `src/convex/platform/operationReceipts.ts:32`.
- **`src/lib/`**: `src/lib/data/content-hint-browser.ts:116`, `src/lib/data/content-hint-codec.ts:29,74`, `src/lib/document/binary.ts:64`, `src/lib/playbook/state/template-authoring-session.svelte.ts:1377,1492`, `src/lib/playbook/validation.ts:114`, `src/lib/server/docx/import/docx.ts:173`.

---

## Intentionally Excluded

- **Skipping `pageEligibility` completely on `deals.ts` search (`deals.ts:441-449`)**: Would drop post-fetch membership/connection revocation validation. Use `dealIds: []` instead (covered above).
- **Swapping `nextCursor(data)` into `resolveRecipient` (`lib/api.ts:327-340`)**: `nextCursor` treats explicit `null` as end-of-pages, whereas `resolveRecipient` strictly rejects `null` with `HubSpotError(502)`.
- **Parallelizing `requireMembership`/`requirePermission` with DB reads (`oAuth.ts:43-47, 75-76`, `uninstall.ts:28-29`)**: Weakens the "auth gate first" invariant for negligible gain on rare mutations.
