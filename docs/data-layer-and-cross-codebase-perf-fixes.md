# Data Layer & Cross-Codebase Line-Level Perf & Cleanup Fixes

Summary of verified line-level performance and code-shortening fixes from auditing `src/lib/data/` (27 files, ~5,373 lines) and scanning the rest of `src/` for the same recurring patterns.

---

## Part 1: `src/lib/data/` — Performance Improvements

### 1.1 Reactivity & Query Subscriptions

1. **Prevent spurious Convex unsubscribe/resubscribe on identical args**
   - **Files**: `src/lib/data/state/read-query.svelte.ts:57-63`, `src/lib/data/state/read-paginated-query.svelte.ts:98-110`
   - **Issue**: `input` is a `$derived.by` returning a new `{ current, key }` object whenever `args()` re-runs. Because Svelte 5 compares `$derived` values by `===`, `$effect` tears down and re-subscribes the Convex query even when `key` (`JSON.stringify(current)`) is unchanged.
   - **Fix**: Split `key = $derived(parsed.key)` as a primitive and track only `key` in `$effect`/getters, reading `parsed.current` via `untrack`.

2. **Short-circuit `StartupDataProvider` effects before tracking `page` / `owner`**
   - **File**: `src/lib/data/components/StartupDataProvider.svelte:75-85`, `106-124`
   - **Issue**:
     - Lines `106-124`: The Home `$effect` reads `page.data.startup` and `page.route.id` before checking `initialRequest`, keeping a permanent `page` subscription on every non-`/contracts` cold load.
     - Lines `75-85`: The template retirement `$effect` reads `owner.account` and `owner.templateStartupRead()` before checking `if (!value) return;`.
   - **Fix**: Check `if (!initialRequest) return;` at the top of the Home `$effect`, and `if (!value) return;` immediately after `const value = templateData;` in the template retirement `$effect`.

3. **Memoize `useStartupHome()()` return object**
   - **File**: `src/lib/data/components/StartupDataProvider.svelte:198-201`
   - **Issue**: Allocates a fresh `{ ...value.home, sessionId, userId }` on every read, breaking `===` equality for downstream `$derived` / `$effect` callers.
   - **Fix**: Compute via `const startupHome = $derived.by(...)` and pass `() => startupHome` to `setStartupHome`.

4. **Drop reactive dependencies in `loadModule` once loaded & remove wrapper in `loadComponent`**
   - **File**: `src/lib/data/state/component-loader.svelte.ts:22-30`, `98-102`
   - **Issue**:
     - Lines `22-30`: `$effect` reads `generation()`, `retry`, and `enabled()` before checking `module`; once `module` is set (and `retrying` is `false`), those subscriptions remain live needlessly.
     - Lines `98-102`: `loadComponent` wraps `load` in `async () => ({ default: (await load()).default })` even though `loadModule` already wraps it in `Promise.resolve().then(load)`.
   - **Fix**: Put `if (module) return;` first in `$effect`, and pass `load` directly to `loadModule`.

5. **Eliminate avoidable allocations in paginated queries, retry eviction, connection proxy, and startup delivery**
   - `src/lib/data/state/read-paginated-query.svelte.ts:81, 162, 188, 247, 359-376, 420`:
     - Only build `page0Args` inside `if (isRetry || isReset)` and pass it directly to `waitForQueryEviction` (avoiding the second allocation inside `waitForPaginatedEviction`).
     - Hoist `const EMPTY_RESULTS: never[] = []` and `const noopLoadMore = () => false` to module scope (stabilizes `===` on empty `results` and avoids per-update closure allocations).
   - `src/lib/data/convex-read-retry.ts:50-60`:
     - Hoist `const udfPath = getFunctionName(query)` once and reuse the initial `baseClientOf(client)` between lines 58 and 59 (see Safeguards in Part 4 regarding keeping `baseClientOf(client)` inside the transition callback).
   - `src/lib/data/state/convex-connection.svelte.ts:22-32, 59-62`:
     - Pre-create the 4 wrapper functions (`query`, `mutation`, `action`, `close`) once in the constructor instead of on every property read.
     - Return early in `interrupt()` with `if (!this.pending.size) return;` to avoid allocating `new ConnectionInterruptedError()` (with stack capture) on idle `close()`/`replace()`.
   - `src/lib/data/startup/acquisition.ts:48`:
     - Guard `for (const listener of [...this.listeners])` with `if (this.listeners.size)`.

### 1.2 LocalStorage, Content Hints & IndexedDB

6. **Single-pass `localStorage` scan in `prunePersistentCaches()`**
   - **File**: `src/lib/data/persistent-cache-registry.ts:195-236, 456-465`
   - **Issue**: `prunePersistentCaches()` runs `recoverMalformedRecords()` then `listPersistentCaches()`, iterating all `localStorage` keys, decoding, re-encoding via `key(name)`, reading `getItem`, and running `JSON.parse` twice.
   - **Fix**: Share a single-pass `scanRegistry()` that reads `localStorage.getItem(storageKey)` directly into `parseRecord(name, raw)`, collecting valid entries and malformed names in one pass, then calling `deleteCache(name, true)` *after* the loop completes (see Safeguards in Part 4).

7. **Eliminate double `localStorage.getItem` reads, O(N) `storage` event scan, and double regex in `legacyName()`**
   - **File**: `src/lib/data/persistent-cache-registry.ts:103-118, 131-138, 275-276, 559-563, 625-626`
   - **Issue**:
     - `register()`, `deleteCache()`, and `discoverLegacyCaches()` each read the same `localStorage` key twice (`read`/`readRecord` + `localStorage.getItem(key(name))`).
     - The `storage` event listener allocates `new Set([...clients.keys(), ...owners.keys()])` and calls `encodeURIComponent` for every active cache on every matching event.
     - `legacyName()` runs the buyer regex twice (`.test()` + `.replace()`) and `.slice()`s before `.startsWith()`.
   - **Fix**:
     - Read `raw` once and pass it to `parseRecord(name, raw)`.
     - On `storage` events with `event.key !== null`, decode `name` once (with `try/catch` + canonical `key(name) === event.key` check) for an O(1) `clients.has(name) || owners.has(name)` check.
     - Hoist `legacyName()` regexes and `${deployment}:` to module constants, run `exec` once, and use `databaseName.startsWith(deploymentPrefix, match[0].length)`.

8. **Replace `JSON.stringify` keys & equality checks and cache `manifestKey` in `ContentManifest`**
   - **Files**: `src/lib/data/content-manifest.ts:36, 66-124, 153-185`, `src/lib/data/template-storage.ts:352`
   - **Issue**:
     - `address(store, key)` runs `JSON.stringify([store, key])` on every check and is called twice for the same `(store, key)` in `any()`, `has()`, `reject()`, and `mutate()`.
     - `contentManifestKey(this.registration.cache.databaseName)` (`encodeURIComponent`) is recomputed on every `read()` and `storage` event.
     - `mutate()` spreads `[...(result.additions ?? []), ...known]`, calls `Date.now()` per hint, does double Map lookups (`has` + `get`), and compares `JSON.stringify(records) === JSON.stringify(known)`.
   - **Fix**:
     - Use `${store}:${key}` (collision-free since `ContentHintStore` is a closed 4-value union without `:`), compute `address` once per method, and cache `manifestKey` in the constructor.
     - Hoist `const now = Date.now()`, use `const storeKeys = inventory.get(store)`, and compare `records` vs `known` with a direct 3-tuple loop.

9. **Trim hints before stringifying, share `TextEncoder`, and parse `document.cookie` once**
   - **Files**: `src/lib/data/content-hint-codec.ts:29-44, 74, 101-116`, `src/lib/data/content-hint-browser.ts:39-45, 116`
   - **Issue**:
     - `new TextEncoder()` is allocated per call in 3 places; `validHint` calls `Date.now()` twice per hint.
     - `writeContentHintCookie` copies `[...row.records]` before `.filter`, and runs `JSON.stringify` + `encodeURIComponent` + `.reduce(...)` on every trim iteration even while total count > 24.
     - `withdrawScope()` parses `document.cookie` twice when `revision` is undefined (`cookieScopes()` then `removeScope()`).
   - **Fix**: Share a module-level `const utf8 = new TextEncoder()`; pass a single `now = Date.now()` into `validHint`; drop the `[...]` spread; trim total records to `<= 24` before entering the stringify/encode size loop; parse `cookieScopes()` once in `withdrawScope()`.

10. **Short-circuit already-aborted parents in `ReadAttempt` & hoist validator key arrays**
    - `src/lib/data/attempt.ts:13-28`: Check `for (const parent of parents) if (parent?.aborted)` before creating `setTimeout` and attaching listeners to earlier parents.
    - `src/lib/data/immutable-source-storage.ts:38-69`, `src/lib/data/immutable-storage.ts:105-110`, `src/lib/data/template-storage.ts:789`: Hoist constant field/key arrays to module-level constants and replace `!['rep', 'buyer'].includes(...)` with direct comparisons.

---

## Part 2: `src/lib/data/` — Code Shortening & Simplification (~340–390 lines)

1. **Deduplicate IDB `open()`, `visitCursor`, and `result`/`idbValue` (~90–100 lines)**
   - **Files**: `src/lib/data/immutable-storage.ts:47-52, 143-226`, `src/lib/data/template-storage.ts:146-231, 811-834`, `src/lib/data/storage-maintenance.ts:36-64`
   - **Change**: Share `idbRequest`, `visitCursor`, and a low-level `openIdb` helper.
   - **Bonus bugfixes**: Replaces hardcoded schema `9` in `template-storage.ts:182` with `WORKSPACE_CONTENT_SCHEMA`, removes redundant inner `try/catch` (`181, 220-224`), and fixes two drift bugs in `template-storage.ts` (`this.opening = undefined` missing in the closed/invalid-lease `onsuccess` branch at line 206, and `openFailures`/`retryAt` not updated in the catch block at lines 220–228).

2. **Deduplicate query subscription/eviction/ownership boilerplate (~70–85 lines)**
   - **Files**: `src/lib/data/state/read-query.svelte.ts:19-25, 66-86, 110-116, 180-250`, `src/lib/data/state/read-paginated-query.svelte.ts:39-45, 115-136, 350-411`, `src/lib/data/startup/acquisition.ts:116-119`
   - **Change**: Export `transportOf(client)` once for all 3 files; extract the shared cleanup + retry-release + eviction-or-subscribe flow (keeping synchronous error handling — see Part 4); extract a local `isCurrentOwner()` inside each query hook (repeated 3× in `read-query`, 2× in `read-paginated-query`).

3. **Deduplicate `SavedStartupAcquisition` / `TemplateStartupAcquisition` & WeakMap registries (~50–60 lines)**
   - **File**: `src/lib/data/startup/acquisition.ts:125-146, 214-425`
   - **Change**: Share generic WeakMap register/set helpers and common `compact`/`full`/`released`/`assertActive`/`releaseCompact` lifecycle helpers.

4. **Collapse `StartupDataProvider.svelte` auth-snapshot & `untrack` repetition (~35–40 lines)**
   - **File**: `src/lib/data/components/StartupDataProvider.svelte:26-39, 89-94, 125-189`
   - **Change**: Extract a single `canUse(value, preview)` helper instead of repeating the Clerk snapshot + `startupScopeMatches` check 3×; combine the 7 initial `untrack(...)` calls into one; extract `savedRouteMatches()`.

5. **Collapse context boilerplate in `startup/data.ts` (~25–30 lines)**
   - **File**: `src/lib/data/startup/data.ts:13-72`
   - **Change**: Replace the 4 identical `Symbol` + `set*`/`use*` pairs with a small `nullableContext<T>(name)` helper and shared `() => null` fallback.

6. **Smaller cleanups & dead-code removal (~75 lines combined)**
   - Merge identical `value === undefined` and `!valid...(value)` branches in `immutable-storage.ts:316-325` and `template-storage.ts:245-254, 320-329` (~15 lines).
   - Hoist duplicated `trimStorageStore`/`this.trim` calls after `if/else` in `template-storage.ts:458-490` and `immutable-storage.ts:350-371` (~15 lines).
   - Export `isHex64`, `isUuid`, `fitsManifestLimit` from `content-hint-codec.ts`; extract `COOKIE_LOCK` and `removeScopeLocked` in `content-hint-browser.ts`; compute `templateDetailKey` (`template-storage.ts:398, 404`) and `sourceContentKey` (`immutable-source-storage.ts:256, 263`) once (~20 lines).
   - Simplify `isInvalidCursorError` (`read-paginated-query.svelte.ts:47-59`), remove unreachable `if (signal?.aborted)` (`convex-read-retry.ts:89-92`) and dead `cancelHold?.()` (`component-loader.svelte.ts:48`), collapse `holdRetryFeedback` branches (`convex-read-retry.ts:141-149`), simplify `number`+`natural` (`template-storage.ts:34-35, 722`), deduplicate `validSource` (`immutable-source-storage.ts:92-100, 134-143`), extract `validCache` (`persistent-cache-registry.ts:329-331, 357-359`), and drop the redundant `async/await` wrapper around `this.nativeTransaction(...)` (`immutable-storage.ts:237-255`) (~25 lines).

---

## Part 3: Cross-Codebase Recurring Fixes (Outside `src/lib/data/`)

### 3.1 `$effect` reading reactive dependencies before an early-return guard

Move early-return guards (`!enabled`, `!active`, `!opening`, `!documentLoadingPerfEnabled()`, etc.) to the top of each `$effect` so reactive subscriptions are dropped when inactive:

- **`src/lib/document/` (9 effects)**:
  - `src/lib/document/components/viewer/DocumentViewer.svelte`:
    - `370-389` & `416-428` (perf-logging effects stay subscribed to `highlightRects`, `pageElementsSnapshot`, `mountedPages` in production when perf logging is disabled)
    - `506-522` (reads stage/highlights before `!active || !sourceSelectionEnabled`)
    - `557-572` (reads 7 reactive values before `!active || !report`)
    - `1581-1594` (reads `profiler`/`snapshot` before `renderer.view === 'effective' || !interacting`)
    - `1792-1796` (reads `mountedPages` before `!tailPending`)
    - `1938-1941` (reads pagination state before `!viewer.pagesVisible`)
  - `src/lib/document/runtime/resources.svelte.ts:299-308` (reads/scans candidates before `!this.#canConstruct`)
  - `src/lib/document/runtime/navigation.svelte.ts:266-269` (reads `section()`/`identity()` before `!navigation || !owner || !active()`)
- **Other domains (11 effects)**:
  - `src/lib/contracts/components/ContractRoute.svelte:113-121` (also drops unused `accountViewer()` read)
  - `src/lib/contracts/components/NewContract.svelte:88-91`
  - `src/lib/csm/state/setup-call.svelte.ts:24-27`
  - `src/lib/discussions/state/session.svelte.ts:144-153`
  - `src/lib/discussions/components/DiscussionPanels.svelte:425-428`
  - `src/lib/auth/components/AccountGate.svelte:80-88`
  - `src/lib/auth/components/AuthBridge.svelte:187-193`
  - `src/lib/auth/components/EmailCodeFlow.svelte:58-63`
  - `src/lib/buyer/components/LinkActivityPanel.svelte:71-76`
  - `src/lib/ui/FloatingSurface.svelte:69-71`
  - `src/lib/workspace/components/WorkspaceScope.svelte:376-382`

### 3.2 `$derived` returning a fresh object literal tracked by `$effect`

Split primitive keys or stabilize references so `$effect` only re-runs on actual changes:

- `src/lib/csm/state/setup-call.svelte.ts:11-63` (`scope` allocates fresh `{ identity, membershipId }` on every `viewer()` change, tearing down and re-registering listeners)
- `src/lib/contracts/components/Contracts.svelte:215-222` (with `src/lib/workspace/components/WorkspacePresentationReporter.svelte:16-24` and `src/lib/workspace/state/presentation.svelte.ts:31-39` — `presentationRevision` emits a fresh object on any `list` change, failing `===` and wiping `this.painted`)
- `src/lib/contracts/components/CreationContractPreview.svelte:27-35` (`input` allocates a fresh `{ kind, blocks }` object, re-triggering `workspace.accept(input)` with identical data/error)
- `src/lib/document/components/viewer/DocumentViewer.svelte:1742-1767` (`firstPagesCandidate` allocates a fresh object + `.slice()` array on every progressive pagination append, firing both downstream `$effect`s at `1860` and `1932`)

### 3.3 `JSON.stringify(...)` for composite Map/Set keys & equality checks on hot paths

Replace with direct tuple/delimiter keys (where collision-free), nested Maps, or shallow field comparisons:

- **Document composition & pagination**:
  - `src/lib/document/compose/composition-artifacts.ts:40` (`familyKey` — 3-value union `'runs' | 'block' | 'blocks'`)
  - `src/lib/document/compose/compose.ts:346-349, 590-597, 711-720, 853-858, 879-886, 914, 948-956, 979`
  - `src/lib/document/pagination/prepare.ts:138`
- **Search & annotations**:
  - `src/lib/document/search/document-search.ts:97-110, 190`
  - `src/lib/document/annotations/readable-annotations.ts:16-22`
  - `src/lib/document/annotations/annotation-projection.ts:192`
  - `src/lib/document/annotations/review-anchors.ts:105, 307`
- **Document domain & runtime**:
  - `src/lib/document/domain.ts:136-143, 230, 241`
  - `src/lib/document/runtime/types.ts:68` (`samePreviewChanges`)
  - `src/lib/document/runtime/source.svelte.ts:86-92`
- **Playbook & discussions**:
  - `src/lib/playbook/document-overlay.ts:33, 63`
  - `src/lib/playbook/geometry-index.ts:314` & `src/lib/playbook/geometry.ts:99` (currently double-stringifies `playbookGeometryKey(facts)`)
  - `src/lib/discussions/components/DiscussionPanels.svelte:264-266, 285`

### 3.4 `new TextEncoder()` / `new TextDecoder()` allocated per call or in loops

Share a module-level `const utf8Encoder = new TextEncoder()` / `utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })` (leave `{ stream: true }` decoders in `http-body.ts:6` and `docx/import/xml.ts:120` per-stream):

- **Inside `for` loops (highest priority)**: `src/lib/document/binary.ts:64, 115`
- **Client per-call**: `src/lib/playbook/validation.ts:114`, `src/lib/playbook/state/template-authoring-session.svelte.ts:1377, 1492`, `src/lib/document/source/content-wire.ts:42`
- **Convex per-call (17 sites)**: `src/convex/discussions/lib/service.ts:12`, `src/convex/platform/operationReceipts.ts:33`, `src/convex/buyer/activity.ts:37`, `src/convex/buyer/links.ts:92`, `src/convex/templates/lib/sourceStorage.ts:13`, `src/convex/templates/lib/versionWrites.ts:83, 321`, `src/convex/platform/operator.ts:191, 314`, `src/convex/platform/lib/contentOmission.ts:44`, `src/convex/hubspot/oAuth.ts:28`, `src/convex/hubspot/recipients.ts:157`, `src/convex/hubspot/lib/api.ts:265, 370`, `src/convex/hubspot/lib/records.ts:71`, `src/convex/accounts/invitationLinks.ts:7`, `src/convex/email/lib/loops.ts:86`

### 3.5 Hot-loop inline arrays, unstable getters, eager `Error`, Proxy `.bind()`, and `Date.now()` in loops

- **Inline constant arrays/RegExps in hot loops**:
  - `src/lib/utils/json-bytes.ts:8` (`[8, 9, 10, 12, 13].includes(c)` inside per-character loop)
  - `src/lib/discussions/dom-anchor.ts:62, 115`
  - `src/lib/document/source/validate-source.ts:123`, `src/lib/document/source/content-validation.ts:79`, `src/lib/document/roles.ts:17`
  - DOCX import walkers: `src/lib/server/docx/import/document.ts:311, 320`, `src/lib/server/docx/import/xml.ts:34`, `src/lib/server/docx/import/docx.ts:195, 199, 249`, `src/lib/server/docx/import/references.ts:78-79` (compiles identical dynamic `RegExp` twice per field)
- **Getters returning fresh `{}` / `[]` on every read** (hoist empty constants or back with `$derived`):
  - `src/lib/discussions/state/read-state.svelte.ts:34-36` (`threads`)
  - `src/lib/workspace/components/WorkspaceScope.svelte:404-412` (`capabilities`)
  - `src/lib/buyer/state/seller.svelte.ts:48-50` (`discussionPolicy`, plus `src/lib/discussions/state/session.svelte.ts:130` & `src/lib/buyer/components/BuyerDiscussionSession.svelte:31`)
  - `src/lib/playbook/state/template-authoring-session.svelte.ts:547-562, 575-610` (`pendingPanel`, `selectionRequest`, `projectedStructure`)
  - `src/lib/playbook/state/authoring-controller.svelte.ts:215-219` (`selectedRanges`)
  - `src/lib/contracts/state/editors.svelte.ts:1172-1181` (`currentState`)
- **Eager `new Error()` / Proxy `.bind()` / `Date.now()` in loops**:
  - `src/lib/playbook/state/template-source.svelte.ts:690-691`: Only construct `new Error(...)` when `attempt` is not already settled.
  - `src/lib/buyer/components/LinkActivityPanel.svelte:49-58`: Avoid re-binding methods on every `Proxy` property read.
  - Hoist `const now = Date.now()` outside loops in `src/lib/buyer/state/activity.svelte.ts:356-358`, `src/convex/hubspot/quotes.ts:853-880`, `src/convex/hubspot/uninstall.ts:66-83, 113-115`, `src/convex/contracts/cleanup.ts:238-241`.

### 3.6 Duplicated Boilerplate

- **Shared Svelte context helper (`Symbol` + `set*`/`use*`)**: Deduplicates boilerplate repeated across 27 files outside `src/lib/data/` (`workspace/state/` × 11, `buyer/state/` × 4, `auth/` × 3, `contracts/state/` × 2, `playbook/state/` × 2, `integrations/state/` × 2, `ui/` × 2, `csm/state/` × 1).
- **Reuse `afterPaint(signal)`**: Replace hand-rolled `requestAnimationFrame` + `setTimeout(..., 0)` paint scheduling in `src/lib/document/runtime/scheduler.ts:145-153`, `src/lib/document/runtime/renderer.svelte.ts:426-452`, and `src/lib/document/components/viewer/DocumentViewer.svelte:1968-1978` with `afterPaint` from `src/lib/document/runtime/scheduler.ts:247-264`.
- **Deduplicate prepared-and-current check**: Collapse 3 identical copies in `src/lib/document/runtime/resources.svelte.ts:239-250, 367-377, 488-497`.
- **Deduplicate thread activation helpers**: Share `selectThread`/`activate` between `src/lib/discussions/components/DiscussionThread.svelte:28-40` and `src/lib/discussions/components/DiscussionRootCard.svelte:33-47`.

---

## Part 4: Explicitly Excluded & Implementation Safeguards

### Do NOT change
1. **Keep the `try/catch` around `waitForQueryEviction(...).then(...)`** (`read-query.svelte.ts:191-202`, `read-paginated-query.svelte.ts:369-382`): `waitForQueryEviction` is not `async` and calls `releaseStartupRouteReads()` / `hasCachedQueryError()` synchronously before creating its Promise.
2. **Keep `baseClientOf(client)` inside the transition callback in `waitForQueryEviction`** (`convex-read-retry.ts:94-96`): It re-checks `candidate.disabled || candidate.closed` so eviction resolves promptly if the client closes mid-wait.
3. **Keep `Promise.resolve().then(...)` in `lookupStorage()`** (`storage-lookup.ts:14-20`): Preserves the guarantee that synchronously aborting `signal` after calling `lookupStorage` prevents `lookup` from being invoked at all.

### Implementation safeguards
- **Single-pass `prunePersistentCaches()`** (`persistent-cache-registry.ts:195-236`): Collect malformed names during the `localStorage.key(i)` loop and call `deleteCache(name, true)` *after* the loop finishes so index positions don't shift mid-scan.
- **O(1) `storage` event lookup** (`persistent-cache-registry.ts:103-118`): Wrap `decodeURIComponent(event.key.slice(prefix.length))` in `try/catch` and verify `key(name) === event.key` before looking up `clients`/`owners`.

---

## Verification (When Implementing)

Per `AGENTS.md`, because these changes touch caching, scheduling, and query/startup code:
- Run `npm run test:perf` after each phase.
- Run `npm run verify` (targeted perf suite + type checks + production build) before finishing.
