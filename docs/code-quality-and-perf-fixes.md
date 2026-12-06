# Line-Level Performance & Code Simplification Fixes

Vetted list of line-level performance and code-shortening improvements from the `src/lib/contracts/` audit and the follow-up scan across the rest of `src/`. All items below are non-architectural and preserve existing behavior and invariants.

---

## Part 1: `src/lib/contracts/`

### Pure Utilities & Caching

#### `src/lib/contracts/approval.ts`
- **`L23-L32`** — Replace the `switch` in `availableReviewDecisions` with a module-level `Record<ReviewStatus, readonly ReviewDecision[]>` lookup table to avoid allocating a new array on every call.
- **`L35-L48`** — In `deriveReviewTags`, early-return `[]` when `concessions.length === 0`, and populate `byId` in a single `for` loop filtering `item.approvalPolicy.kind === 'required'` (eliminating the `items.map(...)` tuple array and skipping non-required items).

#### `src/lib/contracts/draft-values.ts`
- **`L28-L36`** — In `validSelections`, iterate `Object.keys(value)` instead of `Object.entries(value)` to avoid `N` `[k, v]` tuple allocations and check `keys.length > MAX_PLAYBOOK_ITEMS` first.
- **`L38-L58`** — Hoist the inline whitelist arrays (`['id', ...]` and `['version', ...]`) inside `Object.keys(value).every/some(...)` to module-level `Set`s (`REQUEST_KEYS`, `DRAFT_KEYS`).
- **`L51-L68`** — Combine the two `if` guards in `readDraft` and run cheap scalar checks (`version`, `conflict`, `baseStateRevision`) before `Object.keys(value)`.

#### `src/lib/contracts/home-page.ts`
- **`L78-L83`** — In `matchingHomeRows`, fast-path empty/whitespace queries (`if (!trimmed) return rows;`) and compute `const title = row.title.toLocaleLowerCase()` once per row outside `words.every(...)` instead of once per word.

#### `src/lib/contracts/optimistic.ts`
- **`L13-L22` & `L32-L41`** — In `optimisticRename` and `optimisticRemove`, skip calling `store.setQuery(api.contracts.contracts.home, {}, ...)` when `args.id` is not on page 1 (or when the trimmed title is unchanged).

#### `src/lib/contracts/snapshot-cache.ts`
- **`L265-L271`** — In `backgroundCandidates`, replace the 3-pass `filter`/`filter`/`filter` + spread with a single `for...of` loop populating `queued` (urgent first, non-urgent buffered in one `deferred` array).
- **`L583-L584`** — Memoize the `JSON.stringify(snapshot).length * 2` byte estimate in a `WeakMap<TemplateContent, number>` so re-remembering an already-retained `TemplateContent` after eviction doesn't re-serialize multi-MB prose.
- **`L690-L702`** — In `fetchFull`, hoist `const confirmed = entry?.data ?? result` outside the `for (const listener of this.listeners)` loop (avoiding repeated `this.entries.get(id)` lookups) and collapse the 3 `result.status` checks.
- **`L744-L756`** — In `pump()`, replace the 3 collection spreads (`[...this.flights.values()].filter(...)`, `[...this.queued].some(...)`, `[...this.displaced].find(...)`) with direct `for...of` loops that short-circuit immediately.
- **`L787-L794`** — Replace `void states.then(() => {}, () => {}).finally(cleanup)` with `void states.then(cleanup, cleanup)` to avoid allocating an extra Promise chain.

---

### Reactive State (`src/lib/contracts/state/`)

#### `src/lib/contracts/state/visible-contracts.svelte.ts`
- **`L35-L47`** — In `visible(node)`, check `!node.isConnected || (observer && !intersecting.has(node))` *before* reading layout, drop redundant `getClientRects().length` (`rect.width > 0 && rect.height > 0` already rejects unrendered/0×0 elements), and hoist `window.innerWidth`/`window.innerHeight` when called in loops.
- **`L59-L85`** — In `publishCandidates()`, replace the two `.sort()` passes and 4 intermediate arrays with one loop + a single `.sort()` using `compareDocumentPosition` only as the tie-breaker, then collect `ranked` and `promotedIds` in one pass.
- **`L135-L168`, `L174-L175`, `L198-L199`** — Gate `.closest('a[data-contract-destination]')` and `.closest('article')` behind `if (activation)` so `scroll` and non-activation key/pointer events don't walk the DOM. Extract `INTERACTION_EVENTS` constant and unify the 4 modifier-key checks.
- **`L186-L190`** — In `warm(id)`, replace `[...cards].some(...)` with a direct `for (const [node, card] of cards)` loop.

#### `src/lib/contracts/state/draft-recovery.svelte.ts`
- **`L51-L70`** — Extract a non-cloning `private peek(): ContractDraft | null` so `hasStoredIntent` doesn't run `structuredClone()` just to check truthiness, `read()` skips `structuredClone(null)`, single `Map.get()` replaces `has` + `get`, and `sessionStorage` misses early-return before `JSON.parse`.
- **`L103`** — Change `for (const key of user.memory.keys())` to `for (const [key, value] of user.memory) if (value)` to skip discarded (`null`) drafts before key decoding and `DraftJournal` construction.

#### `src/lib/contracts/state/idempotent-action.svelte.ts`
- **`L4-L9`, `L58`, `L91-L95`** — Remove write-only dead field `Pending.uncertain` and the entire `catch (error)` block whose only job was setting it (update the JSDoc on `L14` accordingly).

#### `src/lib/contracts/state/persistence.svelte.ts`
- **`L32-L38`, `L152`, `L212`, `L236`, `L280`, `L296`** — Derive `private confirmedChoices = $derived(concessionSelectionMap(this.confirmed.concessions))` once instead of rebuilding it in 6 places (including every `setOption()` call).
- **`L141-L151`** — In `setOption()`, check `this.choices[itemId]` in O(1) before shallow-cloning `{ ...this.choices }` and remove the redundant `sameSelection(next, this.choices)` call.
- **`L129-L138` & `L453-L460`** — Extract a `private draftSnapshot(): ContractDraft` helper shared by `record()` and `restartTransport()`.
- **`L213-L217`, `L240-L244`, `L426-L429`** — Reuse existing `this.clearDraftToConfirmed(); this.request = null;` in `accept()`, `restore()`, and `useConfirmedState()`.
- **`L375-L388`** — Call `workBlockFromError(cause)` once, drop the `!` assertion, and unify the duplicated `this.fail(convexErrorMessage(...))` calls.

#### `src/lib/contracts/state/review-controller.svelte.ts`
- **`L94-L119`** — In `reconcile()`, only build `tagsById` when `(!this.deciding && this.decisions.size > 0) || this._decisionError !== null`.
- **`L120-L137`** — Replace duplicated staleness checks with `if (this._requestError && !this.requestError) this._requestError = null;` and `if (this._completionError && !this.completionError) this._completionError = null;`.
- **`L149-L160`** — In `decide()`, check the cheap boolean guards (`!this.active || !this.available || this.deciding || !this.options.canReview()`) before calling `this.options.tags().find(...)`.

#### `src/lib/contracts/state/editors.svelte.ts`
- **`L147-L161`** — In `ContractMetadataRead.start()`, call `this.stop()` inside the `abort` listener instead of duplicating the 6-line teardown sequence.
- **`L304-L313` & `L516-L533`** — Convert `readable` and `notice` from plain getters (which allocate fresh objects on every read) to `$derived` / `$derived.by` fields.
- **`L771-L791`** — Remove the redundant `if (!this.current(attempt)) return false;` (no `await` since `L771`) and pass `latest` directly instead of `this.metadata ?? latest`.
- **`L1021-L1028`** — In `retainMetadata()`, avoid `set` → `delete` → `set` on cache miss (`if (entry) this.metadataReads.delete(id); else entry = ...; this.metadataReads.set(id, entry);`).
- **`L1042-L1048`** — In `trimMetadata()`, replace `[...this.metadataReads].filter(...).slice(...)` with a direct count + `for...of` eviction loop (zero allocations when `unpinned <= 4`).
- **`L1092-L1094`** — Iterate `this.entries` directly instead of copying `[...this.entries]`.
- **`L1187-L1192`** — Rewrite `ContractEditors.notices` with a plain loop instead of `.flatMap((entry) => notice ? [notice] : [])`.
- **`L1267-L1270`** — Combine the two sequential `.filter()` passes in `savePending()` into a single `.filter()`.

---

### UI Components (`src/lib/contracts/components/`)

#### `src/lib/contracts/components/Contracts.svelte`
- **`L169-L192`** — Replace the per-card `$effect.root()` + `$effect()` inside the `observe` action with a `Map` of mounted nodes + a single `$effect` watching `contribution`.
- **`L193-L198` & `L215-L222`** — Read `!liveCurrent` directly instead of `list.pending` so `contribution?.present(...)` and `presentationRevision` don't re-run on unrelated `list` field changes.

#### `src/lib/contracts/components/ContractsFrame.svelte`
- **`L70-L87`** — Early-return `if (!value) return null;` in `preview = $derived.by(...)` before reading `owner.account` and evaluating the 8-branch condition.

#### `src/lib/contracts/components/ContractCommentsView.svelte`
- **`L76`, `L103-L129`** — Remove `appliedOverlaysKey = $derived(JSON.stringify(appliedOverlays))` and `JSON.stringify(concessions)`. Track `acceptedItems = untrack(() => editor.snapshot?.items)` and `acceptedConcessions: Record<string, string> | null = null` (must initialize to `null` so initial mount still calls `workspace.source.setSelection(concessions)`), comparing `items !== acceptedItems` and `!acceptedConcessions || !sameSelection(concessions, acceptedConcessions)`.
- **`L176-L198`, `L300-L304`** — Extract `discussionsEnabled = $derived(!paused && interactionAdmitted && !session.blocked)` and `viewerActive = $derived(active && interactionAdmitted)`. Move `discussionsEnabled` inside `untrack(...)` in the `transportGeneration` `$effect` (`L181-L190`).
- **`L246-L252`, `L264`** — Call `close(false)` instead of duplicating its body, and pass `onDismiss={close}` directly.

#### `src/lib/contracts/components/ContractRoute.svelte`
- **`L115`** — Delete unused `const account = accountViewer();` so the `$effect` doesn't subscribe to unrelated `accountViewer()` updates.
- **`L132-L171`** — Extract a local `helpConfig(hidden, variant, prefKey)` helper to deduplicate the two 16-line `help.configure(...)` blocks.
- **`L294`, `L363`, `L460-L462`, `L505-L508`** — Extract `savedViewerAdmitted = $derived(creating || creationHandoff || helpPresented)` to remove the repeated 3-way guard and duplicated pending `<DocumentSkeleton>` branch.

#### `src/lib/contracts/components/NewContract.svelte`
- **`L95-L114`** — Merge the two `if (!dialogOpen || !formMode) return; void tick().then(...)` `$effect`s into one.
- **`L123-L128`, `L169-L182`** — Extract a `readyDeal` `$derived` shared by `canSubmit` and `submit()`.
- **`L186-L192`, `L261-L312`** — Inline the single-use `creationError` snippet and extract one local `{#snippet retryAction(...)}` for the 3 duplicated "Reload page / Try again" button blocks.

#### `src/lib/contracts/components/RepWorkspace.svelte`
- **`L84-L91`** — Remove the 5-use `metadata` getter wrapper and read `contractEditor.metadata` / `contractEditor.error` directly.
- **`L222-L234`** — Short-circuit `displayed === viewer.exactDisplay` in `displayedStateReconciled` to avoid running `sameSelection()` twice.
- **`L313-L339`** — Move `client.subscribeToConnectionState(...)` from the `mounted`-gated `$effect` into the existing `onMount`.
- **`L466-L470`** — Replace the duplicated reset lines with `close(false)`.
- **`L540`** — Remove redundant `viewer.interactionEnabled &&` in `canReview` (already guaranteed by `editable`).
- **`L790-L791`, `L1028-L1085`** — Extract a local `{#snippet footerAction(...)}` to deduplicate the two nearly identical 28-line `<Tooltip>` + `<Button>` blocks.

#### `src/lib/contracts/components/SavedContract.svelte`
- **`L53-L68`** — Construct `current` before `untrack` instead of assigning `opening` inside `untrack` and immediately reading it back with another `untrack`.
- **`L106-L123`** — Merge `visible(token)` and `failure(token)` into `settleOpening(token, outcome)`.
- **`L155`, `L171`** — Extract `hasLoadError` `$derived` for the duplicated 5-way error condition.

#### `src/lib/contracts/components/SavedDocumentFrame.svelte`
- **`L125-L129`** — Add `if (firstPagesSeen) return;` at the top of the `$effect` so it unsubscribes from `viewer.firstPagesReady` and `source.renderSource` once latched.
- **`L252`** — Simplify `{#if commentsActive && editor.buyerLink}` to `{#if commentsActive}`.

---

## Part 2: Same Patterns Outside `src/lib/contracts/`

### `src/lib/document/`
- **`src/lib/document/highlights/geometry.ts:120-145`** — Track `minTop` and `maxBottom` during the first `regions` loop instead of calling `Math.min(...[...regions.keys()].map((el) => el.getBoundingClientRect().top))` and `.bottom` (eliminates 2 extra `getBoundingClientRect()` passes per region + 4 array allocations).
- **`src/lib/document/highlights/controller.ts`** (`L125`, `L223`, `L276`, `L427`, `L439`, `L706`, `L803-L813`, `L908`, `L953`, `L1034`, `L1073`) — Replace `[...set/map].filter/some/every/flatMap(...)` spreads in hot highlight/scroll/mutation paths with direct `for...of` loops.
- **`src/lib/document/pagination/profiler.ts:205`** — Replace `[...measured.keys()].some((item) => !blocks.includes(item))` with a `Set` check in a `for...of` loop (fixes O(n²) inside pagination profiling).
- **`src/lib/document/binary.ts:64`** — Hoist `const UTF8_ENCODER = new TextEncoder();` to module scope instead of allocating `new TextEncoder()` inside `BinaryWriter.string()`'s loop.
- **`src/lib/document/runtime/source.svelte.ts:86-93`** — Replace `JSON.stringify(items.map(...))` change-detection in `refreshContent()` with direct structural/selection comparison.
- **`src/lib/document/runtime/source.svelte.ts:141-157`** — Merge the two consecutive `if` blocks with identical 6-line error/reset bodies.
- **`src/lib/document/runtime/types.ts:68`** — Replace `JSON.stringify(change.replacement) === JSON.stringify(b[i].replacement)` with a direct field comparison.
- **`src/lib/document/search/search-session.svelte.ts:199`** — Replace `[...this.#ranges].filter(...).map(...)` with a single `for...of` loop.
- **`src/lib/document/roles.ts:17`** — Hoist `['title', 'heading', 'body']` to a module-level `Set`.
- **`src/lib/document/export/content.ts:47, 60`** — Replace `.flatMap((x) => cond ? [val] : [])` with direct loops where appropriate.

### `src/lib/discussions/`
- **`src/lib/discussions/dom-anchor.ts:59-65, 107, 115`** — Hoist `['number', 'separator', 'empty-hit-target']` to a module-level `Set`; check `!token.textContent` before `token.closest(...)` in `indexDiscussionDom`; replace `[...scope.querySelectorAll('table')].some(...)` with a `for...of` loop.

### `src/lib/playbook/`
- **`src/lib/playbook/validation.ts:114`** — Hoist `new TextEncoder()` to module scope.
- **`src/lib/playbook/selection-conflicts.ts:11-16, 44-47`** — Replace `.flatMap((item) => ... ? [...] : [])` in `selectedItems` and the `flatMap` + `flatMap(map)` + `new Set([...conflicts].map(...))` chain in `activeConflicts` with direct loops.

---

## Explicitly Excluded (Do Not Change)

These were evaluated during review and intentionally left out:

1. **`RepWorkspace.svelte:524-530`** — Do **not** wrap `reviews.reconcile()` in `untrack()`; it relies on reactive tracking of `persistence.choices`, `deciding`, `requesting`, `completionBusy`, and `completionKey`.
2. **`snapshot-cache.ts:254-260`** — Do **not** replace the displacement timeout check with `this.abandoned(id, flight)`; `abandoned()` also checks `!this.backgroundAllowed`, changing behavior if background is paused.
3. **`snapshot-cache.ts:353-366`** — Keep `rememberVersion` in `persistVersion` as a defensive guarantee that `wireReceipts` is keyed by the canonical `definition.content`.
4. **`editors.svelte.ts:359-436`** — Keep `view`'s 4 `$derived`s inside `$effect.root` so `releaseEffects()` owns teardown and `retireView()` flushes references to multi-MB `TemplateContent`.
5. **`Contracts.svelte:296-332`** — Keep static Tailwind responsive hide classes inline on `<ContractCard>` and `<Button>` per `AGENTS.md`.
6. **`ContractCard.svelte:82`** — Svelte 5's fine-grained template already isolates `new Date(contract._creationTime).toISOString()` to `contract._creationTime` changes.
7. **`ContractCardLayout.svelte:30-40`** — Early-returning `undefined` from `observeCard` on `!card` would drop `update()` if a card node ever transitioned from skeleton to live in place.

---

## Verification Notes

- Several items touch saving, scheduling, or caching (`snapshot-cache.ts`, `persistence.svelte.ts`, `editors.svelte.ts`, `draft-recovery.svelte.ts`, `profiler.ts`, `source.svelte.ts`), so run `npm run verify` (`npm run test:perf` + typechecks + production build) after applying changes.
