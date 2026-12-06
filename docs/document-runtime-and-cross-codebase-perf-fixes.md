# Document Runtime & Cross-Codebase Line-Level Perf / Simplification Fixes

Actionable summary of verified line-level performance and simplification fixes from auditing `src/lib/document/` (`runtime/`, `annotations/`, `search/`, `export/`, and root modules) plus matching patterns found across the rest of `src/lib/` and `src/convex/`.

Items with poor complexity-to-payoff (or negligible cold-path impact) are intentionally excluded and listed briefly at the end.

---

## 1. Audited `src/lib/document/` Areas

### High Priority

1. **Search: ASCII fast-path, hoisted regex, and zero empty-array churn**
   - `src/lib/document/search/document-search.ts:41-59`, `147-158`
   - **Fix**:
     - In `appendTokens`: use an index loop over `tokens`, hoist `const WHITESPACE = /\s/u`, track `lastWasSpace` + local `text`, and add an ASCII fast-path (`code <= 127`) before calling `foldSearchCharacter`.
     - In `DocumentSearchCache.search`: replace `[...this.#entries.values()].flatMap(...)` with a `for...of` loop pushing into `results`, and short-circuit non-matching blocks (`block.text.indexOf(query) === -1`) with a shared `const EMPTY_MATCHES: DocumentSearchResult[] = []`.

2. **Annotation projection: skip range resolution on state-only updates**
   - `src/lib/document/annotations/annotation-projection.ts:165-177`, `472-519`
   - **Fix**: Guard lines 166–257 with `if (pagesToProject.size)` (and `if (!pages.size) return;` at the top of `ranges()`). Lines 147–164 already update all reused owners on state/selection changes.

3. **Annotation projection: remove unused per-page token arrays and batch pruning**
   - `src/lib/document/annotations/annotation-projection.ts:34-39`, `413-457`, `460-471`
   - **Fix**: Store only `tokenKeys: Set<string>` and `hasGenerated: boolean` on `PageTokens`. Push directly into `this.tokens` and `this.generated` during DOM indexing instead of copying arrays with spreads. Collect dropped/re-indexed page numbers into a `Set<number>` and prune `this.tokens`/`this.generated` in a single pass.
   - **Caveat**: Run the single-pass prune **before** pushing newly indexed tokens for dirty pages so fresh tokens are not stripped.

4. **Binary codec: singleton `TextEncoder`/`TextDecoder` + single-frame fast-paths**
   - `src/lib/document/binary.ts:22`, `34-74`, `107-128`
   - **Fix**:
     - Hoist `const textEncoder = new TextEncoder()` and `const textDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })` to module scope.
     - In `BinaryWriter.string()`: after the first `loneSurrogate` pass, if `count === 1 && !raw`, encode and write the single UTF-8 frame directly (handles `""` identically as `0, 1, 0`) and return, skipping the second scan.
     - In `BinaryReader.string()`: keep the bounds check (`L101-L106`), then fast-path `count === 1 && !(frame & 1)` to decode `text`, assert `text.length === length`, and return `text` directly without allocating `Uint16Array` or calling `charCodeAt`/`String.fromCharCode`. For multi-frame strings, push decoded UTF-8 chunks directly into `parts: string[]`.
     - In `reserve()` (`L22`): use `next.set(this.bytes.subarray(0, this.cursor))`.

5. **Domain state: reference-equality fast-path before `JSON.stringify` in `acceptStructure`**
   - `src/lib/document/domain.ts:132-152`
   - **Fix**: Store `pending: boolean` on `StructuralEntry` and short-circuit `if (previous && previous.item === item && previous.pending === pending)` before computing `JSON.stringify(...)` (reusing `previous`, which already retains its `key`).

6. **Scheduler: replace O(n log n) `#sort()` with linear `#pickNext()`**
   - `src/lib/document/runtime/scheduler.ts:73-78`, `84-86`, `92-102`, `120-126`, `170-174`
   - **Fix**:
     - Replace `#sort()` + `.find()`/`.findIndex()` + `#mode()` with a single O(n) `#pickNext()` scan that evaluates `priority()` and `paced?.()` once per slice and returns `{ index, slice, mode } | undefined`.
     - **Caveat**: Check `this.admitted(priority)` *before* updating the best candidate; scanning in array order with strict `<` preserves FIFO `order` tie-breaking since `#queue` is never reordered.
     - In the abort listener (`L73-L78`): replace `.filter(...)` with `indexOf` + `splice(idx, 1)`.
     - Collapse `L84-L86` so `priority()` is called once.

7. **Navigation: deduplicate `#ready()` / `$effect` and order cheap DOM checks before layout reads**
   - `src/lib/document/runtime/navigation.svelte.ts:98-100`, `137-139`, `150-179`, `214-224`
   - **Fix**:
     - Expose `isReady(surface, destination)` with `viewport?.isConnected && stage && viewport.contains(stage)` checked *before* `scrollReady(...)`.
     - Call `navigation.isReady(surface, destination)` from `$effect` **outside** `untrack(...)` so Svelte 5 keeps tracking all reactive dependencies.
     - Remove the duplicate synchronous pre-`tick()` guard in `visible()` (verify `visible()` has no external callers or keep it module-private).
     - Extract a small `isSurfaceActive(surface)` helper for the 4 repeated active checks.

8. **Render perf: collapse repeated window/buffer boilerplate and fix SSR guard**
   - `src/lib/document/runtime/render-perf.ts:47-457`
   - **Fix**: Add a private `PerfWindow` interface, a `perfWindow()` helper (replacing 13 repeated `!enabled() || typeof window === 'undefined'` checks and casts, and fixing the missing `typeof window === 'undefined'` guard in `observeHomeWarming` at `L235-L236`), a `pushBounded(list, item, max = 100)` helper (replacing 9 repeated push/shift blocks), and a shared counter helper for `countOverlayWork`/`countSearchWork`.

---

### Medium & Low Priority (Worth Doing)

#### Runtime
- **`src/lib/document/runtime/renderer.svelte.ts:261-263`, `797`**:
  - Fast-path `retainedPageCount` to return `.length` in O(1) with 0 allocations when either `snapshot?.pages` or `pending?.pages` is empty.
  - Populate `geometryProfiles` Map (`L797`) with a `for` loop instead of `new Map(prepared.map(...))`.
- **`src/lib/document/runtime/resources.svelte.ts:239-250`, `267-279`, `299-309`, `338-339`, `367-377`, `386-392`, `487-497`, `531-558`, `601`, `624-626`, `632-633`, `668-675`**:
  - Replace duplicate `candidates.some(...)` in `savedBusy` (`L273-L279`) with `foregroundBusy || nextId !== undefined`, and guard `constructing` with `nextId !== undefined`.
  - In the construction `$effect` (`L299-L309`), check `if (!this.#canConstruct || !profiler) return;` *before* reading `#pending`/`#leases`/`#constructionHolds`/`#candidates`, and replace `.filter().map().find()` with a short-circuiting `for` loop.
  - In `candidates` (`L531-L558`), build `const order = new Map(ids.map((id, i) => [id, i]))`, assign `this.#candidates = ids` directly (no `[...ids]` copy), and use `order.has`/`order.get` instead of `ids.includes`/`ids.indexOf` inside `.sort()`.
  - Extract triplicated `#isPrepared(...)` helper (`L239-250`, `L367-377`, `L487-497`), guard `#pending` filter in `prepareTemplate` (`L601`) and `#leases` clone in `remove` (`L624-626`), avoid cloning a 1-element `Set` in `holdConstruction` (`L387-391`), and cache `retainedPageCount` in `#trim` (`L668-675`).
- **`src/lib/document/runtime/source.svelte.ts:141-176`, `223-233`**:
  - Merge the two identical early-return blocks (`L141-148`, `L150-157`) and delete unreachable `blocks.error` / `itemError` / `blocksFailed` / `itemsFailed` re-checks (~25 LOC saved).
- **`src/lib/document/runtime/initial-reveal.ts:36-48`**:
  - Compute `scrollScale` (and `scroller.getBoundingClientRect()`) only when `measured && desiredScrollTop !== currentScrollTop && scroller?.offsetHeight`.
- **`src/lib/document/runtime/prewarm.ts:31-38`, `157-169`**:
  - Hoist `focusedItemId` in O(n) only when set instead of copying and O(n log n) sorting `availableItems`.
  - Cache `concessions[item.itemId]`, avoid `choices.unshift(undefined)`, and deduplicate `finally` + teardown behind an idempotent `cleanup()` helper.
- **`src/lib/document/runtime/types.ts:58-71`**:
  - Short-circuit `samePreviewChanges` on `change === b[i]`, `replacement === other`, and `.length` mismatch, and compare `'text'`/`'paragraph-break'` atoms directly without `JSON.stringify`.

#### Search
- **`src/lib/document/search/document-search.ts:188-202`**:
  - Cache `null` misses in `DocumentSearchRanges.materialize`'s `tokens` Map (`Map<string, NodeListOf<HTMLElement> | null>`) so N matches on an unmounted fragment don't trigger 2N `root.querySelector(...)` scans.
- **`src/lib/document/search/search-session.svelte.ts:54-60`, `93-96`, `105-108`, `151-154`, `182-219`**:
  - In `#materializeHighlights` (`L182-207`), skip `?? []` on matchless eager pages and populate `this.#ranges`, `otherRanges`, and `activeRange` in a single index loop instead of `[...this.#ranges].filter(...).map(...)`.
  - Extract the 4-line reset sequence duplicated across 5 methods into `#resetMounted()`.

#### Annotations
- **`src/lib/document/annotations/annotation-projection.ts:126`, `192`, `380`, `399-410`, `472-552`, `590-610`**:
  - Compute `left`/`top`/`right`/`bottom` in a single `for` loop in `positionOwners()` (`L590-610`) and assign `style` properties directly (eliminates 4 `.map()` arrays + `Object.assign`).
  - Convert `oldRevision.pages` to a `Set` before the loop (`L399-410`) to fix O(P²).
  - Build `includedPages` once in `update()` and pass it into `index()` (`L126`, `L380`).
  - Pass already-parsed `Token.visual` into `segment()` instead of calling `JSON.parse(token.dataset.visualSource)` again (`L472-552`), and use `${containerId}:${annotation.id}` (`L192`).
- **`src/lib/document/annotations/annotation-anchor.ts:91-163`, `223-272`**:
  - Extract shared `applyCaretOffset` helper for the duplicated projected/non-projected caret logic (`L91-112`, `L145-163`).
  - When `clientX`/`clientY` are `undefined`, use `owner.querySelector(...)` directly; otherwise reuse a single `Range` across candidates and break on `nearest === 0` (`L115-140`).
  - Hoist `pageNumber(owner)` above the segment loop and drop redundant `coordinates` alias / `sameReplacement ? generatedDistance : 0` (`L223-272`).
- **`src/lib/document/annotations/panel-anchor.ts:47-56`, `71-113`**:
  - Skip unmounted pages early (`if (!pages.has(occurrence.page)) continue;`).
  - Build `pages` Map with a single `for` loop instead of `Array.from().filter().map()`, and factor out `visualRange`.
- **`src/lib/document/annotations/readable-annotations.ts:23-32`, `48-62`, `67-71`**:
  - Delete `add(target)` (unreachable `boundary` branch + wrapper allocation per text token) and push directly on `L62`.
  - Compute `from`, `to`, and key once for `token.visualSource` text targets, use a `\0`-delimited string key instead of `JSON.stringify`, and push `interval` without `{ ...interval }`.
- **`src/lib/document/annotations/review-anchors.ts:154-225`, `259-262`, `277-280`, `307-328`**:
  - Replace `Array.from(querySelectorAll(...)).flatMap(...)` with direct `for...of` loops during page indexing (`L154-225`).
  - Carry page `bounds` on `mounted` entries to avoid re-calling `cached.element.getBoundingClientRect()` on `L311`, and extract a tiny `tokenTop` helper.
  - Guard `mounted.some(...)` (`L279`) with `location.kind === 'text' && location.start === location.end`, and use `${range.start.sourceKey}:${range.start.offset}` (`L307`).

#### Export & Root Files
- **`src/lib/document/export/content.ts:46-58`**: Populate `numbered` and `items` in a single `for` loop instead of `.flatMap(...)` + `[...numbered.values()].map(...)`.
- **`src/lib/document/export/html.ts:4-8`**: Hoist `HTML_ENTITIES` to module scope instead of allocating an object per escaped character.
- **`src/lib/document/document-viewport.ts:25-37`, `79-97`**: Move `headerHeight` lookup inside `if (!scroller)`, bail early in `revealInDocumentViewport` when `!documentViewportFor(element)`, and replace the 4-level nested ternary with `switch (block)`.
- **`src/lib/document/domain.ts:52-60`, `153-158`, `173-181`, `219-237`, `251-263`**:
  - Skip `.map(...)` on `documentAnnotations(item)` when `!pending` (`L153-158`).
  - Avoid allocating `[...next].map(...)` and no-op `overlays` arrays (`L173-181`, `L251-263`).
  - In `acceptDetails()` (`L219-237`), extract shared `AcceptedEntry` type and compare `previous.record._creationTime === record._creationTime && previous.record.contentRevision === record.contentRevision` instead of `JSON.stringify`.
- **`src/lib/document/roles.ts:11-21`**: Hoist `VALID_ROLES` `Set` to module scope and only build a paragraph-key `Set` when `assignments.length > 0`.
- **`src/lib/document/title.ts:43-49`, `57-64`, `75`**:
  - Return `block` unchanged in `assignTitle` when `role === block.role` (matching `assignParagraphRoles`; **caveat**: verify no caller relies on fresh clones).
  - Remove dead `block.role === 'title'` on `L75`, hoist `emptyHints` default Map, and collect explicit title keys in one `for` loop.

---

## 2. Same Patterns Elsewhere in `src/lib/document/`

- **`src/lib/document/highlights/geometry.ts:122-145`, `212-252`, `367-437`, `586`** *(High)*:
  - Track min-top / max-bottom in the first loop of `selectionTextHit` instead of calling `getBoundingClientRect()` 3× per region.
  - Hoist `Intl.Segmenter`, reuse a single `Range` in caret-band fallback (`L240`), `buildLineMaps` (`L395`), and `measureRanges` (`L586`), and cache table `getComputedStyle` per table instead of per `td`/`th` cell (`L372`).
- **`src/lib/document/highlights/controller.ts:680-701`, `1124-1130`** *(High)*:
  - In `hitTest`, test `(x, y)` bounds and track the single best hit in one pass instead of allocating 5 intermediate arrays and sorting every annotation interval on the page.
  - Eliminate nested `[...page.groups.values()].flatMap((ranges) => [...ranges.values()].flat())` in the rAF paint loop (`L1124-1130`).
- **`src/lib/document/compose/compose.ts:309-349`, `711-720`, `948-956`** *(High)*:
  - Don't pre-populate `[]` and call `JSON.stringify(annotations)` for empty containers; replace `[...overlay.annotations, ...[...overlay.boundaries.values()].flat()]` with direct iteration; avoid stringifying full patch/block/atom trees when reference/revision checks suffice.
- **`src/lib/document/components/viewer/DocumentViewer.svelte:291-308`, `1125-1179`, `1343-1374`, `1387-1408`, `1635-1648`** *(High)*:
  - Move cheap guards (`!available`, `!active`, `!hasPanel`, `!owner`, `failed`, `!enabled && retained`) *before* reactive reads in the panel-positioning, panel-open-perf, and page-mount `$effect`s.
  - Pick the single best structural boundary annotation in one pass instead of `.flatMap().filter().sort()[0]` (`L291-308`).
- **`src/lib/document/components/render/ReviewTags.svelte:56-79`** *(Medium)*:
  - Guard the `$effect` on `visible && host && document` before reading `geometryKey`/`pages`/`ready` and scheduling `tick().then(...)`; avoid full `JSON.stringify(tags.map(...))` on status-only tag updates.
- **`src/lib/document/selection/dom-selection.ts:234-256`** *(Medium)*:
  - Precompute `sourceOccurrence(span)` (or pick the best span in one pass) instead of running DOM `.closest()` inside `.sort()`, and reuse one `Range` outside the loop.
- **`src/lib/document/pagination/profiler.ts:205` & `src/lib/document/source/content-wire.ts:42`** *(Medium)*:
  - Replace `[...measured.keys()].some((item) => !blocks.includes(item))` with a `Set` lookup (`O(n)` vs `O(n²)`), and hoist a module-level `TextEncoder` in `content-wire.ts`.

---

## 3. Same Patterns in Other `src/lib/` Domains

- **`src/lib/playbook/validation.ts:114` & `src/lib/utils/json-bytes.ts:8`, `41-48`** *(High — keystroke hot path)*:
  - Replace `new TextEncoder().encode(JSON.stringify(item)).byteLength` with `jsonUtf8Bytes(item)` (or a hoisted `TextEncoder`), and fix `json-bytes.ts` to avoid allocating `[8, 9, 10, 12, 13]` per control char and `Object.entries().filter()` per object.
- **`src/lib/playbook/geometry-index.ts:314` + `src/lib/playbook/geometry.ts:98-100`** *(High — draft edit hot path)*:
  - Avoid double-`JSON.stringify`ing `playbookGeometryKey(facts)` inside `createDraftValidator()` (use a template key `${this.version}\0${exclude ?? ''}\0${playbookGeometryKey(facts)}`).
- **`src/lib/playbook/components/ReplacementEditor.svelte:74`, `109`, `176`, `264-294`** *(High — keystroke hot path)*:
  - Use a backward index loop in `textPoint` instead of `[...snapshot.segments].reverse()`, iterate `node.childNodes` directly instead of recursive `Array.from(node.childNodes)`, and move `snapshot()` *after* the `!matchesLocalValue` early return (reusing `current` on `L291` instead of calling `snapshot()` twice).
- **`src/lib/playbook/reference-recognition.ts:139-144`** *(Medium)*:
  - Track/return the longest match directly during the trie walk instead of `.sort((a, b) => b.end - a.end)` at every character position.
- **`src/lib/playbook/state/template-authoring-session.svelte.ts:981-986`, `1377`, `1492`** *(Medium)*:
  - Build a rank `Map` before sorting in `trimRetained()` instead of calling `this.ranking.indexOf(...)` 4× per comparison; hoist `TextEncoder` (or use `jsonUtf8Bytes`).
- **`src/lib/discussions/components/DiscussionPanels.svelte:170-185`, `264-266`, `285`** *(Medium)*:
  - Check `active` *before* reading `renderRevision`/`domRevision`/`documentRoot`/`cards` in `$effect` (and don't allocate a new `Map` while inactive); compute each card's signature once in `measure()` instead of double-stringifying `card.anchor`.
- **`src/lib/discussions/visible-message.ts:23-73`** *(Medium)*:
  - Reduce per-100ms DOM/layout cost (cache/short-circuit ancestor overflow checks, avoid per-word `getClientRects` + `elementFromPoint` when the message container itself is occluded or already settled).
- **`src/lib/contracts/components/ContractCommentsView.svelte:76`, `111` & `src/lib/buyer/components/BuyerDocument.svelte:95`, `101-102`** *(Medium)*:
  - Avoid unconditional `JSON.stringify(appliedOverlays)` / `JSON.stringify(concessions)` when references haven't changed.
- **`src/lib/data/content-hint-browser.ts:116`, `src/lib/data/content-hint-codec.ts:29`, `74`, `src/lib/server/docx/import/docx.ts:173`, `src/lib/server/docx/import/analysis.ts:87`** *(Low–Medium)*:
  - Hoist module-level `TextEncoder` singletons; replace `[...bodySizes].sort(...)[0]?.[0]` with a single max-tracking loop.

---

## 4. Same Patterns in `src/convex/`

- **Hoist module-level `TextEncoder` across hot helpers** *(High)*:
  - `src/convex/templates/lib/sourceStorage.ts:12-23` (also replace manual hex loop with `bytesToHex`), `src/convex/hubspot/lib/records.ts:69-72`, `src/convex/templates/lib/versionWrites.ts:83`, `320-321`, `src/convex/discussions/lib/service.ts:12`, `src/convex/platform/lib/contentOmission.ts:44-46` (also use `bytesToHex`), `src/convex/platform/operationReceipts.ts:31-36`, `src/convex/buyer/activity.ts:36-38`, `src/convex/buyer/links.ts:85-94`.
- **`src/convex/contracts/lib/saving.ts:41-182`** *(High)*:
  - Keep sorted entries instead of `entries → fromEntries → entries`; resolve `[itemId, optionId, item, option]` once in the initial validation loop to eliminate 3× `item.concessions` scans and 2 dead `isRepItem` branches; compare required concession tuples directly instead of `JSON.stringify`.
- **`src/convex/templates/lib/versionWrites.ts:101-115`, `141-194`, `279`, `297` & `src/convex/platform/operator.ts:168-185`** *(High)*:
  - Collapse the 7 separate passes over `captured.items` in `saveTemplateVersion` (and remove the duplicate `captured.items.some((item) => item.audience === 'rep')` on `L192`).
  - Return/reuse the `Map` from `versionReferences(version)` instead of calling it twice back-to-back (`L279`, `L297`), and populate `Map`/`Set` in a single loop in `src/convex/templates/lib/versionPolicy.ts:93-109`.
  - Avoid calling recursive-sort `canonicalFingerprint(...)` twice per item in loops where a lightweight deep-equality check suffices.
- **`src/convex/csm/lib/cal.ts:322-343`** *(Medium)*:
  - Insert slots directly into a `Map` (avoiding `[...new Map(result.map(...)).values()]`), compare ISO-8601 `start` strings with `<`/`>` instead of `localeCompare`, and parse `Date.parse(a)` once per outer iteration.
- **`src/convex/contracts/approvals.ts:102-106`, `274-295`, `369-404`** *(Low–Medium)*:
  - Merge identical `remember(...)` + `return` branches in `request` and `complete`, and combine the two `nextConcessions.some(...)` passes in `decide`.

---

## Intentionally Excluded

- **Parallel numeric arrays on `TextBlock`** (`src/lib/document/search/document-search.ts:27-31`): `DocumentSearchCache` is lazy and only allocated when searching; 4 parallel arrays add indirection not justified unless memory profiling flags it.
- **`JSON.stringify` keys in `#acceptPages`** (`src/lib/document/search/document-search.ts:97-110`): runs only on page commits, not per keystroke.
- **Cold-path micro-optimizations**: `export/content.ts:60-73`, `export/html.ts:31-37, 54`, `export/numbering.ts:8-9`, `render-perf.ts:451-456`, `reference-catalog.ts:25-35`.
