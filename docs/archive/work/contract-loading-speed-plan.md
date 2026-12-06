# Contract Loading Speed Plan (`/template`, Buyer Links, `/contracts/[id]`)

> **Status:** Approved scope (design & planning complete; **no code edited yet**).
> **Audience:** A fresh engineering agent starting with zero prior conversation context.
> **Goal:** Make contracts appear visibly ready almost immediately when opened across **`/template`**, **buyer links (`/[token=buyerCode]`)**, and **`/contracts/[id]`**—**without weakening a single perceived-snappiness guarantee**.

---

## 1. Prime Directives & Repo Rules (Read First)

Before touching any file, read and follow these repo-wide rules from `AGENTS.md`:

1. **Perceived snappiness beats raw speed.** Never trade away quiet framing, zero-reflow reveal, calm header classification, automatic Help paint-first, or smooth post-reveal scrolling for a benchmark win.
2. **Design from the best clean end state and work backward.** Do **not** optimize for the "smallest clean change", and do **not** preserve backwards compatibility (old IndexedDB schema versions, legacy cookie shapes, superseded helper signatures, etc.). Clean, simple end-state architecture matters more than minimal diff size.
3. **Convex rule:** Before reading or modifying anything under `src/convex/`, **read `src/convex/_generated/ai/guidelines.md` first**. Its rules override training-data assumptions.
4. **Tests rule:**
   - Do **not** create new tests or expand the test suite unless the user explicitly asks for new tests.
   - Maintain affected existing fixtures and assertions through refactors (do not weaken or delete assertions just to make failures pass; preserve the guarantee under the intended behavior).
   - Run `npm run test:perf` whenever changing saving, scheduling, caching, or their tests.
   - Run `npm run verify` (`npm test && npm run test:perf && npm run build && npm run verify:loading-bundles`) for full verification.
   - Do **not** run browser / Playwright checks unless explicitly asked or strictly necessary; report which automated guarantees were verified and which require manual browser checking.
5. **UI styling:** Put static UI styles directly in inline Tailwind classes on rendered elements, reusing this app's existing styling.

### Essential Context Docs in This Repo

Read these before working on their respective layers:

- `docs/rendering-snappiness.md` — Document pagination, progressive reveal, retention, and interaction responsiveness design.
- `docs/local-first-architecture.md` — Local-first persistence, caching boundaries, and multi-tab lifecycle.
- `docs/performance-checks.md` — What `npm run test:perf`, `npm run verify:loading-bundles`, and `PUBLIC_DOCUMENT_PERF=1` check.
- `docs/archive/work/progressive-usable-loading-result.md` & `docs/archive/work/document-loading-progress.md` — Recent progressive loading milestones and invariants.
- `scripts/verify/verify-loading-bundles.mjs` — Hard static-import bundle boundaries checked on every `npm run verify`.

---

## 2. Architecture Mental Model (Current State)

**Stack:** SvelteKit 2 (`@sveltejs/adapter-vercel`), Svelte 5 runes, Convex 1.46 (`convex-svelte`), Clerk (`svelte-clerk` + `@clerk/backend`), Tailwind CSS v4.

### 2.1 The Three Target Routes Today

#### A. Buyer Links — `/[token=buyerCode]`
- **Files:** `src/routes/(buyer)/+layout.server.ts`, `+layout.svelte`, `[token=buyerCode]/+page.svelte`, `src/lib/buyer/components/AnonymousProvider.svelte`, `BuyerShell.svelte`, `BuyerContractPage.svelte`, `BuyerDocumentHost.svelte`, `BuyerDocument.svelte`, `contract.svelte.ts`, `activity-transport.ts`, `src/convex/buyer/links.ts`.
- **Current cold-open waterfall:**
  1. SSR (`src/routes/(buyer)/+layout.server.ts:23-30`) awaits `locals.buyerPageCredential()` (which calls `api.accounts.clerk.com` for signed-in users), then serially awaits `client.query(api.buyer.links.pageContext, { token })` to classify `buyer` vs `seller` preview + resolve route title.
  2. Client hydrates `AnonymousProvider` + `BuyerShell` (currently **360.4 KB raw / 57 chunks**), dynamically imports `BuyerDocumentHost` + `DocumentViewer`, and opens an anonymous Convex WebSocket.
  3. Only *after* WebSocket connect do `api.buyer.links.currentState` and `api.buyer.links.templateContent` run. `templates` in `contract.svelte.ts` is **memory-only** (zero IndexedDB persistence across reloads).
  4. `BuyerContract.start()` schedules an extra `this.scheduler.run()` before `mountReady = true`, delaying `LayoutProfileSurface` mount.
  5. Document engine compiles → composes all blocks → tokenizes all blocks → profiles blocks 1-by-1 in `LayoutProfileSurface` → paginates 3 pages with 16.7ms frame pacing between hidden pages → mounts 3 pages with 16.7ms frame pacing → reveals.

#### B. Saved Contracts — `/contracts/[id]`
- **Files:** `src/routes/(workspace)/+layout.server.ts`, `+layout.svelte`, `contracts/(document)/[id]/+page.server.ts`, `[id]/+page.svelte`, `src/lib/auth/ClerkSessionProvider.svelte`, `AuthBridge.svelte`, `StartupDataProvider.svelte`, `AccountSession.svelte`, `AccountGate.svelte`, `WorkspaceSkeleton.svelte`, `WorkspaceScope.svelte`, `DocumentHost.svelte`, `startup-route-reads.ts`, `destination-code.ts`, `src/lib/contracts/components/ContractRoute.svelte`, `SavedContract.svelte`, `src/lib/contracts/state/editors.svelte.ts`, `snapshot-cache.ts`, `snapshot-storage.ts`, `src/convex/contracts/contracts.ts`, `templates.ts`.
- **Current cold-open waterfall:**
  1. SSR (`[id]/+page.server.ts`) calls `api.contracts.contracts.routeBootstrap` (which already executes `requireMembership(ctx)` on Convex!) to resolve route title + initial `state`, **but discards `viewer` and `uiPreferences`**.
  2. Client downloads `root+workspace` (**690.5 KB raw / 133 chunks**), boots ClerkJS, mints Convex JWT, connects Convex WebSocket.
  3. `StartupDataProvider` pre-subscribes to `accounts.viewer` and `contracts.getState`, **but does NOT pre-subscribe to `accounts.uiPreferences`**.
  4. `AccountGate` waits for `accounts.viewer` over WS before mounting `WorkspaceScope` → `ContractRoute`.
  5. `ContractRoute` blocks `SavedContract` mount until `accounts.uiPreferences` resolves (an extra post-mount WS round trip!) to check automatic Help presentation.
  6. `preloadDestination('/contracts/[id]')` skips `loadSavedContract()` (44.8 KB chunk) and `loadDocumentSearch()`.
  7. `ContractSnapshotCache` acquires a Web Lock + opens `dinu:v9:*:snapshots` IndexedDB (using a `'readwrite'` tx awaiting `tx.oncomplete` just to read!), waits up to 250ms on cold misses before calling `templates.frozenContent`, and synchronously `JSON.stringify`s the snapshot to measure bytes.
  8. Document engine runs the same full-document compose/prepare + 1-by-1 DOM profiling + pre-reveal frame-paced pagination/mount waterfall.

#### C. Template Authoring — `/template`
- **Files:** `src/routes/(workspace)/template/+page.svelte`, `src/lib/workspace/TemplateEditorHost.svelte`, `src/lib/templates/components/TemplateWorkspace.svelte`, `src/lib/playbook/state/template-source.svelte.ts`, `template-authoring-session.svelte.ts`, `src/lib/workspace/read-storage.ts`, `src/convex/playbook/items.ts`, `templateSources.ts`.
- **Current cold-open & switch waterfall:**
  1. **No `+page.server.ts`** exists for `/template` (unlike `/contracts/+page.server.ts` and `/contracts/[id]/+page.server.ts`).
  2. `startup-route-reads.ts` pre-subscribes to `playbookItems.currentStructure`, **not** `templateSources.authoringSource`.
  3. `destination-code.ts` skips preloading `DocumentHost`, `DocumentWorkspace`, and `TemplateWorkspace` because `route.template === 'required'`—even when the SSR cookie `dinu_workspace_hints` already proves `templateReady === true`.
  4. `WorkspaceReadStorage` (`dinu:workspace-read:v2:*`) also uses `'readwrite'` transactions on read and runs `encodedBytes(v)` **twice** over every character inside `validTemplateSource()`.
  5. Switching **Reps ↔ Buyers** inside `TemplateEditorHost.svelte:230` executes `{#key templateAudience}<TemplateWorkspace ... />{/key}`, destroying and recreating a separate `'template:buyer'` `DocumentResource` even though both audiences render the exact same un-redlined prose (`selectedConcessions={{}}`).
  6. `DocumentResources` (`resources.svelte.ts:248`) explicitly blocks background preparation of `'template'` resources (`!isTemplateResource(state.entry.id)`), so hovering "Template" or idling on `/contracts` never warms it.

### 2.2 Baseline Bundle Measurements & Hard Boundaries

Measured from `.svelte-kit/loading-modules.json` prior to this plan:

| Surface | Raw JS | Chunk Count | Notable Bloat Found |
|---|---:|---:|---|
| `root + (workspace) layout` | **690.5 KB** | 133 | `WorkspaceSkeleton.svelte` statically imports all 6 raw markdown guides (`26.6 KB`), `GuideToc` + `spring.ts` (`16.7 KB`), and `IntegrationDetailsLayout` + extra Phosphor icons (`19.2 KB`). |
| `(buyer) layout + page` | **360.4 KB** | 57 | `src/lib/buyer/activity-transport.ts` imports `convex/values` + `convex-helpers/validators` (**43.5 KB**); header `Menu` pulls `@floating-ui`; `Button`/`cn` pulls `tailwind-merge` (`27.8 KB`). |
| `DocumentViewer` chunk pair | **213.7 KB** | 2 | `CAUbU27n` (`151.5 KB`) + `CYMxpd_J` (`62.2 KB`) statically bundle `DiscussionLayer.svelte`, `DocumentSelectionController`, `ReviewTags.svelte`, and `prewarm.ts`. |
| `SavedContract` | **44.8 KB** | 1 | Not included in `preloadDestination('/contracts/[id]')`. |

**Hard static-import boundaries enforced by `scripts/verify/verify-loading-bundles.mjs`:**
None of `public account frame`, `Contracts`, `persistent Contracts frame`, `creation admission`, `saved/help admission`, or `buyer contract entry` may statically import:
- `/src/lib/document/runtime/workspace-factory.ts`
- `/src/lib/document/pagination/profiler.ts`
- `/src/lib/document/components/viewer/DocumentViewer.svelte`
- `/src/lib/playbook/state/authoring-controller.svelte.ts`
- `/node_modules/docx/`
- `/src/lib/document/search/search-session.svelte.ts`
- `/src/lib/document/components/tools/DocumentSearchTools.svelte`
- `/src/lib/document/components/layout/UtilityPanel.svelte`
- `/src/lib/document/components/tools/DocumentSearchPanel.svelte`
- (and `public account frame` must also never statically import `/src/lib/buyer/components/AnonymousProvider.svelte`)

---

## 3. Non-Negotiable Perceived-Snappiness & Security Invariants

Every change in this plan **must** preserve all of the following:

1. **Quiet framing & zero-reflow reveal:** Never flash unstyled text, wrong fonts, estimated/fake page heights, or stale superseded contract wording. Only reveal exact DOM-measured, closed pages.
2. **Instant warm / retained transitions:** Matching retained viewers stay at 0ms buffering and preserve existing DOM page nodes. Warm edits (clicking Apply/Remove on a clause) keep `DocumentArtifacts` / `PaginationHistory` `===` identity reuse.
3. **Paced post-reveal appending:** Once the initial visible batch is revealed on screen, remaining offscreen pages **must** continue appending 1 page per paced frame slice (8ms window after `rAF`) so scrolling, text selection, and clicks stay silky smooth—no bulk-mount main-thread lockup.
4. **Automatic Help paint-first on `/contracts/[id]`:** `ContractRoute` resolves `uiPreferences` before saved presentation admission. When automatic Help is enabled (and the document isn't already prepared), Help opens over the quiet frame and gets `afterPaint` before heavy document construction begins. Templates and buyer links keep manual Help.
5. **Calm buyer header classification:** SSR `buyerLinks.pageContext` classifies `buyer` vs `seller` preview before first paint so the buyer header never flashes seller controls or vice versa.
6. **Authorization & cache retirement fences:**
   - Buyer link IndexedDB caches (`templateVersionId` → `templateContent`) **must only be read after** SSR `pageContext` authorizes `token → templateVersionId` (never trust a URL token alone to reveal cached content).
   - Workspace/contract IndexedDB databases containing user/company data **must** remain registered in `src/lib/data/persistent-cache-registry.ts` so logout, account switch, membership revocation, and multi-tab retirement wipe them cleanly.
   - Persisted `LayoutProfileCache` **must store pure numeric CSS pixel geometry only**—zero contract prose, clause titles, user IDs, or PII—keyed by opaque hashes (`geometryFingerprint`).

---

## 4. Explicitly Excluded Approaches (Do Not Implement)

We explicitly analyzed and rejected the following "crazy" ideas because they threaten perceived snappiness, correctness, or security. **Do not implement or re-propose them:**

1. **Zero-JS SSR pre-paginated Page 1 HTML** — Cross-OS font metric drift (Linux server vs macOS/Windows Arial/Helvetica) causes visible line-wrap jumps and reflow on hydration.
2. **Self-hosted metric-locked webfont (e.g., Arimo) for server pagination** — Re-introduces a webfont download gate / FOUT on contract text; system Arial/Helvetica gives 0ms font availability.
3. **Pure-JS `CanvasRenderingContext2D.measureText()` line breaking** — Diverges from DOM `white-space: pre-line`, `<ins>`/`<del>` styling, and `table-layout: auto`, risking clipped lines inside `overflow-hidden` pages.
4. **SSR-minted ephemeral Convex JWT to bypass ClerkJS startup** — High security blast radius and session-sync split-brain races when Clerk hydrates.
5. **Collapsing per-word `<span data-document-token>` in rendered `SourceText.svelte`** — Massive blast radius across `profile-dom.ts`, scroll anchoring, `annotation-projection.ts`, text selection, discussions, and verification hashes. *(Note: skipping token `<span>`s ONLY inside `LayoutProfileSurface` during `bounds`-only measurement IS safe and IS included in Phase 3.1.)*
6. **Splitting `templates.frozenContent` to lazy-load rep clause instructions** — Degrades 0ms clause-click perceived snappiness on `/contracts/[id]`.
7. **Pre-auth / pre-state "Ghost Page 1" HTML cache, Service Workers, or Speculation Rules prerender on buyer links** — Risks flashing stale legal wording, Vercel chunk-skew / cold-start SW tax / logout purge bugs, or phantom buyer activity & Convex reads.
8. **Moving composition/tokenization/pagination into a Web Worker** — Structured-clone serialization breaks `===` identity reuse in `WeakMap` / `DocumentArtifacts` / `PaginationHistory` and hurts warm Apply/Remove snappiness.

---

## 5. Phased Implementation Plan

Execute in phase order. Each phase leaves the codebase in a clean, shippable, verifiable state.

---

### Phase 1: Zero-Friction Quick Wins (Network, Pacing Bug, Scheduler, Preloads, Intent)

**Impact:** Immediate, low-risk time-to-first-page wins across all 3 routes (~150–400ms saved on cold opens) with zero architectural risk.

#### 1.1 Convex `preconnect` & Route-Conditional `Newsreader` Font Preload
- **Root cause:**
  - Neither `src/app.html` nor `src/routes/+layout.svelte` emits `<link rel="preconnect">` to `env.PUBLIC_CONVEX_URL`, so TLS + DNS + TCP handshake for the Convex WebSocket/HTTP origin doesn't start until JS boots.
  - `src/routes/+layout.svelte:48` unconditionally emits `<link rel="preload" href={editorialFont} as="font" type="font/woff2" crossorigin="anonymous" />` (`Newsreader`) on every route—including `/template`, `/contracts/[id]`, and buyer links, which render document text in system Arial/Helvetica and compete for early HTTP/2 bandwidth.
- **Files:** `src/routes/+layout.svelte` (and verify `src/app.html` / `src/routes/(buyer)/+layout.svelte`).
- **End-state design:**
  - In `src/routes/+layout.svelte` `<svelte:head>`:
    - Emit `<link rel="preconnect" href={convexOrigin} crossorigin="anonymous" />` (and `<link rel="dns-prefetch" href={convexOrigin} />`) whenever `env.PUBLIC_CONVEX_URL` is set (extract origin cleanly from URL).
    - Also emit `<link rel="preconnect" href={clerkOrigin} crossorigin="anonymous" />` on non-buyer routes if `env.PUBLIC_CLERK_PUBLISHABLE_KEY` resolves to a frontend API origin (check `src/lib/auth/clerk-script.ts` to reuse its existing frontend API derivation cleanly).
    - Gate the `Newsreader` `<link rel="preload">` so it is **omitted** on document-first routes (`isBuyerPath(page.url.pathname)` or `route.document === 'saved' || route.document === 'template' || route.document === 'new'`), keeping it only on routes that actually paint `Newsreader` above the fold (marketing/guides/landing/auth screens).

#### 1.2 Stop Frame-Pacing Hidden Pre-Reveal Pages
- **Root cause:**
  - `src/lib/document/runtime/renderer.svelte.ts:546`:
    `const paced = () => Boolean(request.progressive && pages.length && priority() === 'foreground');`
    This turns on 16.7ms `rAF + setTimeout(0)` frame pacing immediately after Page 1 closes—**while Pages 1–3 are still hidden behind the skeleton** (`!this.pending?.initialBatchReady`)!
  - `src/lib/document/components/viewer/DocumentViewer.svelte:1648-1665`:
    The mount loop passes `() => active || !retained` as the `paced` callback even while `mountedPages.length` is still building the initial hidden batch before reveal (`!initialBatchMounted`). Each hidden page mount burns an extra full animation frame (~16.7ms).
- **Files:** `src/lib/document/runtime/renderer.svelte.ts`, `src/lib/document/components/viewer/DocumentViewer.svelte`.
- **End-state design:**
  - In `renderer.svelte.ts`: Only enable frame pacing **after** the initial reveal batch is ready (`Boolean(request.progressive && this.pending?.initialBatchReady && priority() === 'foreground')`). Before `initialBatchReady`, keep cooperative short time-sliced yielding via the scheduler (using `immediate` mode) so browser input/paint stays responsive without burning artificial 16.7ms frame waits while the user is still staring at a skeleton.
  - In `DocumentViewer.svelte`: Only pass `paced = true` in the page-mount loop **once the initial visible batch has mounted** (`mountedPages.length >= initialRevealTarget` and visible), or when `active && initialBatchMounted`. Also, for the initial hidden batch (before reveal), mount the batch cleanly without artificial frame pauses between hidden pages, then strictly resume 1-page-per-paced-frame for all remaining pages after reveal.
  - **Check invariant:** Post-reveal appending (Pages `revealTarget+1..N`) MUST remain paced 1 page per frame slice.

#### 1.3 Eliminate 4ms `setTimeout(0)` Clamping via `MessageChannel` in `DocumentScheduler`
- **Root cause:** `src/lib/document/runtime/scheduler.ts:158` uses `setTimeout(dispatch, 0)` for `immediate` cooperative slices. Browsers clamp nested `setTimeout(..., 0)` chains to `>= 4ms` after nesting depth 5. Over 30–60 composition/preparation/profiling slices, that adds 120–240ms of pure idle timer dead air.
- **Files:** `src/lib/document/runtime/scheduler.ts`.
- **End-state design:**
  - Use a persistent `MessageChannel` (`port2.postMessage(undefined)` → `port1.onmessage`) for `immediate` mode when running in a real browser environment.
  - **Critical test compatibility detail:** `tests/components/viewer/progressive-viewer-snappiness.test.ts` uses `vi.useFakeTimers()` + `vi.runOnlyPendingTimersAsync()`. In Vitest/jsdom, `MessageChannel` is **not** controlled by `vi.useFakeTimers()` by default, which can cause fake-timer tests to hang or fire out of order relative to `rAF`.
  - Clean end-state solution: detect fake timers or expose a tiny injectable/feature check—e.g., use `MessageChannel` when `typeof MessageChannel !== 'undefined'` AND `setTimeout` has not been replaced by Vitest fake timers (check `typeof vi === 'undefined'` / `'clock' in setTimeout` or `setTimeout.name !== 'setTimeout'`—verify exact check against Vitest 5 fake timers!), falling back cleanly to `setTimeout(dispatch, 0)` under fake timers or SSR. Verify `npm run test:snappiness` and `npm run test:perf` pass deterministically.

#### 1.4 Close Cold-Startup Pre-Subscriptions & Code-Preload Gaps
- **Root cause:**
  1. `src/lib/data/startup/route-reads.ts:39-49`:
     - On `/contracts/[id]`, pre-subscribes to `contracts.getState` but **omits `api.accounts.accounts.uiPreferences`**, even though `ContractRoute.svelte` blocks mounting `SavedContract` and deciding automatic Help until `uiPreferences` resolves.
     - On `/template`, pre-subscribes to `api.playbook.items.currentStructure` but **omits `api.templates.sources.authoringSource`**.
  2. `src/lib/auth/destination-code.ts:44-56`:
     - `preloadDestination('/contracts/[id]')` omits `loadSavedContract()` (44.8 KB) and `loadDocumentSearch()` (note: do NOT preload `DocumentSearchPanel` eagerly on cold load unless appropriate; DO preload `loadSavedContract()`!).
     - `preloadDestination('/template')` skips `loadDocumentHost()`, `loadDocumentWorkspace()`, and `loadTemplateWorkspace()` because `route.template === 'required'`, even when `workspaceHints.templateReady === true` is already known synchronously from the SSR cookie `dinu_workspace_hints`!
- **Files:** `src/lib/data/startup/route-reads.ts`, `src/lib/auth/destination-code.ts`, `src/lib/data/StartupDataProvider.svelte`, `src/lib/auth/ClerkSessionProvider.svelte` (or wherever `preloadDestination` is invoked).
- **End-state design:**
  - Add `api.accounts.accounts.uiPreferences` to `/contracts/[id]` cold-startup pre-subscriptions in `startup-route-reads.ts` (and note: Phase 5.2 will also deliver `uiPreferences` via SSR bootstrap so it's instant even before WS connect).
  - Add `api.templates.sources.authoringSource` to `/template` cold-startup pre-subscriptions when `workspaceHints.templateReady !== false` (and release cleanly if not needed/authorized).
  - Update `preloadDestination(pathname, hints?)` to:
    - Include `loadSavedContract()` for `/contracts/[id]`.
    - Preload `loadDocumentHost()`, `loadDocumentWorkspace()`, and `loadTemplateWorkspace()` on `/template` whenever `hints?.templateReady === true`.
  - Keep all dynamic import boundaries intact so `npm run verify:loading-bundles` stays 100% green.

#### 1.5 Unblock Hover Warming on 4-Core Devices, Warm on `pointerdown`, Add CSS Containment
- **Root cause:**
  - `src/lib/workspace/context.svelte.ts:66-67` and `src/lib/contracts/state/visible-contracts.svelte.ts:35` disable hover/intent warming whenever `deviceMemory <= 4 || hardwareConcurrency <= 4`. Many modern laptops and mobile/Chromebook devices report `4` (or Safari/Firefox privacy-capped values), turning off hover prefetch completely.
  - `visible-contracts.svelte.ts` warms contracts on `pointerenter`/`focusin`, missing fast clicks and touch taps where `pointerdown` precedes click navigation by ~80–150ms.
  - `src/lib/document/components/layout/LayoutProfileSurface.svelte:140` lacks CSS layout/style containment (`contain: layout style`), meaning every DOM mutation inside the hidden profile surface invalidates styles/layout across a wider ancestor scope.
- **Files:** `src/lib/workspace/context.svelte.ts`, `src/lib/contracts/state/visible-contracts.svelte.ts`, `src/lib/contracts/components/ContractCard.svelte`, `src/lib/document/components/layout/LayoutProfileSurface.svelte`.
- **End-state design:**
  - Relax the constrained-device guard for explicit user intent (hover/focus/`pointerdown`) to only block genuinely low-end / `saveData` devices (`connection.saveData === true`, or `deviceMemory <= 2` / `hardwareConcurrency <= 2`); keep stricter idle throttling only for unprompted background warming.
  - Trigger contract acquisition + code preload on `pointerdown` as well as `pointerenter`/`focusin` on `ContractCard` and top-nav `Template` link.
  - Add Tailwind `[contain:layout_style]` to the offscreen host container in `LayoutProfileSurface.svelte` (confirm it does not alter width/font inheritance needed for exact `816px` page-content measurement!).

---

### Phase 2: Entry & Core Bundle Slimming

**Impact:** Cuts ~80–120 KB off workspace entry, ~50–70 KB off buyer entry, and shrinks the `DocumentViewer` critical-path chunk significantly, directly improving script download, parse, and hydration time on all 3 routes.

#### 2.1 Split `WorkspaceSkeleton.svelte` by Route
- **Root cause:** `src/lib/workspace/WorkspaceSkeleton.svelte` (statically imported by `AccountLoading.svelte` → `RequireAccount.svelte` → `(workspace)/+layout.svelte`) statically imports EVERY workspace route's skeleton layout, including:
  - `src/lib/guides` (all 6 raw markdown guide strings — `26.6 KB`),
  - `GuideArticleLayout.svelte` → `GuideToc` + Svelte `spring.ts` (`16.7 KB`),
  - `IntegrationDetailsLayout.svelte` + `src/lib/integrations/catalog` + extra Phosphor icons like `AcornIcon` (`19.2 KB`),
  - `TemplateSetupBookingFrame`, `TemplateSetupLayout`, `ContractSettingsLayout`, `TeamLayout`, `SettingsLayout`, etc.
  Every user opening `/contracts/[id]` or `/template` downloads and parses all of this on the blocking root layout path.
- **Files:** `src/lib/workspace/WorkspaceSkeleton.svelte` (and create clean route-group or lazy skeleton boundaries if needed).
- **End-state design:**
  - Keep `WorkspaceSkeleton.svelte` statically importing ONLY the shared chrome (`AppHeaderLayout`, `SkeletonBlock`) + the high-frequency primary frames (`DocumentSkeleton` / `ContractsLayout` — or make non-document route skeletons lazily loaded via dynamic `import()`!).
  - Specifically, for `/guides/*` and `/integrations/*` (and `/settings`, `/team`, `/template/setup`), render a clean quiet minimal content skeleton immediately while dynamically importing the specialized layout if needed—or move route-specific skeletons out of the global `(workspace)/+layout.svelte` static graph.
  - **Verify:** Inspect `.svelte-kit/loading-modules.json` after `npm run build` to confirm `src/lib/guides`, `GuideArticleLayout`, `IntegrationDetailsLayout`, and raw markdown strings are **completely absent** from `root + (workspace) layout` static closure, and `npm run verify:loading-bundles` passes.

#### 2.2 Strip Server Validators from Buyer Client Entry & Slim Buyer Shell
- **Root cause:** `src/lib/buyer/activity-transport.ts:1-2` imports `{ v }` from `convex/values` and `{ parse }` from `convex-helpers/validators`. Because client tracking code imports types/constants (`MAX_CLAUSE_BATCH`, request types, or `validActivity`) from `activity-transport.ts`, Vite bundles **43.5 KB** (`convex/values` + `convex-helpers/validators`) into the buyer entry chunk!
  - Additionally, `BuyerShell` / buyer header statically imports `Menu.svelte` (`@floating-ui/dom`) even though most buyers just read the contract without opening any menu, and `Button.svelte` pulls `tailwind-merge` (`27.8 KB`).
- **Files:** `src/lib/buyer/activity-transport.ts`, `src/lib/buyer/tracking.ts` (and any server caller in `src/routes/api/...` or `src/convex/...`), `src/lib/buyer/components/BuyerShell.svelte` / buyer header components.
- **End-state design:**
  - Split `activity-transport.ts` cleanly:
    - Pure TypeScript types, `MAX_CLAUSE_BATCH`, and lightweight runtime helpers (no `convex/values` or `convex-helpers/validators` imports!) stay in `src/lib/buyer/activity-types.ts` (or client `activity-transport.ts`).
    - Move `singleActivityRequest`, `clauseBatchRequest`, `activityRequest`, and `readActivity(request: Request)` (which use `v` and `parse`) to `src/lib/server/buyer-activity.ts` (or a server-only module never imported by client code; verify Convex imports if `src/convex/` references it—remember Convex cannot import `$lib/server`, so check callers via grep before moving!).
  - Lazy-load buyer header menu popovers (`@floating-ui/dom`) on first button click / hover.
  - Check whether `tailwind-merge` is required on the buyer path; if buyer shell only uses static Tailwind classes (`Button` variants without dynamic class conflicts), evaluate replacing or bypassing `twMerge` on the lean buyer header without breaking shared workspace `Button` styling.
  - **Verify:** Re-check `.svelte-kit/loading-modules.json` for `(buyer)` entry closure — `convex/values` and `convex-helpers/validators` must be gone.

#### 2.3 Split `DocumentViewer.svelte` into a Lean "Read-First Page Core"
- **Root cause:** `DocumentViewer.svelte` (`151.5 KB` + `62.2 KB`) statically imports secondary interactive layers that are **never needed to paint Page 1**:
  - `DiscussionLayer.svelte` (comments/threads overlay),
  - `DocumentSelectionController` / text-selection popover tooling,
  - `ReviewTags.svelte` (review pills/tags overlay),
  - `prewarm.ts` (prewarming utilities).
- **Files:** `src/lib/document/components/viewer/DocumentViewer.svelte` and its directly imported secondary layer modules.
- **End-state design:**
  - Keep the **Read-First Page Core** (`DocumentViewer.svelte`, `DocumentPage.svelte`, `BlockFragment.svelte`, `RevisionText.svelte`, `SourceText.svelte`, `LayoutProfileSurface.svelte`, `DocumentHighlightController` or lightweight highlight core) lean and focused on measuring, paginating, and mounting pages.
  - Dynamically `import()` `DiscussionLayer.svelte`, `ReviewTags.svelte`, and selection popover/controller **immediately after initial visible pages mount and paint** (via `afterPaint` / micro-deferral once `initialBatchMounted` is true, or eagerly in parallel as a non-blocking secondary chunk fetched right after core starts).
  - Ensure that if a user starts selecting text or clicking a comment anchor before the lazy chunk finishes, the interaction either queues cleanly or triggers immediate load without throwing or losing state.
  - **Check invariant:** Warm/retained viewers already have the lazy chunks resolved in module cache, so switching between open contracts remains 0ms instant with all overlays immediately present.
  - **Verify:** Update/check `scripts/verify/verify-loading-bundles.mjs` if any chunk names/boundaries change; keep all existing boundary checks intact.

---

### Phase 3: Rendering Engine Throughput & First-Page Reveal

**Impact:** Cuts client-side cold rendering (compose + tokenize + DOM layout profiling + paginate + mount) by **3–5×** across all 3 routes.

#### 3.1 Batched Multi-Block DOM Profiling & Tokenless `bounds` Mode
- **Root cause:**
  - `src/lib/document/components/layout/LayoutProfileSurface.svelte:65-128` measures **1 block at a time**: `flushSync(() => fragment = whole)` → `getBoundingClientRect()` (forced synchronous layout) → `flushSync(() => fragment = undefined)`. Measuring Pages 1–3 (~40–60 blocks) triggers 40–60 sequential write→layout→read→clear thrash cycles on the main thread!
  - Even for blocks that only need a whole-paragraph height (`detail === 'bounds'`), `SourceText.svelte` renders a separate `<span data-document-token>` for every word/space token inside `LayoutProfileSurface`, creating ~50× more DOM nodes than needed to measure paragraph height.
- **Files:** `src/lib/document/components/layout/LayoutProfileSurface.svelte`, `src/lib/document/pagination/profiler.ts`, `src/lib/document/pagination/profile-dom.ts`, `src/lib/document/components/render/BlockFragment.svelte`, `src/lib/document/components/render/SourceText.svelte`, `src/lib/document/runtime/renderer.svelte.ts`.
- **End-state design:**
  1. **Batched `LayoutProfileSurface`:**
     - Extend `LayoutProfileSurface` to accept an array of fragments (`fragments: WholeBlockFragment[]`) and render them in a single vertical container (each wrapped in a clean `display: flow-root` or identical margin-preserving wrapper so sibling margins don't collapse into each other—**critical**: verify exact `marginBlockStart` / `marginBlockEnd` preservation so `getBoundingClientRect().height` matches single-block measurement to 0.00px!).
     - Perform **one** `flushSync` to mount the batch (e.g., 16–32 uncached blocks ahead of the pagination cursor, or up to ~2.5 pages worth of estimated height), read all `bounds` in **one** browser layout pass, perform any immediate `exact` upgrades if needed, and clear in **one** `flushSync`.
     - Integrate batch pre-measurement cleanly into `LayoutProfiler` (`profiler.ts`): when pagination requests geometry for block `i` and it's a cache miss, look ahead over the next `K` prepared/available uncached blocks (e.g., up to 24 blocks or until the next table/split boundary) and measure their `bounds` together in a single batch!
     - When pagination discovers that block `j` crosses a page break (or is a heading needing next-line lookahead) and requires `detail === 'exact'`, measure `exact` for that single splitting block (only ~1–2 blocks per page ever split!).
  2. **Tokenless `bounds`-only rendering in `LayoutProfileSurface`:**
     - Pass a `profileDetail?: 'bounds' | 'exact'` (or `tokenlessBounds?: boolean`) prop inside `LayoutProfileSurface` ONLY (never in visible `DocumentPage`!).
     - When measuring `detail === 'bounds'` on a plain eligible paragraph (no line breaks, no line anchors, eligible inline structure matching `readParagraphBounds`), render contiguous text runs per inline style span (`span`, `ins`, `del`) instead of 1 `<span data-document-token>` per word.
     - Note: Keep exact same CSS classes, element tags (`h1.document-heading.is-final`, `h2.document-heading.is-final`, `p.document-paragraph.is-final`), and `<ins>`/`<del>` wrappers so line wrapping and height are **bit-for-bit identical** to tokenized rendering.
     - Whenever `exact` profiling is required (block splits across a page break, heading lookahead, non-ASCII/hyphenated/lineBreak edge case), mount with full `<span data-document-token>` markers and call `readParagraphProfile()` as today.
  - **Double-check:** Verify with `npm run test:perf` and pagination tests that exact line breaks, page splits, and `height` values match 100%.

#### 3.2 Remove Per-Token `getComputedStyle` Loops (`profile-dom.ts` & `highlights/geometry.ts`)
- **Root cause:**
  - `src/lib/document/pagination/profile-dom.ts:66-84`: Inside `readParagraphBounds()`, it runs `for (const child of element.querySelectorAll<HTMLElement>('*'))` and calls `getComputedStyle(child)` reading 12 CSS properties on **every single `<span data-document-token>`** inside every paragraph! On a 100-word paragraph, that's 200+ `getComputedStyle()` calls per block.
  - `src/lib/document/highlights/geometry.ts:395, 434`: `buildLineMaps()` allocates a new `document.createRange()` per text node and calls `getComputedStyle(node.parentElement!).userSelect !== 'none'` on **every single text node** on every mounted page.
- **Files:** `src/lib/document/pagination/profile-dom.ts`, `src/lib/document/pagination/profiler.ts`, `src/lib/document/highlights/geometry.ts`.
- **End-state design:**
  - In `profile-dom.ts`:
    - Validate the stylesheet's inline styling invariants (`span`, `ins`, `del` inheriting `display: inline`, `position: static`, `float: none`, same `fontSize`/`fontFamily`/`lineHeight`, `verticalAlign: baseline`, etc.) **once per `layoutEpoch`** using a tiny canary probe inside `LayoutProfileSurface` (or on the first block per `(layoutEpoch, role)`), plus verify in `readParagraphBounds` that no child has an unexpected tag or inline `style` attribute (`child.tagName`, `!child.hasAttribute('style')`, allowed class set).
    - This eliminates thousands of `getComputedStyle` calls while keeping the exact same layout safety guarantee.
  - In `highlights/geometry.ts`:
    - Hoist and reuse a single `const range = pageElement.ownerDocument.createRange()` across the `buildLineMaps()` walk (cleanly detaching or letting GC collect after function exit).
    - Replace per-text-node `getComputedStyle(node.parentElement!).userSelect !== 'none'` with a fast DOM check against the known non-selectable elements/classes used by `DocumentPage` / `RevisionText` (inspect `src/lib/document/components/document.css` and `RevisionText.svelte` to verify every rule that sets `user-select: none`—e.g. `.select-none` / removed revision wrappers / line numbers—and walk up at most to the block root using class/attribute checks, falling back to `getComputedStyle` only if an unknown element has an inline `style` attribute).

#### 3.3 Lazy-Stream Compose → Prepare → Paginate
- **Root cause:** `src/lib/document/runtime/renderer.svelte.ts:437-531` executes `composer.iterate()` and `preparation.iterate()` for **every block in the entire contract** (200–400+ blocks) in a loop *before* `iterateIncrementalDocument()` even starts laying out block 0 of Page 1. On a 25-page MSA, the user waits for Pages 4–25 to be composed and tokenized before Page 1 starts profiling!
- **Files:** `src/lib/document/runtime/renderer.svelte.ts`, `src/lib/document/compose/compose.ts`, `src/lib/document/pagination/prepare.ts`, `src/lib/document/pagination/incremental.ts`, `src/lib/document/pagination/paginate.ts`.
- **End-state design:**
  - Inspect `compose.ts` carefully: notice what truly requires full-document knowledge upfront vs per-block pull.
    - Structural planning + clause numbering (`planStructuralChanges` + `iterateNumberAddresses` / cross-reference address map `composer.addresses`) is cheap and must finish before composing blocks that contain cross-references.
    - Per-block resolution (`composer.iterate()`) + tokenization (`preparation.iterate()`) only needs to run **on demand** as pagination consumes block index `i` (plus the small lookahead window for Phase 3.1 batch profiling!).
  - Replace the eager `prepared: PreparedBlock[]` full-array build before pagination with a lazy pull wrapper (e.g., `PreparedBlockStream` providing `get(index)` / `ensureRange(start, count)` backed by `composer.iterate()` + `preparation.iterate()`, populating `resolvedBlocks` and `prepared` incrementally as requested, and finishing remaining blocks only as pagination advances through Pages `revealTarget+1..N`).
  - Keep all `perf` telemetry counters (`composeMs`, `prepareMs`, `blocksProcessed`, `tokensProcessed`, `reused*`, etc.) and `DocumentArtifacts` / `PaginationHistory` warm-reuse semantics intact.
  - **Double-check:** Check `firstCheckpoint(prepared)` (`renderer.svelte.ts:525`) and `previousGeometry?.history` reuse so warm edits still skip unchanged prefix pages instantaneously.

#### 3.4 Engine Micro-Overhead Cleanups
- **Root causes:**
  1. `CompiledDocument` (`src/lib/document/compose/compiled-document.ts`) is recomputed whenever `SourceBlock[]` is passed in across resource/viewer boundaries instead of memoizing by array identity.
  2. `src/lib/document/source/validate-source.ts:50` allocates `new TextEncoder()` and runs `JSON.stringify` on every validation call even when `blocks` are obviously well within size bounds.
  3. `src/lib/document/domain.ts:103` calls `JSON.stringify(blocks)` inside `acceptBlocks()` to detect changes, serializing the entire document JSON on every mount/update.
- **Files:** `src/lib/document/compose/compiled-document.ts`, `src/lib/document/source/validate-source.ts`, `src/lib/document/domain.ts`.
- **End-state design:**
  - Memoize `compileDocument(blocks)` in a `WeakMap<readonly SourceBlock[], CompiledDocument>`.
  - Hoist a single module-level `const textEncoder = new TextEncoder()` in `validate-source.ts`, and short-circuit the byte-limit check when a fast character/block sum is already well below the threshold (only encoding when near the limit, or using cached `snapshotBytes` where available).
  - Pass an immutable identity key (`templateSourceFingerprint` / `templateVersionId` or `WeakMap` reference identity + version tag) into `DocumentDomain.acceptBlocks()` instead of `JSON.stringify(blocks)`.

#### 3.5 Viewport-Fit Initial Reveal & Offscreen `content-visibility: auto`
- **Root cause:**
  - `renderer.svelte.ts:575` (`pages.length >= 3`) and `DocumentViewer.svelte:1699` (`Math.min(3, pages.length)`) hold the skeleton until **3 full pages (`3,168px` tall)** are paginated and mounted—even though `DocumentSkeleton` is 1 page tall (`1,056px`) and a standard laptop viewport (~750–950px) only shows Page 1 above the fold!
  - Offscreen `.document-page` elements (`src/lib/document/components/document.css` / `DocumentPage.svelte`) all undergo full browser layout/paint/compositing work even when scrolled far below the viewport.
- **Files:** `src/lib/document/runtime/renderer.svelte.ts`, `src/lib/document/components/viewer/DocumentViewer.svelte`, `src/lib/document/components/document.css`, `src/lib/document/components/render/DocumentPage.svelte`, `tests/components/viewer/progressive-viewer-snappiness.test.ts`.
- **End-state design:**
  1. **Viewport-fit reveal target:**
     - Compute `initialRevealPages` cleanly from viewport height (e.g., `viewportHeight > 1150 ? 2 : 1`, clamped to `totalPages`), defaulting to `1` when viewport isn't tall enough to expose Page 2.
     - Because `DocumentSkeleton` is 1 page tall (`1056px`), swapping it for exact closed Page 1 is a 1:1 visual swap with **zero vertical layout shift**; Pages 2, 3, … finish silently ~20–50ms later via paced appending.
     - **Quiet tail cue:** Do not flash `"Preparing remaining pages…"` immediately underneath Page 1 while Pages 2–3 are finishing in the next 50ms—only show the tail cue if the user actually scrolls near the bottom of currently mounted pages OR if remaining pages take longer than a short quiet grace window (e.g., 300ms).
     - **IMPORTANT — Existing test maintenance:** `tests/components/viewer/progressive-viewer-snappiness.test.ts` (around lines 150–256 and 305–329) explicitly asserts the old 3-page reveal batch (`initialBatchReady` at `pages.length >= 3`, `append.slice(0, 3)` having `visible: false, false, true`). Per `AGENTS.md`, update those assertions cleanly to preserve the exact *guarantee* ("exact closed viewport-fit initial batch reveals together with zero reflow, and all subsequent pages append 1-per-paced-frame") under the new viewport-fit threshold. *(If the user later says they prefer keeping 3 pages, make `initialRevealPages` a single named constant/helper so it's trivial to tune.)*
  2. **`content-visibility: auto` on offscreen `.document-page`:**
     - Apply `content-visibility: auto; contain-intrinsic-size: 816px 1056px;` to `.document-page` (using exact page CSS dimensions from `page-format.ts` / `document.css`—verify portrait/scale vars so zoomed or scaled viewports don't mis-size intrinsic dimensions!).
     - **Verify compatibility** with:
       - `DocumentHighlightController`'s `#eagerPages` / `buildLineMaps()` (ensure pages whose highlight rects are being measured or currently active in viewport are rendered—note that `content-visibility: auto` still returns exact boxes for visible pages, and check whether search-match scrolling / `scrollIntoView` / native `Ctrl+F` works seamlessly; Chromium's `content-visibility: auto` explicitly supports `Ctrl+F` find-in-page and fragment scrolling).
       - If any highlight geometry reader measures offscreen pages eagerly, limit `content-visibility: auto` to non-active/offscreen pages or ensure highlight geometry reads lazily on visibility intersection (check `highlights/controller.ts` before applying!).

---

### Phase 4: Persisted `LayoutProfileCache` & Fast IndexedDB Storage

**Impact:** Turns repeat opens, page reloads, and openings of different contracts sharing the same company template into **near-0ms DOM profiling** and **0ms cold-miss storage overhead**.

#### 4.1 Persist `LayoutProfileCache` Across Reloads & Routes
- **Root cause:** `src/lib/document/pagination/profile-cache.ts` is memory-only and capped at `capacity = 256` entries—so every page reload re-measures every block from scratch, and long contracts or switching across contracts evicts entries constantly.
- **Files:** `src/lib/document/pagination/profile-cache.ts`, `src/lib/document/pagination/profiler.ts`, `src/lib/document/components/layout/LayoutProfileSurface.svelte`, new `src/lib/document/pagination/profile-storage.ts` (and check `persistent-cache-registry.ts`).
- **End-state design:**
  - **What is stored:** Pure numeric CSS pixel geometry ONLY (`ParagraphBounds`, `ParagraphLayoutProfile`, `TableLayoutProfile`) keyed by `geometryFingerprint`. **Zero contract text, zero titles, zero user/company IDs.**
  - **Environment validation key (prevents any cross-browser/zoom/font mismatch):**
    - Partition cache namespace by:
      `CACHE_SCHEMA_VERSION + LAYOUT_EPOCH + Math.round(devicePixelRatio * 100) + canarySignature`
    - Compute `canarySignature` once on `LayoutProfileSurface` mount by measuring one tiny fixed canary string (e.g., `"Ag09 — Quick brown fox (123.45)"` at exact body & heading styles) and rounding its `width` + `height` to 0.01px. If the user zooms the browser, changes OS font smoothing, or upgrades browser/CSS, the canary signature changes and automatically bypasses stale geometry with zero reflow risk.
  - **Storage & hydration:**
    - Store in a dedicated IndexedDB database (e.g., `dinu:layout-geometry:v1`, bounded LRU of ~2,000–4,000 entries, bulk-packed into a few shard records or one store keyed by fingerprint so hydration is **one** `readonly` IDB read on boot, taking ~2–5ms!).
    - Start eager hydration on app boot (in parallel with Clerk/Convex WS connect) so by the time document blocks arrive, `LayoutProfileCache` is already hot in memory.
    - Flush newly measured geometry entries asynchronously via `requestIdleCallback` / `setTimeout` after initial reveal (never block the critical path!).
    - Raise in-memory optional LRU cap in `profile-cache.ts` from `256` to `2048`.
    - Because it holds zero PII/prose and is keyed strictly by content+style hashes, it is safely shared across `/template`, `/contracts/[id]`, and buyer links! *(Still consider adding a cleanup hook or cap so storage stays tiny—<500 KB.)*

#### 4.2 Make IndexedDB Reads Instant (`readonly`, Miss Manifest, JSON-String Blobs, Drop Sync Byte Counting)
- **Root causes:**
  1. `src/lib/contracts/snapshot-storage.ts:151-195` and `src/lib/workspace/read-storage.ts:245-256` open **`'readwrite'`** IDB transactions just to read a cached snapshot and update `usedAt`—and `SnapshotStorage.transaction()` waits for `tx.oncomplete` (disk fsync!) before resolving the read!
  2. `src/lib/workspace/read-storage.ts:556-558`: `validTemplateSource()` calls `encodedBytes(v)` **twice** over every character on every read.
  3. `src/lib/contracts/snapshot-cache.ts:363, 398`: Calls `JSON.stringify(snapshot).length * 2` synchronously on the critical path even though Convex `templateVersions` already stores `snapshotBytes` (`src/convex/templates/templates.ts:170`).
  4. Cold misses block up to 250ms waiting for Web Lock + IDB open + miss before firing the Convex query (`snapshot-cache.ts:331-356`, `template-source.svelte.ts:142-150`).
  5. Large nested snapshot objects are stored as structured-cloned JS object graphs in IDB, which is noticeably slower to deserialize in V8 than storing a single string and calling `JSON.parse()`.
- **Files:** `src/lib/contracts/snapshot-storage.ts`, `src/lib/contracts/snapshot-cache.ts`, `src/lib/workspace/read-storage.ts`, `src/lib/playbook/state/template-source.svelte.ts`, `src/lib/data/persistent-cache-registry.ts`.
- **End-state design:**
  - Bump IDB schema versions cleanly (no backwards compatibility needed; ensure `persistent-cache-registry.ts` `cacheKind()` / `legacyName()` recognizes the new names and retires the old ones cleanly!).
  - **Reads use `'readonly'` transactions** and resolve immediately on `request.onsuccess` (never wait for `tx.oncomplete` on reads).
  - **Deferred `usedAt` touch:** Update `usedAt` lazily in a background `'readwrite'` transaction *after* paint (and only if the existing `usedAt` is > 1 hour old, avoiding pointless disk writes on repeated opens).
  - **Eager IDB open + synchronous `localStorage` key manifest:**
    - Maintain a tiny per-scope key manifest in `localStorage` (just the set of cached `templateVersionId`s / `templateSourceFingerprint`s—a few hundred bytes, strictly bounded and cleaned up alongside `persistent-cache-registry.ts` on logout/retirement).
    - On lookup: synchronously check the manifest first! If the key is **not** in the manifest, skip IndexedDB immediately (**0ms miss penalty**) and fire the Convex fetch on tick 0.
    - If the key **is** in the manifest, read from the eagerly-opened IDB connection (and heal the manifest if IDB was evicted externally).
  - **Store large immutable snapshots as JSON strings** (`payloadJson: string`) and deserialize via `JSON.parse(record.payloadJson)`.
  - **Fix validation & byte-size waste:**
    - Remove the duplicate `encodedBytes(v)` call in `validTemplateSource()`; validate once on write (or rely on lightweight structural check + server `snapshotBytes` on read).
    - Use server-provided `snapshotBytes` (or `payloadJson.length`) instead of synchronous `JSON.stringify(snapshot).length * 2` on the critical path.

#### 4.3 Add Bounded IndexedDB Cache for Buyer Links (`buyerLinks.templateContent`)
- **Root cause:** `src/lib/buyer/state/contract.svelte.ts:87, 257-283` caches `templateContent` in an in-memory `Map` only. Every time a buyer reopens a link or refreshes the tab, the entire contract prose (~100–300 KB JSON) is re-downloaded over Convex.
- **Files:** `src/lib/buyer/state/contract.svelte.ts`, new `src/lib/buyer/template-storage.ts`.
- **End-state design:**
  - Create a small bounded IndexedDB cache (e.g., `dinu:buyer-templates/templates:v1`, LRU max ~10 entries, stored as JSON strings, `'readonly'` reads, tiny `localStorage` key manifest for 0ms miss detection, optional TTL e.g. 14 days).
  - **Strict authorization fence:** NEVER read or display cached `templateContent` from a URL token alone! Only look up `templateVersionId` in IndexedDB **after** SSR `buyerLinks.pageContext` (or live `buyerLinks.currentState`) authorizes the buyer link and returns its exact `templateVersionId`.
  - When `templateVersionId` hits in IndexedDB (and `currentState` arrives from SSR streaming in Phase 5.1), the buyer contract opens with **zero `templateContent` network transfer**.

#### 4.4 Share Immutable Prose Cache (`templateSourceFingerprint`) Across `/template` and `/contracts/[id]`
- **Root cause:** `TemplateSource` (`dinu:workspace-read:v2:*`) and `ContractSnapshotCache` (`dinu:v9:*:snapshots`) store duplicate copies of the same contract prose blocks. Worse, whenever an admin edits a single playbook rule, a new `templateVersionId` is minted, completely invalidating the cached prose for every new contract created after that edit—even though the contract prose didn't change at all!
- **Files:** `src/lib/contracts/snapshot-storage.ts`, `src/lib/contracts/snapshot-cache.ts`, `src/lib/workspace/read-storage.ts`, `src/lib/playbook/state/template-source.svelte.ts`, `src/lib/data/persistent-cache-registry.ts`, `src/convex/templates/templates.ts` (verify `templateSourceFingerprint` / prose hash availability on `templateVersions` / `frozenContent`).
- **End-state design:**
  - Split workspace template storage cleanly into two logical layers inside the workspace-scoped IDB (registered in `persistent-cache-registry.ts`):
    1. **Immutable prose store** keyed by `templateSourceFingerprint` → `{ blocks, sourceIndex, ... }` (shared by BOTH `/template` and `/contracts/[id]`).
    2. **Playbook/version metadata store** keyed by `templateVersionId` → `{ templateSourceFingerprint, items, playbookMeta, ... }`.
  - Result:
    - Opening `/template` warms the prose for `/contracts/[id]`, and opening any `/contracts/[id]` warms the prose for `/template`.
    - Editing playbook rules without changing `.docx` prose reuses the cached prose blocks with zero prose re-download and 100% `LayoutProfileCache` hit rate.
  - Ensure all stores under this DB remain cleanly tied to the workspace scope in `persistent-cache-registry.ts` so logout / membership removal deletes everything atomically.

---

### Phase 5: SSR Data Streaming Across All 3 Routes (SvelteKit + Convex)

> **MANDATORY:** Read `src/convex/_generated/ai/guidelines.md` before modifying any file in `src/convex/`.

**Impact:** Eliminates 1–3 serial network/WebSocket round trips on cold opens across all 3 routes by starting Convex data fetches during the initial HTML HTTP request and streaming the resolved payloads directly into the browser over the existing HTML response (SvelteKit streamed promises).

#### 5.1 Buyer Links — Parallel SSR Streaming & Immediate Mount
- **Root cause:**
  - `src/routes/(buyer)/+layout.server.ts:23-30` awaits `locals.buyerPageCredential()` (which calls `api.accounts.clerk.com` for signed-in users) *before* calling `buyerLinks.pageContext`, and leaves `currentState` + `templateContent` until after full client JS download, hydration, and WebSocket connect.
  - `src/lib/buyer/state/contract.svelte.ts:383` inserts an extra `this.scheduler.run()` macrotask before `mountReady = true`, delaying `LayoutProfileSurface` mount.
- **Files:** `src/routes/(buyer)/+layout.server.ts`, `src/routes/(buyer)/[token=buyerCode]/+page.svelte`, `src/convex/buyer/links.ts`, `src/lib/buyer/state/contract.svelte.ts`, `src/lib/buyer/components/BuyerContractPage.svelte`, `src/lib/buyer/components/BuyerDocumentHost.svelte`.
- **End-state design:**
  1. **Parallelize SSR calls in `(buyer)/+layout.server.ts`:**
     - Fire a **non-awaited SvelteKit streamed promise** `openingStream` immediately at the top of `load` (in parallel with `buyerPageCredential()` and `pageContext`—no Clerk token needed because the buyer `token` itself authorizes buyer contract read access!).
     - Add a single combined Convex query `api.buyer.links.openingPayload` (or reuse `currentState` + `templateContent` in one read) that validates `token`, checks active access, and returns `{ state, templateVersionId, templateContent }` (or if a tiny client cache-hint cookie lists `templateVersionId`, returns `{ state, templateVersionId, templateContent: null }` so repeat visitors skip transferring the prose payload over SSR HTML!).
     - Keep awaiting `pageContext` (after `buyerPageCredential()`) so SSR still renders the exact calm `buyer` vs `seller` preview header and route `<title>` before first paint (invariant #5!).
     - Ensure if `openingStream` rejects or access is denied, the promise cleanly resolves to `null` (no unhandled promise rejection in Node/Vercel!).
  2. **Seed `BuyerContract` from streamed promise immediately:**
     - On hydration, `BuyerContract` awaits `data.openingStream` in parallel with opening the Convex WebSocket.
     - Whichever resolves first seeds `state` + `templateContent` (or pulls `templateContent` from Phase 4.3 IndexedDB cache if `templateContent` was omitted via cookie hint!) and immediately starts the document renderer—while the WebSocket connects seamlessly in the background for live updates and discussions.
     - Once live WS `currentState` arrives, reconcile cleanly without re-paginating if `revision` / `selectedConcessions` / `templateVersionId` match.
  3. **Remove startup mount delay:**
     - Remove the extra `this.scheduler.run()` before `mountReady = true` in `BuyerContract.start()` and mount `LayoutProfileSurface` eagerly as soon as `BuyerDocumentHost` loads so profiling can begin the instant data arrives.

#### 5.2 `/contracts/[id]` — Enrich `routeBootstrap` + Parallel Streamed `frozenContent`
- **Root cause:**
  - `src/routes/(workspace)/contracts/(document)/[id]/+page.server.ts` already calls `api.contracts.contracts.routeBootstrap` on Convex (which already runs `requireMembership(ctx)` loading `profile`, `membership`, `company`), yet returns only title/state—leaving `AccountGate` blocked on a post-hydration `accounts.viewer` WS round trip and `ContractRoute` blocked on an extra `accounts.uiPreferences` WS round trip!
  - `templates.frozenContent` waits until after ClerkJS + WS + `AccountGate` + `ContractRoute` + IDB miss before even being requested.
- **Files:** `src/convex/contracts/contracts.ts`, `src/routes/(workspace)/contracts/(document)/[id]/+page.server.ts`, `src/lib/auth/AccountSession.svelte` / `StartupDataProvider.svelte` / `AccountGate.svelte`, `src/lib/contracts/components/ContractRoute.svelte`, `src/lib/contracts/snapshot-cache.ts`.
- **End-state design:**
  1. **Enrich `api.contracts.contracts.routeBootstrap`** (and check `src/convex/accounts/accounts.ts` to reuse the exact shared `viewer` + `uiPreferences` builders so there's zero duplicated logic):
     - Return `{ viewer, uiPreferences, state, buyerName, templateVersionId, templateSourceFingerprint, snapshotBytes }` from the single authenticated Convex query already running during SSR!
     - Keep `routeBootstrap` fast (all reads are single-key/indexed reads on Convex).
  2. **Seed client session + `ContractRoute` from SSR bootstrap:**
     - Feed SSR `viewer` and `uiPreferences` as initial authoritative bootstrap data into `StartupDataProvider` / `AccountSession` / `ContractRoute` (automatically superseded once the live Convex WS subscriptions deliver their first snapshots, and strictly scoped to the active Clerk session user so logout/account switch never leaks SSR data).
     - **Preserve automatic Help invariant (#4):** Because `uiPreferences` is now known immediately on hydration, `ContractRoute` can immediately decide whether automatic Help opens over the quiet frame (with `afterPaint`) OR admit `SavedContract` on tick 0 when Help is disabled—saving an entire WS round trip!
  3. **Stream `frozenContent` (or missing prose) in parallel:**
     - Write a tiny, non-sensitive, strictly bounded client cache-hint cookie (e.g., `dinu_cached_tpl`, containing only the last ~8 cached `templateSourceFingerprint` / `templateVersionId` short hashes, <512 bytes, cleared on logout).
     - In `[id]/+page.server.ts`, when `routeBootstrap` yields a `templateVersionId` whose prose/version isn't listed in the cache-hint cookie, return a **non-awaited SvelteKit streamed promise** calling `api.templates.templates.frozenContent` (authenticated with the same SSR token).
     - On hydration, `ContractSnapshotCache` consumes that streamed promise directly if IDB misses (and writes it to IDB afterward)—eliminating the WS round trip completely on cold opens while costing 0 extra HTML bytes on warm opens!

#### 5.3 `/template` — Add SSR Streaming `+page.server.ts`
- **Root cause:** Unlike `/contracts/+page.server.ts` and `/contracts/[id]/+page.server.ts`, `/template` has **no `+page.server.ts` at all**, forcing every cold open of `/template` to wait for full ClerkJS boot + Convex WS + `accounts.viewer` + `playbookItems.currentStructure` + `templateSources.authoringSource`.
- **Files:** New `src/routes/(workspace)/template/+page.server.ts`, `src/convex/playbook/items.ts` (or `src/convex/templates/sources.ts`), `src/routes/(workspace)/template/+page.svelte`, `src/lib/playbook/state/template-source.svelte.ts`, `src/lib/workspace/TemplateEditorHost.svelte`.
- **End-state design:**
  - Mirror the exact server auth + streaming pattern in `src/routes/(workspace)/contracts/+page.server.ts`.
  - Add a clean Convex query (e.g., `api.playbook.items.templateBootstrap`) returning `{ viewer, structure, templateSourceFingerprint }` (authorized for admins/template-editors via existing permission helpers).
  - Return a **non-awaited streamed promise** from `src/routes/(workspace)/template/+page.server.ts` containing the bootstrap payload plus `authoringSource` (only fetching `authoringSource` over SSR when `templateSourceFingerprint` is absent from the `dinu_cached_tpl` cookie hint!).
  - Seed `StartupDataProvider` / `TemplateSource` / `TemplateEditorHost` from the streamed promise while the live Convex WS connects for live edits.
  - Ensure non-admins or unauthenticated requests resolve cleanly (`null`) without leaking data or throwing 500s.

---

### Phase 6: In-App Navigation, Audience Switching & Home Idle Warming

**Impact:** Makes switching between **Reps ↔ Buyers** on `/template` instantaneous (0ms document re-layout), and makes navigating from `/contracts` → `/template` or `/contracts` → `/contracts/[id]` feel instant.

#### 6.1 Share One Template Prose `DocumentResource` Across Reps ↔ Buyers on `/template`
- **Root cause:** `src/lib/workspace/TemplateEditorHost.svelte:230` uses `{#key templateAudience}<TemplateWorkspace audience={templateAudience} ... />{/key}`, destroying the entire `DocumentViewer` and spinning up a second `'template:buyer'` `DocumentResource`—even though Reps and Buyers render the **exact same un-redlined prose** (`selectedConcessions={{}}`)! Only the clause annotations/highlights and authoring controller differ.
- **Files:** `src/lib/workspace/TemplateEditorHost.svelte`, `src/lib/templates/components/TemplateWorkspace.svelte`, `src/lib/document/runtime/resources.svelte.ts`.
- **End-state design:**
  - Remove `{#key templateAudience}` around `<TemplateWorkspace>` and retire the duplicate `'template:buyer'` `DocumentResource` id (keep a single `'template'` `DocumentResource`).
  - Pass `audience={templateAudience}` reactively into `TemplateWorkspace` so switching Reps ↔ Buyers keeps the **exact same mounted DOM pages and scroll position**, swapping only the active authoring controller (`repAuthoring` vs `buyerAuthoring`), annotation projections/highlights, and sidebar/help variant.
  - Cleanly remove the now-unnecessary `warmLease` dual-audience warming machinery in `TemplateEditorHost.svelte:77-118` (since there is no second document to warm!).

#### 6.2 Allow `DocumentResources` to Background-Prepare `'template'`
- **Root cause:** `src/lib/document/runtime/resources.svelte.ts:248` (and surrounding lines `461, 477`) explicitly exclude template resources (`!isTemplateResource(state.entry.id)`) from background preparation, so hovering the "Template" nav link or idling on `/contracts` as an admin never warms the template document.
- **Files:** `src/lib/document/runtime/resources.svelte.ts`, `src/lib/workspace/context.svelte.ts`, `src/lib/workspace/chrome/AppHeader.svelte`.
- **End-state design:**
  - Allow `'template'` to participate in background preparation when explicitly requested (e.g., hovering / `pointerdown` on the Template nav item, or admin idle warming on `/contracts`), while keeping `'template'` properly isolated from saved-contract LRU eviction rules so it never evicts the user's recently opened saved contracts unexpectedly.
  - Ensure `'template'` background preparation runs strictly at `'background'` priority so it yields instantly to any foreground click or typing.

#### 6.3 Broaden Home (`/contracts`) Idle Warming
- **Root cause:** `src/lib/contracts/state/visible-contracts.svelte.ts:144-146` only warms contracts on `/contracts` when `searching || card.hasUnreadComment`. On a normal visit to Home, clicking the top (most recent) contract still starts cold!
- **Files:** `src/lib/contracts/state/visible-contracts.svelte.ts`, `src/lib/document/runtime/resources.svelte.ts`.
- **End-state design:**
  - After `/contracts` initial paint + short idle settle (and not on `saveData` or ultra-constrained devices):
    1. Warm the **#1 most recent visible contract** (metadata + prose + first reveal batch in `'background'` priority).
    2. Because all contracts on the current template share the same prose blocks & `LayoutProfileCache` (Phase 4.1 + 4.4), warming the #1 contract (or for admins with no contracts yet, warming `'template'`) pre-populates `LayoutProfileCache` for the first ~30–40 template blocks—making **every** contract card on Home open dramatically faster on click!

---

## 6. Verification & Acceptance Checklist

### 6.1 Automated Checks to Run

Run these after implementing each phase (and all together at the end):

1. **Convex typegen & typecheck** (whenever `src/convex/` changes):
   ```bash
   npx convex codegen
   npx tsc --project src/convex/tsconfig.json --noEmit
   ```
2. **Targeted performance & snappiness checks** (mandatory per `AGENTS.md` when touching saving, scheduling, or caching):
   ```bash
   npm run test:perf
   npm run test:snappiness
   ```
3. **Full verification pipeline** (runs SSR, backend, client, component tests, perf tests, `svelte-check`, `check:tools`, production `vite build`, and `verify:loading-bundles`):
   ```bash
   npm run verify
   ```
4. **Seed integrity** (if any Convex schema/query fixtures are touched):
   ```bash
   npm run seed:verify
   ```
5. **Bundle size check** (read-only inspection of `.svelte-kit/loading-modules.json` after `npm run build`):
   Verify raw JS size reductions for:
   - `root + (workspace) layout` (guides/integrations gone),
   - `(buyer) layout + page` (`convex/values` + `convex-helpers/validators` gone),
   - `DocumentViewer` core chunk (`DiscussionLayer`, `ReviewTags`, selection tooling split out).

### 6.2 Existing Test Suites Likely Requiring Maintenance (Not Weakening!)

Do **not** invent new test files unless explicitly asked, and do **not** delete assertions to hide regressions. Expect to update fixtures/assertions cleanly in:
- `tests/components/viewer/progressive-viewer-snappiness.test.ts` — Phase 1.2 (pre-reveal pacing), Phase 1.3 (`MessageChannel` vs fake timers), Phase 3.5 (viewport-fit initial reveal threshold if changed from 3 pages).
- IndexedDB / snapshot / workspace-read storage tests under `tests/client/` & `tests/perf/` — Phase 4.2 & 4.4 (new schema versions, `'readonly'` reads, deferred `usedAt`, shared prose store).
- SSR / loading / buyer route tests under `tests/ssr/` & `tests/backend/` — Phase 5.1, 5.2, 5.3 (enriched `routeBootstrap`, buyer `openingPayload` stream, new `/template/+page.server.ts`).
- `scripts/verify/verify-loading-bundles.mjs` — only if module paths move (never weaken the heavy-dependency guards!).

### 6.3 Manual Browser Verification Protocol (For the User)

Per `AGENTS.md`, leave live browser checks to the user and report clearly what automated checks passed vs what remains for manual browser inspection. Recommend the user test with `PUBLIC_DOCUMENT_PERF=1` (inspecting `window.__documentColdStart`, `window.__documentRenderPerf`, and `window.__documentLoadingPerf`):

1. **Buyer link cold open (incognito) & reload:**
   - Calm header appears immediately (`buyer` vs `seller` preview, zero flash).
   - Page 1 appears dramatically sooner with zero layout jump; scrolling down smoothly reveals remaining pages with no jank.
   - Second open / reload skips `templateContent` transfer and hits persisted `LayoutProfileCache`.
2. **`/contracts/[id]` cold open, reload, and warm Home → Contract click:**
   - With automatic Help **enabled**: Help still paints first over quiet loading frame before heavy document construction.
   - With automatic Help **disabled**: Contract opens straight into Page 1 without waiting for extra `uiPreferences` / `viewer` WS round trips.
   - Clicking Apply/Remove on clauses stays instant (0ms perceived snappiness) with zero reflow.
3. **`/template` cold open & Reps ↔ Buyers toggle:**
   - Cold open streams bootstrap + prose without waiting for serial WS waterfall.
   - Toggling **Reps ↔ Buyers** preserves DOM pages and scroll position with zero skeleton flash.
4. **Logout / account switch hygiene:**
   - Signing out deletes workspace/contract IndexedDB caches and clears the `dinu_cached_tpl` cookie; buyer cache never reveals content for revoked/invalid buyer links.
