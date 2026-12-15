# Contract Display Snappiness & Performance Refactor Plan

## Target End State

Every contract surface in the app (`Buyer` link & seller preview, `Negotiate`, `Comments`, `Template`, and `New Contract` preview) shares one clean, fast document engine with these guarantees:

1. **Zero horizontal layout jump:** A contract lands in its final horizontal position on first paint — centered when there are 0 comments, positioned for the right rail when comments exist — before highlights or cards appear. Never reserve empty right-rail space while loading.
2. **Zero document or panel skeletons:** Delete `DocumentSkeleton`, `DocumentPaperSkeleton`, and `DocumentPanelSkeleton` completely. While loading, keep the calm page canvas and header/chrome (with an accessible `sr-only` status announcement) and land straight onto the real contract page; only show recovery UI if loading actually fails.
3. **Instant Page 1 interactivity:** Clicking or hovering a highlighted explanation, instruction, or comment on Page 1 works the moment Page 1 paints — never blocked on paced tail pages `2..N` or an unused `SelectionDocument`.
4. **Highlights paint with Page 1 (<1 ms):** Highlight SVG rects and hover/click hit targets measure only the active contiguous clause ranges on visible pages, not an 800-word `TreeWalker` across unhighlighted prose. Full-page line maps build lazily only when custom drag-selection needs them.
5. **Fast cold & warm pagination across all views:** Raw DOM multi-block batching (no Svelte `flushSync` in `LayoutProfileSurface`), fixed whole-paragraph height measurement (no broken ASCII regex, no per-word `getComputedStyle`, no unnecessary post-heading `exact`), a shared imperative DOM renderer for frozen pages (keeping exact `<span data-document-token>` parity), and a wider retained in-memory geometry cache.
6. **Lean buyer startup & working disk cache:** Single streamed opening query + parallel streamed `discussions.list` in SSR (keeping `pageContext` lean and live Convex WebSockets starting immediately for revocation), deferred non-critical JS (`DocumentSearchTools`, preview ClerkJS, authoring selection/prewarm), and working buyer IndexedDB persistence with async `crypto.subtle` verification.

## Hard Constraints & Explicit Non-Goals

- **Preserve Dinu's core document model:** Fixed `816×1056` pages, exact browser-observed visual line breaks (`[startToken, endToken)`), per-word `<span data-document-token>` boundaries, overlapping SVG `mix-blend-multiply` highlights, native `Cmd+F`, and strict legal content verification.
- **No backwards compatibility:** Delete superseded components, queries, wrappers, and shims cleanly rather than keeping fallback paths.
- **Explicitly excluded (rejected during review):**
  - No IndexedDB `LayoutProfileCache` (`geometryFingerprint` embeds raw contract text, and raw DOM batching already makes Page 1 profiling a few milliseconds).
  - No `content-visibility: auto` on `.document-page` (conflicts with `DiscussionPanels` measuring offscreen thread anchors for rail packing and risks fast-scroll flashes).
  - No Vercel manifest `<link rel="modulepreload">` plumbing (marginal gain vs. build-adapter complexity; `BuyerShell` already kicks off `loadBuyerDocumentHost()` immediately in `onMount`).
  - No delaying the live Convex WebSocket revocation gate on buyer links (WS setup is off-main-thread I/O and load-bearing for `docs/invariants.md` #14).
- **Testing policy:** Do not add new tests unless requested. Maintain affected existing fixtures and assertions through refactors, run targeted checks + `npm run test:perf` at checkpoints, and run full `npm run verify` at the end.

---

## Phase 1: Discussions Layout Stability & Buyer SSR Consolidation

**Goal:** Eliminate the left → center layout jump, eliminate the 4-step post-paint discussions waterfall, remove duplicate `readOpening()` DB reads on buyer SSR, and split server validators out of client discussion chunks.

### Changes
1. **Stop reserving an empty right rail while loading (`src/lib/discussions/state/discussion-store.svelte.ts`):**
   - Change `hasVisibleRail` to `Boolean(this.threads.length || this.composer)` — remove `(this.loading && !this.authorized)`.
   - Add optional `seed?: () => DiscussionList | undefined` (forwarded to `LiveQuery` options) so SSR-streamed buyer discussions populate `threads` synchronously before Page 1 paints, while live Convex updates retire the seed and remain authoritative for revocation/updates.
   - Stop calling `bootstrapViewer()` (`POST /api/buyer/discussions/viewer`) eagerly inside `onValue`; `openReply()` and `begin()` already call `loadViewer()` on demand.
2. **Consolidate buyer SSR streams & stream discussions (`src/convex/buyer/links.ts`, `src/routes/(buyer)/+layout.server.ts`, `src/lib/buyer/startup.ts`, `src/lib/buyer/state/document-store.svelte.ts`):**
   - Replace `routeBootstrap` + `routeContent` with one streamed `routeOpening` query returning `{ status: 'unavailable' } | { status: 'current', identity, content }` so `readOpening(ctx, token)` executes once instead of twice. Keep `pageContext` untouched and strictly lean (`docs/invariants.md` #3).
   - Stream `api.discussions.discussions.list` in parallel in `+layout.server.ts` under the same `speculativeAbort` / `ServerReadOwner` budget (0 ms added to TTFB) and pass `buyerDiscussions` to `BuyerShell` → `BuyerDocument` → `DiscussionStore`.
   - Update `BuyerDocumentStore` to consume the single `buyerOpening` stream (preserving all identity/fingerprint/revocation checks and settled-SSR precedence from `docs/invariants.md` #14).
3. **Flatten buyer discussion startup (`src/lib/buyer/components/BuyerDocument.svelte`):**
   - Remove the `BuyerDiscussions.svelte` → `BuyerDiscussionSession.svelte` post-paint lazy chain (delete both wrapper files).
   - Construct and activate `DiscussionStore` directly in `BuyerDocument.svelte` (seeded from `buyerDiscussions`), so comment threads are already in memory before Page 1 finishes paginating. Keep `DiscussionPanels.svelte` lazy-loaded inside `DiscussionLayer.svelte` only when `threads.length || composer || selection || preview` demands it.
4. **Warm Comments tab discussions on hover (`src/lib/contracts/components/SavedDocumentFrame.svelte`, `src/lib/contracts/components/ContractCommentsView.svelte`, `src/lib/buyer/components/BuyerLinkBar.svelte`):**
   - When `onPreloadComments` fires on hover/focus of the Comments toggle, warm `api.discussions.discussions.list` on the authenticated Convex client (and pre-seed `ContractCommentsView`'s `DiscussionStore`) so switching tabs lands directly in its final position without shifting.
5. **Split server-only validators out of client discussion transport (`src/lib/discussions/transport.ts`, `src/convex/http.ts`, `src/routes/api/buyer/discussions/**`):**
   - Move `readDiscussionViewerPayload`, `readDiscussionWriteRequest`, and `readDiscussionRequest` (and their `convex-helpers/validators` / `v.object` imports) into `src/lib/discussions/request-validators.ts` (imported only by server/Convex ingress), keeping `transport.ts` pure client fetch/dispatch.

### Verification Checkpoint 1
- **Code & sloppiness audit:** Verify `routeBootstrap`, `routeContent`, `BuyerDiscussions.svelte`, and `BuyerDiscussionSession.svelte` are completely deleted with zero dangling references; confirm `client` discussion bundle no longer imports `convex-helpers/validators`; verify `pageContext` DB reads are unchanged.
- **Automated checks:**
  - `npm run check`
  - `npm run test:ssr`
  - `npm run test:backend -- tests/backend/buyer/page-context-ceiling.test.ts`
  - `npm run test:components -- tests/components/viewer/buyer-discussion-regressions.test.ts tests/components/contracts/comments-buyer-explanations.test.ts tests/components/viewer/buyer-header-snappiness.test.ts`

---

## Phase 2: Shared Pure-DOM Block Renderer, Fast Cold Profiling & Source Indexing Cleanup

**Goal:** Cut cold pagination from ~50 forced `flushSync` reflows/page to ~1–2 layout passes/page across all contract surfaces, preserve exact `<span data-document-token>` DOM parity via one shared builder, widen in-memory geometry caching, and remove synchronous generator overhead on cold source indexing.

### Changes
1. **Unified imperative DOM block renderer (`src/lib/document/render-dom.ts`):**
   - Implement `renderBlockFragment(fragment, options)` + `getTokenMeta(element)` (`WeakMap<HTMLElement, InlineToken>`) as the single source of truth for both `profileMode: true` and `profileMode: false`.
   - Produce byte-for-byte identical DOM structure, classes, `data-document-token`, `<ins>`/`<del>`, `lineAnchor`, table `colgroup`/`thead`/`tbody`, and `data-source-*` attributes as the current Svelte components.
   - Store `InlineToken` provenance (`visualSource`, `discussion`, `generatedOffset`, etc.) in the `WeakMap` so `annotation-projection.ts` and `dom-anchor.ts` stop calling `JSON.parse()` on DOM attributes (retain only lightweight primitive attributes needed by CSS selectors, selection, and existing tests; eliminate `serializeMetadata` `JSON.stringify` overhead).
   - Mount each placement in `src/lib/document/components/render/DocumentPage.svelte` via a lightweight Svelte action (`use:renderBlock={{ fragment, collapsed, interactive }}`), keeping `<StructuralBoundaryControls>` cleanly interleaved in Svelte when present.
   - Delete `BlockFragment.svelte`, `RevisionText.svelte`, and `SourceText.svelte` (no backwards-compatibility wrappers).
2. **Eliminate Svelte `flushSync` in `LayoutProfileSurface` (`src/lib/document/components/layout/LayoutProfileSurface.svelte`):**
   - Replace `{#each fragments}<BlockFragment ... profileMode />{/each}` and `flushSync` with direct imperative `DocumentFragment` insertion via `renderBlockFragment(fragment, { profileMode: true })` and `element.replaceChildren()` cleanup.
   - Keep `withBlocks` strictly synchronous and non-reentrant (`docs/invariants.md` #18).
3. **Fix cold-open lookahead batching (`src/lib/document/runtime/renderer.svelte.ts`, `src/lib/document/pagination/profiler.ts`, `src/lib/document/pagination/profile-batch.ts`):**
   - Fix the P30/P28 starvation bug: when pagination demands `{ type: 'prepare', blockIndex }` on a cold open, prepare a bounded lookahead prefix (e.g., up to `blockIndex + 20` within the slice deadline, stopping at EOF or slice budget) so `profiler.ts` actually has subsequent prepared blocks to batch into a single `withBlocks` transaction.
   - Raise `PROFILE_LOOKAHEAD_BLOCKS` (to ~20) and `MAX_BATCH_COST` / initial `#msPerUnit` in `profile-batch.ts` so normal 30–150 word legal paragraphs batch together (1 layout pass for ~15–20 paragraphs instead of 1 per paragraph).
4. **Fix `readParagraphBounds` fast path & unnecessary post-heading `exact` (`src/lib/document/pagination/profile-dom.ts`, `src/lib/document/pagination/paginate.ts`):**
   - In `readParagraphBounds`: remove the broken ASCII token regex (which rejected smart quotes, apostrophes, hyphens, `1.1` numbering, `$`, `%`, `—`, `____`) and remove the per-word `getComputedStyle(child)` loop (24 CSSOM reads per word) on our own `profileMode` markup. Trust the browser's real `<p>` `getBoundingClientRect().height` + computed margins whenever a paragraph fits whole.
   - In `paginate.ts` (`followingHeight()` for `keepWithNext`): profile the following paragraph with `bounds` first; if `outerHeight + nextWholeHeight <= remaining`, no split can occur and no `exact` read is needed — only upgrade to `exact` (per-word `Range.getClientRects()`) when `outerHeight + nextWholeHeight > remaining`.
   - Remove the duplicate `validateBlockLayoutProfile()` call in `LayoutProfileSurface.svelte` (already validated in `LayoutProfileCache.setBatch()`).
5. **Widen in-memory `LayoutProfileCache` (`src/lib/document/pagination/profile-cache.ts`, `src/lib/buyer/components/BuyerShell.svelte`, `src/lib/buyer/components/BuyerDocument.svelte`):**
   - Raise default LRU capacity from `256` to `2048` entries so long contracts and multi-contract workspace switching don't churn geometry.
   - Hoist `DocumentLayoutProfiles` + `<LayoutProfileSurface>` from `BuyerDocument.svelte` (inside `{#key contract.generation}`) up to `BuyerShell.svelte` so retries or state transitions reuse the same mounted surface and cache epoch.
6. **Remove synchronous generator churn in cold source indexing (`src/lib/document/source/source-index.ts`, `src/lib/document/numbering/numbering.ts`, `src/lib/document/source/validate-source.ts`):**
   - Provide direct non-generator fast loops for `buildSourceIndex()` / `buildNumberAddresses()` (used synchronously on cold mount) instead of draining per-block and per-atom `yield undefined` generator frames in a tight loop, and avoid calling `patternKey()` (`JSON.stringify`) twice per numbered block in `validate-source.ts`.

### Verification Checkpoint 2
- **Code & sloppiness audit:** Verify `BlockFragment.svelte`, `RevisionText.svelte`, and `SourceText.svelte` are deleted with zero dangling imports; double-check exact DOM/class/attribute parity between `profileMode: true` and `profileMode: false` (margins, `is-title`, `is-final`, `<ins>`/`<del>`, `lineAnchor`, table `colgroup` fixed layout, heading `id` & `tabindex`); confirm `withBlocks` stays synchronous and clears DOM in `finally`.
- **Automated checks:**
  - `npm run check`
  - `npm run test:perf`
  - `npm run test:components -- tests/components/viewer/progressive-viewer-snappiness.test.ts tests/components/viewer/document-snappiness.test.ts tests/components/viewer/viewer-snappiness.test.ts tests/components/creation/creation-snappiness.test.ts`

---

## Phase 3: Instant Highlight Painting, Lazy Line Maps & Incremental DOM Observers

**Goal:** Paint highlights in <1 ms alongside Page 1 (eliminating the 2–3 frame pop-in), defer full-page `buildLineMaps()` until drag-selection needs it, eliminate O(P²)/O(N²) progressive DOM scans, and kill whole-document hover invalidation.

### Changes
1. **Merge adjacent token ranges & use `WeakMap` provenance (`src/lib/document/annotations/annotation-projection.ts`):**
   - Coalesce contiguous token elements within the same block/fragment into **1 `Range` per contiguous run** instead of allocating 1 `Range` per individual word (e.g., 1 `Range` for a 100-word clause instead of 100 `Range`s).
   - Read `InlineToken` provenance via `getTokenMeta(token)` instead of `JSON.parse(token.dataset.visualSource)`.
   - Scope `positionOwners()` to only pages whose geometry actually changed or were measured, instead of rewriting styles on every owner across all pages on every frame.
2. **Direct-range highlight measurement + lazy `buildLineMaps()` (`src/lib/document/highlights/controller.ts`, `src/lib/document/highlights/geometry.ts`, `src/lib/document/components/viewer/DocumentViewer.svelte`):**
   - Compute SVG highlight rects and hover/click hit rects for active annotation/comment/search groups directly from their contiguous `Range.getClientRects()` snapped to container `lineHeight` bands (~5–15 calls/page, <1 ms).
   - Construct `DocumentHighlightController` immediately once `viewer.pagesVisible` and `hasHighlightDocument` are true (drop the `afterPaint()` wait and 1-page-per-frame throttle for initial Page 1 highlights).
   - Build full-page `buildLineMaps()` lazily only when native/authoring selection or `characterBounds` actually demands it, preserving 100% of custom selection band snapping.
   - Fix `#observeContent()` O(P²) `querySelectorAll` and per-append `getComputedStyle()` by registering only newly appended pages incrementally.
3. **Incremental discussion DOM indexing & shared observer (`src/lib/discussions/components/DiscussionPanels.svelte`, `src/lib/discussions/dom-anchor.ts`):**
   - Cache indexed pages by page element/number so progressive page appends only index newly mounted pages instead of wiping `domCache` and rescanning all mounted spans (`O(N²)` → `O(N)`).
   - Read token metadata via `getTokenMeta()` instead of `JSON.parse(dataset.discussionOrigin)` + `.closest()`.
   - Replace per-card `new ResizeObserver(schedule)` inside `observeCard` with one shared `ResizeObserver` owned by `DiscussionPanels`.
4. **Remove universal hover selector (`src/lib/document/components/document.css`):**
   - Replace `.document-stage[data-clause-hover]:not([data-source-selection-enabled]) *` with `.document-stage[data-clause-hover]:not([data-source-selection-enabled])` (let `cursor: pointer` inherit instead of invalidating style across 25k spans on every pointer move).

### Verification Checkpoint 3
- **Code & sloppiness audit:** Verify overlapping highlights (explanations, instructions, redlines, comments, search), hover cursor inheritance over text vs. `[data-document-chrome]`, drag-selection gap snapping, and comment rail anchor packing.
- **Automated checks:**
  - `npm run check`
  - `npm run test:components -- tests/components/viewer/selection-gesture.test.ts tests/components/viewer/selection-gap.test.ts tests/components/viewer/search-overlay-snappiness.test.ts tests/components/viewer/viewer-snappiness.test.ts tests/components/viewer/progressive-viewer-snappiness.test.ts tests/components/viewer/buyer-discussion-regressions.test.ts`

---

## Phase 4: Immediate Page-1 Interactivity & Dead Engine Work Removal

**Goal:** Make Page 1 clickable/interactive the instant it paints across all surfaces, skip building `SelectionDocument` and mounting ~800 invisible `<StructuralBoundaryControls>` when not needed, and remove duplicate full-document work.

### Changes
1. **Unlock Page-1 clicks/hover immediately (`src/lib/document/components/viewer/DocumentViewer.svelte`, `src/lib/document/annotations/panel-anchor.ts`):**
   - Instantiate `DocumentGestureInteractions` as soon as `highlights` and `highlightDocument` (including `earlyHighlightDocument`) are ready — do not gate on `pageElementsSnapshot === snapshot`.
   - Enable `canOpenPlaybookItems` / `navigationCapable` on revealed pages once `viewer.pagesVisible && hasHighlightDocument` is true (keeping `DocumentSelectionController` / authoring drag-selection gated on `SelectionDocument` only when `sourceSelectionEnabled` is true).
   - Update `panelTargetBounds()` in `panel-anchor.ts` so text-target anchoring resolves directly from the mounted pages / projected `AnnotationRegistry` occurrence instead of scanning all 25k `selectionDocument.occurrences`.
   - Fix the progressive page-mount `$effect` (`DocumentViewer.svelte:1724-1823`) so newly closed pages append into the running mount loop instead of aborting (`abort.abort()`) and restarting scheduler timers on every page.
   - Skip the `beforeCommit` scroll-anchor DOM scan on cold initial load (when there was no previous snapshot or `scrollTop === 0`).
2. **Skip `SelectionDocument` & `<StructuralBoundaryControls>` on read-only views (`src/lib/document/runtime/renderer.svelte.ts`, `src/lib/document/components/viewer/DocumentViewer.svelte`, `src/lib/document/components/render/DocumentPage.svelte`):**
   - Pass `includeSelectionDocument` (true only when `sourceSelectionEnabled` is true or structural boundary annotations exist) into `renderer.request(...)`.
   - When false (`BuyerDocument`, `ContractCommentsView`, and Negotiate views with no structural boundaries), skip `iterateSelectionDocument()` (~15k–30k frozen `TextOccurrence` objects) and mount 0 `<StructuralBoundaryControls>` components.
3. **Deduplicate full-document passes & drop unused imports (`src/lib/document/components/viewer/DocumentViewer.svelte`, `src/lib/document/compose/compose.ts`, `src/lib/document/compose/composition-artifacts.ts`):**
   - Compute `readableAnnotations()` once per `(annotationItems, highlightDocument)` instead of twice via separate `displayedAnnotations` and `highlightAnnotations` `$derived`s.
   - Avoid running `iterateChangeConflicts` twice (once in `DocumentViewer` and again in `DocumentCompositionEngine`).
   - In `compose.ts`, skip the upfront per-container `JSON.stringify([])` loop when no container annotations exist (`effective` view), and avoid double/triple-escaping JSON cache keys in `composition-artifacts.ts`.
   - Delete the unused `const resources = getDocumentResources()` import/call in `DocumentViewer.svelte` (stops pulling 735 lines of workspace retention code into buyer chunks).

### Verification Checkpoint 4
- **Code & sloppiness audit:** Verify Page-1 click/hover before tail completion, panel opening & focus restoration, Negotiate concession toggling + redlines + review tags, `/template` authoring drag-selection + boundary insertion, and Comments tab.
- **Automated checks:**
  - `npm run check`
  - `npm run test:perf`
  - `npm run test:components -- tests/components/viewer/ tests/components/contracts/ tests/components/authoring/`

---

## Phase 5: Remove All Document/Panel Skeletons, Fix Buyer IndexedDB & Startup Hygiene

**Goal:** Eliminate every cringe document/panel skeleton across contract surfaces, stop non-critical chunks/SDKs from competing with Page 1, fix buyer IndexedDB persistence + main-thread SHA-256 stalls, and strip dead buyer bundle weight.

### Changes
1. **Eliminate all document & panel skeletons across contract surfaces:**
   - Delete `src/lib/document/components/skeletons/DocumentSkeleton.svelte`, `DocumentPaperSkeleton.svelte`, and `DocumentPanelSkeleton.svelte` (and the `skeletons/` directory if empty).
   - Update all contract/template loading surfaces to render a clean, calm page canvas with accessible `sr-only` status text (no blank white paper boxes, no pulsing gray skeleton bars, no comment-rail skeletons):
     - `src/lib/document/components/layout/DocumentWorkspaceLayout.svelte` (keep the document stage cleanly empty until Page 1 is ready; never render `DocumentPanelSkeleton`).
     - `src/lib/buyer/components/BuyerDocumentFrame.svelte`, `BuyerContractPage.svelte`, `BuyerShell.svelte`.
     - `src/lib/contracts/components/ContractRoute.svelte`, `SavedContract.svelte`, `SavedDocumentFrame.svelte`.
     - `src/lib/workspace/components/TemplateEditorHost.svelte`.
     - `src/routes/(app)/(workspace)/contracts/(document)/[id]/Loading.svelte` and `src/routes/(app)/(workspace)/template/Loading.svelte` (preserve the `Loading.svelte` route files so Frame-0 loading-bundle verification stays clean, rendering only the quiet accessible status frame with zero skeleton markup).
2. **Stop non-critical JS/CSS from competing with Page 1:**
   - `src/lib/document/components/tools/DocumentTools.svelte`: defer `loadDocumentSearch` until the user clicks Search, presses `Cmd/Ctrl+F`, or after Page 1 paints (idle) — not eagerly before Page 1 paints.
   - `src/lib/buyer/state/seller.svelte.ts`: when SSR `initialPageContext` already classified the user as `'seller'`, yield 1 `afterPaint` after Page 1 before executing `loadAccount()` (ClerkJS download/parse), while keeping live Convex WS `currentState` starting immediately on mount as the revocation gate.
   - `src/lib/document/components/viewer/DocumentViewer.svelte`: dynamically import authoring-only `DocumentSelectionController` (~1,400 lines) only when `sourceSelectionEnabled` is true, and `prewarmSavedConcessions` only when `renderer.view !== 'effective'`.
   - `src/app.css`: move `@fontsource/newsreader/400.css` and `@fontsource/newsreader/500.css` out of global `app.css` into the two components that actually use `font-editorial` (`src/lib/auth/components/AuthQuotePanel.svelte` and `src/lib/csm/components/CsmWidget.svelte`).
3. **Fix buyer IndexedDB persistence & async SHA-256 verification:**
   - `src/lib/buyer/state/document-store.svelte.ts`: when a fast SSR load wins before `liveLinkObserved` turns true, persist the accepted template version to `BuyerContentStorage` once `liveLinkObserved` confirms the link is live (instead of silently never populating disk cache).
   - `src/lib/data/immutable-source-storage.ts` & `src/lib/document/source/content-wire.ts`:
     - Eliminate the double `validTemplate()` scan on disk hits (pass the already-validated `blocks` receipt cleanly instead of wrapping in a fresh object that misses the WeakMap).
     - Replace synchronous main-thread `@noble/hashes/sha2.js` SHA-256 in `sourceFingerprint` / `contentFingerprint` on disk reads with native async `crypto.subtle.digest('SHA-256', ...)` (falling back to `@noble/hashes` only in environments lacking `crypto.subtle`).

### Verification Checkpoint 5 (Final End-to-End Audit)
- **Code & sloppiness audit:**
  - Confirm zero remaining imports or references to `DocumentSkeleton`, `DocumentPaperSkeleton`, `DocumentPanelSkeleton`, `BlockFragment.svelte`, `RevisionText.svelte`, `SourceText.svelte`, `BuyerDiscussions.svelte`, `BuyerDiscussionSession.svelte`, `routeBootstrap`, or `routeContent`.
  - Review every row of `docs/invariants.md` and update documented boundaries/file paths where the refactor cleanly improved them (e.g., `render-dom.ts` parity, unified `routeOpening` stream).
  - Review full `git diff --stat` for accidental edits, leftover debug code, or unused exports.
- **Full automated verification:**
  - `npm run verify` (`npm test && npm run test:perf && npm run build && npm run verify:loading-bundles`)
  - Report every automated guarantee verified and list any visual/browser-only behaviors (e.g., first-paint visual smoothness in real Chrome/Safari, zero horizontal jump on commented vs. uncommented buyer links) left for manual browser verification.
