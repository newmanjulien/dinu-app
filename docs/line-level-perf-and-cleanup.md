# Line-Level Performance & Code-Shortening Fixes

Concrete, non-architectural improvements identified in `src/lib/buyer/` (all 29 files audited) and matching systemic patterns verified across the rest of `src/`. Every item below has been checked against the source code for behavioral invariants.

---

## Part 1: `src/lib/buyer/`

### High Impact

1. **Hot-path buyer URL check allocates on every request** — `src/lib/buyer/urls.ts:8-19` (`perf` + `shorten`)
   - **Problem:** `isBuyerPath` runs on every HTTP request (`src/hooks.server.ts`) and layout render, unconditionally running `pathname.split('%25').map(decodeURI).join('%25')`, constructing a new `RegExp`, and allocating/discarding `{ token }`.
   - **Fix:** Guard the `%25`-preserving decode behind `if (pathname.includes('%'))`, hoist `buyerPathPattern` to module scope, and have `isBuyerPath` test without allocating `{ token }`.

2. **Throwaway `DocumentScheduler` allocation + redundant teardown in `BuyerContract`** — `src/lib/buyer/state/contract.svelte.ts:676-686, 954-1014` (`perf` + `shorten`)
   - **Problem:** `destroy()` calls `this.release()`, which destroys `this.scheduler` and allocates a brand-new `new DocumentScheduler()` (line 984), only for `destroy()` to immediately destroy it 3 lines later (line 1007). `this.toolsOwner = undefined` (line 1006) and `this.templateReads.clear()` (lines 683, 1011) are also redundant after `release()`.
   - **Fix:** Add `private release(recreateScheduler = true)` (passing `false` from `destroy()`), drop the redundant clears in `destroy()` and `setAccess(false)`.
   - **Invariant to preserve:** In `release()`, `disk?.retire()` / `templates.clear()` / `clearDocumentContent()` are intentionally gated on `!this.liveLinkObserved`, whereas `destroy()` runs unconditionally and calls `disk?.close()` / `templates.close()`. Keep that distinction intact.

3. **30s `ResizeObserver` recreation + self-triggering reflow loop** — `src/lib/buyer/components/LinkActivityPanel.svelte:65-97` (`perf`)
   - **Problem:** Every 30s when `now` ticks, `rows` runs `.filter()` and returns a new array reference even when no rows expired, tearing down and recreating the `ResizeObserver` and forcing 5 `getBoundingClientRect()` reflows. Additionally, `observer.observe(element)` watches the `<ul>` whose own `style:max-height` is mutated by `measure()`, creating a feedback loop.
   - **Fix:** Short-circuit `rows` to return `activity.data` directly when `activity.data?.every((r) => r.expiresAt > now)`, and remove `observer.observe(element)` (each visible `<li>` is already observed).

4. **Eager `JSON.stringify` on every document effect run** — `src/lib/buyer/components/BuyerDocument.svelte:94-120` (`perf`)
   - **Problem:** Runs `JSON.stringify(content.appliedOverlays)` eagerly at mount and on every `$effect` run even when `appliedOverlays` has the same reference, and `JSON.stringify(concessions)` even though `sameSelection` (with `a === b` fast-path) is already imported.
   - **Fix:** Track `acceptedOverlays` by reference and only compute/compare `JSON.stringify` when `content.appliedOverlays !== acceptedOverlays`; track `acceptedConcessions` and compare with `sameSelection` (resetting `acceptedConcessions = undefined` whenever `workspace.accept(...)` runs).

---

### Medium Impact

5. **Char-by-char `.includes()` loop in `isBuyerCode`** — `src/lib/buyer/token.ts:4-10` (`perf` + `shorten`)
   - **Fix:** Replace `for..of` + `buyerCodeAlphabet.includes(ch)` with a hoisted `new RegExp(\`^[A-Za-z0-9]{${buyerCodeLength}}$\`)` test (~5 lines saved).

6. **Unconditional `canonicalJson` in startup/display comparisons** — `src/lib/buyer/startup.ts:24-57` (`perf`)
   - **Fix:** Add `if (expected === actual) return true;` fast-paths to `sameBuyerDisplayState` and `sameBuyerReadIdentity`; compare flat `concessions` records directly in O(N) (`a === b`, key-count check, `Object.hasOwn` + `===`); short-circuit `appliedOverlays` on reference/length equality before `canonicalJson`.

7. **12+ array & 6 closure allocations per explanation on cache validation** — `src/lib/buyer/content-storage.ts:19-26, 34-40, 44-70` (`perf`)
   - **Fix:** Hoist the 5 key-name arrays to module scope, rewrite `exact()` with a `for..in` count + `for` loop (zero allocations), and move the O(1) `explanations` array/length check ahead of the full `validTemplate(...)` scan.

8. **DOM getter on every capture-phase `scroll` event + duplicated batch/flush logic** — `src/lib/buyer/state/activity.svelte.ts:27-38, 161-179, 200-255, 361-379` (`perf` + `shorten`)
   - **Fix:** Capture `const now = Date.now()` once and check the 60s cooldown *before* reading `document.visibilityState`. Unify `headClauses()` and `flush()`'s clause-run loop into `clauseCount(list, start = 0)`, guard `enqueue()` with `if (this.batchWait ...)`, deduplicate the two `this.send()` branches in `flush()`, and early-return `Promise.resolve()` in `waitForRetry` when `signal.aborted` (~15 lines saved).

9. **Redundant template wire clone & `Object.freeze`** — `src/lib/buyer/state/contract.svelte.ts:512-523` (`perf`)
   - **Fix:** Guard with `if (wire && readContent !== value)` since `admitTemplateContent` (lines 306-315) already created and froze the `templateWires` entry with `blocks: null` when `readContent === value`.

10. **Dead `listener.fail` field & duplicated guards/teardown** — `src/lib/buyer/state/contract.svelte.ts:103-106, 239-260, 295-303, 339-434, 480-504, 723-725, 803-875, 935-937, 964-966, 989-998` (`shorten`)
    - **Fix:**
      - Change `stateListeners` to `Set<(state: BuyerDocumentState) => void>` (`.fail` is never called) and extract local `isActive`, `markReady`, and `fail` helpers inside `subscribeState` (~28 lines saved).
      - Extract `clearLinkTimer()` and `stopLinkObservation()` shared by `retryLink()` and `destroy()`, and remove the dead `clearTimeout` at lines 368-369 (~15 lines saved).
      - Extract small helpers for `hasCurrentTemplate(...)`, `stillValid()` in `readStartupTemplate`, and `abortOpening()` (~21 lines saved).

11. **Unmemoized getters allocating objects / `JSON.stringify` per read** — `src/lib/buyer/state/seller.svelte.ts:48-64, 174-249` (`perf` + `shorten`)
    - **Fix:** Convert `discussionPolicy`, `accountIdentity`, and `identity` from plain getters to `$derived` class fields. Merge adjacent identical `if` checks at lines 174-181, delete dead `if (!token) fail()` at line 216, and return `changed` from `setPhase()` (~6 lines saved).

12. **Template re-invoking `capture()` on `busy`/`disabled` toggles** — `src/lib/buyer/components/CopyBuyerLink.svelte:27-51, 75, 101, 119` (`perf` + `shorten`)
    - **Fix:** Memoize `const hasAuthority = $derived(Boolean(capture()));` for `disabled={disabled || Boolean(busy) || !hasAuthority}`, and store the `operation` predicate directly as `let operationCurrent = $state.raw<() => boolean>()` instead of wrapping in `{ current }`.

13. **Tracked `onSession` prop in session lifecycle `$effect`** — `src/lib/buyer/components/BuyerDiscussionSession.svelte:24-45` (`perf`)
    - **Fix:** Move `session = current; onSession(current);` inside `untrack(...)` so an inline callback prop from `BuyerDocument.svelte:188` cannot recreate/destroy `DiscussionSession`. (Also drop single-use `contentRevision` `$derived` while editing.)

14. **Repeated `.trim()` + O(N) `.find()` on explanations** — `src/lib/buyer/components/BuyerDocument.svelte:67-89, 147, 156-165, 200, 203, 249` (`perf` + `shorten`)
    - **Fix:** Filter `.filter((item) => item.explanation.trim())` once inside `explanations` and derive `explanationsById = $derived(new Map(explanations.map((i) => [i.itemId, i])))` for O(1) lookup in `selected` and `onSelect`. Merge the two selection-clearing `$effect`s (lines 156-165) and pass `onDismiss={close}` directly.

15. **Over-broad reactive triggers & unconditional window listeners in `BuyerShell`** — `src/lib/buyer/components/BuyerShell.svelte:74-105, 139-201, 283` (`perf` + `shorten`)
    - **Fix:**
      - Change `firstPaintPassed` from `$state(false)` to plain `let firstPaintPassed = false;` (stops a wasted `$effect` rerun after first paint).
      - Extract `const currentEligible = $derived(!contract.linkRejected && linkView?.kind === 'current');` so unrelated `linkView` updates don't re-run the eligibility `$effect` and its `JSON.stringify`.
      - Extract `const buyerRefreshable = $derived(currentEligible && linkView.buyerRefreshable);` and attach `focus`/`visibilitychange` listeners inside the `$effect` only when `buyerRefreshable` is true, using a per-effect `let active = true` guard (set `false` on cleanup) so in-flight `requestBuyer` resolutions after teardown don't update `lastAcceptedAt`.

16. **Duplicated `UtilityRail` fallback states + per-render object allocation** — `src/lib/buyer/components/BuyerUtilityRail.svelte:9, 14-26` (`perf` + `shorten`)
    - **Fix:** Memoize `states` in a `$derived` returning `undefined` when `tools?.states` is absent so `UtilityRail` uses its identical built-in fallback (~7 lines saved). Pass `interactionOwner={tools?.owner}` directly.

---

### Low Impact (Quick Cleanups)

17. **`src/lib/buyer/activity-validators.ts:42-52`**: Merge the two `request.events.every(...)` passes in `validClauseBatch` into a single pass (~3 lines saved).
18. **`src/lib/buyer/tracking.ts:3-6`**: Hoist the two regex literals out of the arrow functions and drop unnecessary `/u` flags on ASCII patterns.
19. **`src/lib/buyer/activity-transport.ts:15-21`**: Collapse nested ternary duplicating `? value : null` (~5 lines saved).
20. **`src/lib/buyer/state/links.svelte.ts:44, 70-89, 110-118`**: Drop redundant `async`/`await` wrappers in `invoke`/`finish`, inline single-use `args`, and only re-check `reservation.needsSave` after the `query` await (~9 lines saved).
21. **`src/lib/buyer/components/LinkActivity.svelte:24-28`**: Simplify `open` to `$derived(Boolean(panel?.authority.current()))` (~3 lines saved).
22. **`src/lib/buyer/components/LinkActivityPanel.svelte:66, 170-174`**: Use `activity.error` directly and `{@const recordedAt = new Date(row.at)}` in the `{#each}` block (done alongside #3).
23. **`src/lib/buyer/components/BuyerLinkBar.svelte:44-52, 97`**: Inline single-use `runLink` wrapper and simplify line 44 to `() => (buyerLink ? buyerLink.token : buyerLink)`.

---

## Part 2: Matching Systemic Patterns Across the Rest of `src/`

### Pattern A: Plain `get ...()` getters on `.svelte.ts` classes doing allocations / `JSON.stringify` / `.filter()` on every read
Convert to `$derived` / `$derived.by` class fields (or avoid unnecessary allocations):

- `src/lib/integrations/state/hubspot-deals.svelte.ts:59-80` — `displayIdentity` and `identity` (currently 3 `JSON.stringify` calls per read of `identity`).
- `src/lib/playbook/state/template-authoring-session.svelte.ts:366-385, 547-610` — `projectedStructure` (`.filter`/`.map` + object spread per read), `pendingPanel`, `selectionRequest`, and hand-rolled cache in `hydratedDetails`.
- `src/lib/playbook/state/authoring-controller.svelte.ts:215-219` — `selectedRanges` (fresh `.filter()` array per read).
- `src/lib/contracts/state/editors.svelte.ts:304-313, 516-533, 1172-1181` — `readable`, `notice`, and `reserveForLink().currentState`.
- `src/lib/discussions/state/session.svelte.ts:197-206` — `viewer` (`{ ...viewer, name }` per read, triggered even by `viewerKey`).
- `src/lib/document/runtime/renderer.svelte.ts:261-263` — `retainedPageCount` (`new Set([...])` per read).
- `src/lib/contracts/state/review-controller.svelte.ts:83-90` — `decisionError` (`.find()` + object literal per read).
- `src/lib/auth/state/account-context.svelte.ts:196-201` — `sessionIdentity` (object literal per read).

### Pattern B: Eager `JSON.stringify` / `canonicalJson` without `===` fast-paths

- `src/lib/contracts/components/ContractCommentsView.svelte:76, 106-128` — direct twin of `BuyerDocument.svelte`; add reference fast-paths for `appliedOverlays` and `sameSelection` for `concessions`.
- `src/convex/contracts/lib/state.ts:93-101` & `src/convex/contracts/lib/directory.ts:39-43` — add `if (a === b) continue;` (or `!==` for primitives) before calling `canonicalJson(...)` twice per field.
- `src/lib/document/runtime/types.ts:58-71` — check `change === b[i] || change.replacement === b[i].replacement` before `JSON.stringify` in `samePreviewChanges()`.
- `src/lib/document/runtime/source.svelte.ts:86-93` — avoid deep `JSON.stringify` on every `setSelection()`/`accept()` when inputs haven't changed by reference.
- `src/lib/data/content-manifest.ts:168` — replace `JSON.stringify(records) === JSON.stringify(known)` with a length + tuple-element comparison loop.
- `src/lib/document/components/render/SourceText.svelte:41-48`, `src/lib/document/components/render/ReviewTags.svelte:56`, `src/lib/integrations/components/HubSpotDealPicker.svelte:67-100` — memoize or avoid redundant serialization on hot render paths.

### Pattern C: Lifecycle `$effect`s calling callback props outside `untrack(...)`
Wrap callback invocations (and their teardown/registration) in `untrack(...)` so inline arrow props in parents cannot cause unnecessary teardown/re-registration:

- `src/lib/document/components/tools/DocumentTools.svelte:95-113`
- `src/lib/document/components/tools/DocumentSearchTools.svelte:103-118`
- `src/lib/contracts/components/SavedDocumentFrame.svelte:108-120`
- `src/lib/contracts/components/ContractCommentsView.svelte:101`
- `src/lib/templates/components/TemplateWorkspace.svelte:158-166`
- `src/lib/contracts/components/RepWorkspace.svelte:869-911` (`onChrome`, `onBindings`)

### Pattern D: `ResizeObserver` churn, per-item observers & unthrottled scroll layout reads

- `src/lib/document/components/viewer/DocumentViewer.svelte:1792-1819` — avoid tearing down/recreating the `scroll` listener and `ResizeObserver` on every `mountedPages` batch, and coalesce scroll `getBoundingClientRect()` reads with rAF.
- `src/lib/discussions/components/DiscussionPanels.svelte:264-285, 521-526` — share a single `ResizeObserver` across cards instead of allocating one per card, and avoid per-card `JSON.stringify` inside the layout pass.
- `src/lib/contracts/state/visible-contracts.svelte.ts:35-86, 135-176` — don't run `closest(...)` on `scroll` events and throttle `publishCandidates()` layout reads (`getClientRects`, `getBoundingClientRect`, `querySelector`, `matches(':hover')`) with rAF instead of `queueMicrotask` on every capture-phase `window` scroll.
- `src/lib/document/components/layout/DocumentPanelRail.svelte:63-80` — rAF-coalesce `scroll` `getBoundingClientRect()` reads.
- `src/lib/document/components/layout/DocumentBottomBar.svelte:36-43` & `src/lib/workspace/components/chrome/AppHeader.svelte:36-40` — guard `root.style.setProperty(...)` against last written height to skip redundant style writes.

### Pattern E: Hot-path allocations, inline regexes & `Object.keys().every()` validators

- `src/lib/document/search/document-search.ts:41-59` — hoist `/\s/u`, fold per token (with ASCII fast-path) instead of per-character `toLocaleLowerCase()`, avoid per-character string concat and duplicate `{ ...location }` allocations.
- `src/lib/data/immutable-source-storage.ts:21-24` — replace `exact()` with allocation-free key count + loop and hoist the hex regex in `fingerprint()`.
- `src/lib/data/immutable-storage.ts:105-111`, `src/lib/data/content-hint-codec.ts:49-53`, `src/lib/document/source/content-validation.ts:78-79`, `src/lib/contracts/draft-values.ts:41-56` — hoist key arrays / `Set`s and inline regexes out of per-record validation loops.

### Pattern F: Teardown (`destroy()`) allocating throwaway objects or duplicating cleanup

- `src/lib/contracts/state/persistence.svelte.ts:442-448, 502-505` — don't allocate a throwaway `new AbortController()` via `replaceTransport()` inside `destroy()`.
- `src/lib/playbook/state/template-authoring-session.svelte.ts:2149-2164` — avoid running `syncSubscriptions()` via `discard()` on a disposed session and calling `retireReadRetry()` twice.
- `src/lib/discussions/state/session.svelte.ts:709-717` — remove duplicate field resets after `setActive(false)`.
- `src/lib/document/runtime/resources.svelte.ts:689-691` & `src/lib/document/search/search-session.svelte.ts:228` — call `.clear()` on teardown instead of allocating fresh `new Map()` / `new Set()`.

---

## Explicitly Excluded (Reviewed & Skipped)

- **`src/lib/buyer/state/query-deadline.svelte.ts`**: Has zero callers in `src/` or `tests/`. Dropping `const key = identity` would also silently break `$effect` tracking of `identity` unless `void identity;` is kept. Leave alone (or delete in a separate dead-code pass).
- **`src/lib/buyer/components/BuyerShell.svelte:80-137` (merging 5 `onMount` calls)**: Each returns its own teardown closure; merging adds cleanup-handle boilerplate for zero runtime gain.
- **`src/lib/buyer/activity-validators.ts:11-29` (reshaping `openOrActiveRequest`)**: Public Convex function arg validator (`src/convex/buyer/activity.ts:329`); ~7-line saving is not worth changing the runtime validator shape.
- **Standalone 1-line `$derived` aliases** (`BuyerDiscussions.svelte`, `BuyerDocumentHost.svelte`, `BuyerContractPage.svelte`): Not worth touching a file solely for 1–3 lines; only fold in if already editing the file.

---

## Suggested Phased Execution Order

1. **Phase 1 — `src/lib/buyer/` utilities & reactive state** (items 1–2, 5–11, 17–20)
   - *Verify:* `npm run test:perf` + `npm run check` (touches `content-storage.ts`, `contract.svelte.ts`, `startup.ts`). Review diff for `liveLinkObserved` / `retire` vs `close` invariants.
2. **Phase 2 — `src/lib/buyer/` UI components** (items 3–4, 12–16, 21–23)
   - *Verify:* `npm run check` and inspect `$effect` dependency lists / `untrack` boundaries.
3. **Phase 3 — Cross-codebase Svelte 5 getters, `untrack` callbacks & teardown** (Patterns A, C, F)
   - *Verify:* `npm run test:perf` + `npm run check` (touches `persistence.svelte.ts`, `editors.svelte.ts`, `resources.svelte.ts`). Check that no `$derived` class field introduces reactive cycles or side effects.
4. **Phase 4 — Cross-codebase serialization, `ResizeObserver`/scroll & hot-path allocations** (Patterns B, D, E)
   - *Verify:* `npm run verify` (`test:perf` + typechecks + production build). Double-check rAF cleanup on unmount for all updated scroll/resize listeners.
