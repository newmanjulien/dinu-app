# Document Components & Cross-Codebase Line-Level Fixes

Actionable summary of verified line-level performance and simplification fixes from auditing all 37 files in `src/lib/document/components/` plus recurring instances of the same patterns elsewhere in `src/`.

Items with behavioral or visual risk have been excluded (listed at the bottom so they are not re-introduced accidentally).

---

## 1. High Priority — `src/lib/document/components/`

### 1.1 Hot Render Path (`render/`)

- **Cache `JSON.stringify` on token metadata** — `Performance`
  - `src/lib/document/components/render/SourceText.svelte:41-48`
  - **Issue:** Calls `JSON.stringify(token.visualSource)` and `JSON.stringify(token.discussion.origin)` inline on every token `<span>` (thousands per document), repeatedly serializing shared immutable object references.
  - **Fix:** Add a `<script module>` `WeakMap<object, string>` cache (`stringifyCached(value)`) and call it for `data-visual-source` and `data-discussion-origin`.

- **Replace per-paragraph `tokenIndices` `Map` with numeric `startIndex`** — `Both`
  - `src/lib/document/components/render/BlockFragment.svelte:17-21, 41`
  - `src/lib/document/components/render/RevisionText.svelte:8, 12, 20, 23, 25`
  - `src/lib/document/components/render/SourceText.svelte:8, 12, 33`
  - **Issue:** Every non-profile paragraph allocates `fragment.tokens.map(...)` and `new Map(...)` solely so `SourceText` can look up `tokenIndices?.get(token)` per token, even though `groupRevisionRuns` preserves strict sequential token order.
  - **Fix:** Pass `startIndex={profileMode ? undefined : (fragment.interval?.start ?? 0)}` from `BlockFragment`, accumulate offsets across runs in `RevisionText`, and compute `startIndex + i` via `{#each tokens as token, i}` in `SourceText`.

- **Fast-path `RevisionText` when no token has a revision** — `Performance`
  - `src/lib/document/components/render/RevisionText.svelte:14-27`
  - **Issue:** Unconditionally calls `groupRevisionRuns(tokens)`, allocating a `runs` array, wrapper object, and copied token array even during `profileMode` and for paragraphs with zero revisions.
  - **Fix:** Derive `const runs = $derived(tokens.some((t) => t.revision) ? groupRevisionRuns(tokens) : null);` and render `<SourceText {tokens} {profileMode} {startIndex} />` directly when `null`.

- **Pre-index break groups & boundary options per placement in `DocumentPage`** — `Performance`
  - `src/lib/document/components/render/DocumentPage.svelte:43-54, 65, 89-100`
  - **Issue:** Runs `groups.filter(...)` twice per placement inside `{#each page.placements}`; calls `options(group)` inline in `breakControls` (allocating a fresh array every re-render and triggering `StructuralBoundaryControls`'s `$derived` and `$effect`); keys inner `{#each}` by `(group.edge)` (collides if >1 break shares an edge).
  - **Fix:** Index `groups` in one `$derived` into a `Map<LayoutPlacement, { before: ...; after: ... }>` with `options` precomputed per entry, do O(1) lookup per placement, and key by `entry.order` (or `entry.group.id`).

### 1.2 Viewer & Boundary Controls (`viewer/`, `tools/`)

- **Guard `register.update()` against identical annotation ID arrays** — `Performance`
  - `src/lib/document/components/tools/StructuralBoundaryControls.svelte:51-62, 94`
  - **Issue:** `use:register={saved.map(({ annotation }) => annotation.id)}` allocates a new array on every `saved` recomputation, and `update(next)` unconditionally tears down and re-registers in `AnnotationRegistry`.
  - **Fix:** Track previous `ids` inside `register` and return early in `update(next)` when `next.length === prev.length && next.every((id, i) => id === prev[i])`.

- **Short-circuit perf-tracing `$effect`s before reading reactive state** — `Performance`
  - `src/lib/document/components/viewer/DocumentViewer.svelte:370-455`
  - **Issue:** Both perf-milestone `$effect`s read `pageElementsSnapshot`, `annotationProjection`, `canOpenPlaybookItems`, `highlightRects`, `highlightDocument`, and `mountedPages` *before* checking `if (!documentLoadingPerfEnabled()) return;`, keeping them subscribed in production.
  - **Fix:** Move `if (!documentLoadingPerfEnabled()) return;` to the first line of each `$effect`.

- **Short-circuit `panelOpenPerf` diagnostic before reading 6 reactive sources** — `Performance`
  - `src/lib/document/components/viewer/DocumentViewer.svelte:1125-1145, 1387-1408`
  - **Issue:** `currentPanelOpenPerf()` reads 5 reactive values before checking `if (!owner) return;`, and the `$effect` reads `panelPosition` unconditionally even when `panelOpenPerf` is `undefined`.
  - **Fix:** Check `const owner = panelOpenPerf; if (!owner) return;` first in `currentPanelOpenPerf()`, and guard `const perf = currentPanelOpenPerf(); if (!perf) return;` before reading `panelPosition`.

- **Fix `tailNear` `$effect` over-tracking and unthrottled scroll reads** — `Performance`
  - `src/lib/document/components/viewer/DocumentViewer.svelte:1792-1819`
  - **Issue:** Reads `viewer.documentStageElement` and `mountedPages` before `if (!tailPending) return;`. While `tailPending` is `true`, every appended page tears down/recreates the scroll listener and `ResizeObserver` and calls `getDocumentViewportMetrics(stage)` twice; `onScroll` also reads layout synchronously on every raw scroll event.
  - **Fix:** Guard `if (!tailPending) { tailNear = false; return; }` first; track `mountedPages.length > 0` instead of `mountedPages`; coalesce `onScroll` with `requestAnimationFrame` (cancelling in cleanup).

---

## 2. Medium Priority — `src/lib/document/components/`

- **Avoid self-triggering `$effect`s that read state they write** — `Performance`
  - `src/lib/document/components/viewer/DocumentViewer.svelte:1820-1858` (`earlyHighlightDocument`)
  - `src/lib/document/components/viewer/DocumentViewer.svelte:1860-1892` (`viewer.firstPagesReady`)
  - **Fix:** Read both via `untrack(() => ...)` at the top of each effect.

- **Reuse `displayedAnnotations` in `highlightAnnotations` during steady state** — `Performance`
  - `src/lib/document/components/viewer/DocumentViewer.svelte:986-992`
  - **Fix:** Short-circuit `highlightDocument === snapshot ? displayedAnnotations : ...` to avoid duplicate `readableAnnotations(...)` computation.

- **Skip redundant trailing `await tick()` / `publishMountedDomRevision`** — `Performance`
  - `src/lib/document/components/viewer/DocumentViewer.svelte:1661-1710`
  - **Fix:** Track `let flushed = false;` across the `warm` branch and progressive `while` loop; only run the trailing `tick()` + `publishMountedDomRevision` when `!flushed` (important: do not delete unconditionally, since 0-iteration paths still need it). Collapse repeated `if (!abort.signal.aborted)` checks into `if (abort.signal.aborted) return;`.

- **Guard `itemPreload` `$effect` early and simplify `subscribeEagerPages` allocations** — `Performance`
  - `src/lib/document/components/viewer/DocumentViewer.svelte:557-572, 633-644`
  - **Fix:** Check `const report = itemPreload; if (!active || !report) return;` before reading `displayedAnnotations`, `pageElementsSnapshot`, `navigationCapable`, `mountedPages`, and `annotationProjection`. Build the page ID `Set` in a `for` loop instead of `flatMap` + spreads.

- **Single-pass structural boundary bucket construction** — `Both`
  - `src/lib/document/components/viewer/DocumentViewer.svelte:288-309`
  - **Fix:** Replace spread + `.flatMap` + per-key `.filter().sort()[0]` + double `.filter().map()` with one `for (const [key, memberships] of structuralBoundaryAnnotations)` loop tracking the winning owner directly.

- **Use `borderBoxSize` and dedupe `:root` writes in `DocumentBottomBar`** — `Performance`
  - `src/lib/document/components/layout/DocumentBottomBar.svelte:4-14, 36-43`
  - **Fix:** Keep the initial synchronous `measure()` in `onMount` (so `--document-bottom-bar-height` is ready before sibling layout reads), but read `entries[0]?.borderBoxSize?.[0]?.blockSize ?? element.getBoundingClientRect().height` in the `ResizeObserver` callback, skip `syncBottomBarHeight()` when `activeBars.get(token) === height`, and cache the last written CSS var value in module scope.

- **Expose reactive props as getters in `onControls` / `onTools` registration `$effect`s** — `Both`
  - `src/lib/document/components/tools/DocumentSearchTools.svelte:103-118`
  - `src/lib/document/components/tools/DocumentTools.svelte:95-113`
  - **Fix:** Expose `searchEnabled` (and `helpEnabled`, `states` in `DocumentTools`) as getters matching `searchOpen`, and reuse the `searchOpen` `$derived`. *(Caveat: verify `publicContract.bindTools` in `src/lib/buyer/state/contract.svelte.ts` reads those fields reactively rather than destructuring them once.)*

- **Dedupe `DocumentSearchTools` close effect and redundant `matchesMountedSnapshot` call** — `Both`
  - `src/lib/document/components/tools/DocumentSearchTools.svelte:36-38, 75-101`
  - **Fix:** Merge lines 36–38 and 81 into `$effect(() => { if (!searchEnabled) untrack(() => closePanel(false)); });` and remove the duplicate `!matchesMountedSnapshot(revision, snapshot)` check at line 92.

- **Hoist `trigger.closest('.document-page')` outside `{#each saved}`** — `Performance`
  - `src/lib/document/components/tools/StructuralBoundaryControls.svelte:150`
  - **Fix:** Compute `{@const pageNumber = Number(trigger.closest<HTMLElement>('.document-page')?.dataset.pageNumber)}` once inside `{#if open && trigger}`.

- **Pass primitive `annotation.id` to `use:register` in `StructuralBoundaryAnchor`** — `Performance`
  - `src/lib/document/components/render/StructuralBoundaryAnchor.svelte:41-52, 61`
  - **Fix:** Pass `use:register={annotation.id}` instead of `[annotation.id]` and short-circuit `update(next)` when `next === currentId`.

- **Avoid inline `.slice()` and empty `<thead>` in `BlockFragment`** — `Both`
  - `src/lib/document/components/render/BlockFragment.svelte:59-74`
  - **Fix:** Guard `<thead>` with `{#if fragment.headerRowCount > 0}` and reuse `fragment.rows` directly for `<tbody>` when `headerRowCount === 0` (or derive both once).

- **Short-circuit `ReviewTags` navigation `$effect` on `request` first** — `Performance`
  - `src/lib/document/components/render/ReviewTags.svelte:94-97`
  - **Fix:** Check `if (!request || request === consumed || !ready || projectionPending || !root) return;` so idle components do not track `ready` and `projectionPending`.

---

## 3. Low Priority — `src/lib/document/components/`

### Performance / Both
- `src/lib/document/components/layout/LayoutProfileSurface.svelte:91, 128` — Allocate `blockReadMs = new Map()` only when `metrics` is defined; replace `blocks.entries()` with an indexed `for` loop.
- `src/lib/document/components/layout/LayoutProfileSurface.svelte:102-186` — Remove back-to-back redundant `check()` calls between `currentElement()`, `read()`, and `readExact` where no state can change in between.
- `src/lib/document/components/layout/UtilityPanel.svelte:49-58` — Check `trigger` before running `mobile?.querySelector(...)` and `desktop?.querySelector(...)`.
- `src/lib/document/components/layout/DocumentBottomBar.svelte:32` — Change `let element = $state<HTMLElement>()` to plain `let element: HTMLElement | undefined` (only read in `onMount`).
- `src/lib/document/components/tools/SourceSelectionToolbar.svelte:26` — Use `$state.raw` for `anchor` (replaced wholesale, never mutated in place).
- `src/lib/document/components/tools/SourceSelectionToolbar.svelte:109-126` — Split `snapshot`/`autoConfirm`/`controller` invalidation into its own `$effect` so the DOM event listener and geometry subscription only depend on `root`.
- `src/lib/document/components/tools/StructuralBoundaryControls.svelte:41-50` — Replace nested `.flatMap()` with a single `for` loop.
- `src/lib/document/components/tools/StructuralBoundaryControls.svelte:107-110` — Key `{#each saved as { annotation } (annotation.id)}`.
- `src/lib/document/components/tools/StructuralBoundaryControls.svelte:155-158` — Hoist the per-item inline `onAnnotationSelect` closure into a named handler in `<script>`.
- `src/lib/document/components/tools/StructuralBoundaryControls.svelte:12` & `src/lib/document/components/render/StructuralBoundaryAnchor.svelte:10` — Replace `import { BookmarkSimple } from 'phosphor-svelte'` barrel imports with direct subpath imports matching sibling components.
- `src/lib/document/components/tools/document-tools.ts:9-23` — Hoist `TOOL_ORDER` to module scope and simplify the 3 `if`s to 2.
- `src/lib/document/components/render/DocumentPage.svelte:21, 27` — Hoist default `EMPTY_HIGHLIGHTS` and `EMPTY_ANNOTATIONS` to module scope.
- `src/lib/document/components/render/ReviewTags.svelte:54, 80-84, 158-225` — Early-return `if (!openKey) return;` in the close `$effect`; populate `tagsByItem` in a `for` loop instead of `new Map(tags.map(...))`; extract repeated template expressions (`label(tag)`, `openKey === anchor.key`, `canInteract`, `elements.get(anchor.key)`, `` `${id}-${i}` ``) into `{@const}` locals.
- `src/lib/document/components/viewer/RetainedViewer.svelte:81, 83` — Hoist `const rejectSelect = () => false;` and simplify `entry.active && readyToShow` to `readyToShow`.

### Simplification
- `src/lib/document/components/viewer/DocumentViewer.svelte:47, 57, 903` — Remove dead imports `validateTarget`, `getDocumentResources`, and unused `const resources = getDocumentResources()`.
- `src/lib/document/components/viewer/DocumentViewer.svelte:864-865, 1163-1164, 1194-1195, 1664-1665, 1871-1872` — Extract a shared `samePages(a, b)` helper for the 5 duplicated page-array equality checks.
- `src/lib/document/components/layout/LayoutProfileSurface.svelte:46-74` — Assign `withBlocks: profile` directly instead of forwarding all 7 parameters.
- `src/lib/document/components/layout/DocumentWorkspaceLayout.svelte:54-56, 62-63` — Remove redundant `if (panelPositionChange === change)` inside `setTimeout` and pass `footer={loading ? undefined : footerContent}` directly instead of wrapping in a local snippet.
- `src/lib/document/components/layout/DocumentPanelRail.svelte:88, 101` — Use Svelte 5 `class={[...]}` / `class:sticky={following}` instead of template-literal class concatenation.
- `src/lib/document/components/tools/DocumentTools.svelte:80, 100-105, 133-137` — Extract `searchEnabled`, `searchOpen`, and `toggleSearch` once instead of repeating `controls?.searchEnabled ?? false` (3×), `controls?.searchOpen ?? false` (2×), and `(button) => controls?.onSearchToggle(button)` (2×).
- `src/lib/document/components/tools/SourceSelectionToolbar.svelte:68, 76, 88` — Capture `const selection = getDocumentSelection(container)` once in `complete`.
- `src/lib/document/components/render/BlockFragment.svelte:64-68, 81-85` — Extract `{#snippet cellTokens(tokens)}` to deduplicate `<th>` and `<td>` markup.
- `src/lib/document/components/render/StructuralBoundaryAnchor.svelte:40, 55, 66, 69` — Remove single-use `$derived` alias `saved` and extract duplicated `disabled` expression from `aria-disabled` and `onclick`.
- `src/lib/document/components/render/DocumentHeading.svelte:21-26, 63-65` — Call `templateCopy(audience)` once instead of 3× and deduplicate shared Tailwind classes with `class={[...]}`.

---

## 4. Same Patterns Outside `src/lib/document/components/`

- **Add a sync resolved-module cache to `loadModule` / `loadComponent`** — `High` (`Performance`)
  - `src/lib/data/state/component-loader.svelte.ts:9-53, 93-100`
  - **Issue:** `loadModule` always resolves asynchronously via `Promise.resolve().then(load)` inside `$effect`, and `loadComponent` wraps `load` in an `async` arrow. Every transient/remounting caller — including `src/lib/document/components/tools/SelectionToolbar.svelte:21-25`, `src/lib/ui/DeferredMenu.svelte:29-49`, `src/lib/csm/components/CsmWidget.svelte:99`, `src/lib/discussions/components/DiscussionLayer.svelte:79`, and `src/lib/buyer/components/BuyerDiscussions.svelte:21` — starts with `component === undefined` on remount and flashes `<PendingInteraction>` even after the chunk is already loaded.
  - **Fix:** Cache resolved modules synchronously (e.g. keyed by a stable loader function or module-level helper) so subsequent mounts initialize `module` synchronously on first render.

- **Eliminate 3× `getBoundingClientRect()` and per-text-node `getComputedStyle()` in highlight geometry** — `High` (`Performance`)
  - `src/lib/document/highlights/geometry.ts:122-145` — Track `minTop` and `maxBottom` during the first `for (const [element, containers] of regions)` loop instead of calling `element.getBoundingClientRect()` twice more across `[...regions.keys()].map(...)`.
  - `src/lib/document/highlights/geometry.ts:429-436` — Avoid calling `getComputedStyle(node.parentElement!).userSelect` on every text node during page text indexing (derive from element attributes/classes or cache per parent element).

- **Frame-coalesce scroll reconciliation and reduce allocations in `visible-contracts`** — `High` (`Performance`)
  - `src/lib/contracts/state/visible-contracts.svelte.ts:27-86, 174-176`
  - **Issue:** Global capture `scroll` listener calls `candidates()`, which only coalesces per microtask (`queueMicrotask`) rather than per animation frame (`rAF`), running `getClientRects()`, `getBoundingClientRect()`, `querySelector`, two `.sort()` passes (with `compareDocumentPosition`), and 4 intermediate arrays on every scroll event.
  - **Fix:** Coalesce scroll/resize-driven `candidates()` via `requestAnimationFrame` (keeping immediate microtask/sync handling only for click/activation) and simplify the ranking pass.

- **Share one `ResizeObserver` and avoid duplicate `JSON.stringify` / `querySelector` in `DiscussionPanels`** — `Medium` (`Performance`)
  - `src/lib/discussions/components/DiscussionPanels.svelte:264-304, 521-526`
  - **Issue:** `observeCard` creates a separate `new ResizeObserver(schedule)` per card; every `schedule()` pass serializes all cards via `JSON.stringify` twice (whole list at L264, per card at L285) and queries the DOM with `rail?.querySelector(...)` per card.
  - **Fix:** Share a single `ResizeObserver` across cards, keep a `Map<string, HTMLElement>` of card elements via the action instead of `querySelector`, and avoid double-serializing card signatures.

- **Same `ResizeObserver` / `:root` style write cleanup in `AppHeader` and `GuideToc`** — `Medium` (`Performance`)
  - `src/lib/workspace/components/chrome/AppHeader.svelte:38-50` — Change `element` to plain `let`, read `entries[0]?.borderBoxSize?.[0]?.blockSize`, and skip redundant `root.style.setProperty('--app-header-height', ...)` when unchanged.
  - `src/lib/guides/components/GuideToc.svelte:92-108` — Call `container.getBoundingClientRect()` once instead of twice on L95–L96 and read `entries[0]?.borderBoxSize` inside `ResizeObserver`.

- **Audit `JSON.stringify` deep-equality keys on large reactive inputs** — `Low–Medium` (`Performance`)
  - Notably `src/lib/buyer/components/BuyerDocument.svelte:95-102` and `src/lib/contracts/components/ContractCommentsView.svelte:76, 111` (serializing `appliedOverlays` and `concessions` on updates), plus `src/lib/workspace/components/chrome/AppHeader.svelte:71` (inline `JSON.stringify(live.identity)` in template).

- **Avoid inline `.slice(1)` inside `{#each}` in Playbook panels** — `Low` (`Performance`)
  - `src/lib/playbook/components/PlaybookEditor.svelte:215`
  - `src/lib/playbook/components/RepPlaybookPanel.svelte:52`

---

## 5. Excluded / Intentionally Skipped

Do **not** apply these from the initial raw audit:

- `src/lib/document/components/layout/DocumentPanelRail.svelte:63-81` — Keep `tighten` synchronous and keep reading live viewport metrics; it self-removes after ratcheting, and rAF-deferring or caching viewport metrics risks a 1-frame sticky jump or stale bottom-bar inset.
- `src/lib/document/components/layout/DocumentBottomBar.svelte:43` — Keep the initial synchronous `measure()` on mount so `--document-bottom-bar-height` is set before sibling layout reads.
- `src/lib/document/components/document.css:40-43` — Keep the `*` selector on `cursor: pointer` unless verified visually that no descendant inside a hovered clause explicitly sets `cursor: default` / `cursor: text`.
- `src/lib/document/components/document.css:33-38` — Keep `box-sizing: border-box` if `document.css` may ever be loaded without `app.css`.
- `src/lib/document/components/render/SourceText.svelte:23` — Do not hoist `env.PUBLIC_DOCUMENT_PROFILE_METADATA` to `<script module>`; it uses `$env/dynamic/public` intentionally.
- `src/lib/document/components/render/ReviewTags.svelte:51-53` — Keep the semantic `actionable(tag)` guard (or replace with a non-allocating boolean helper) rather than assuming every future `ReviewStatus` has actions.
- `src/lib/document/components/viewer/DocumentViewer.svelte:1893-1901` — Writing then reading `viewer.pagesVisible` in the same `$effect` does not self-trigger in Svelte 5; cosmetic only.
