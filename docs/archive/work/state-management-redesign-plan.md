# State Management Redesign Plan

> **Status:** Ready for implementation (**no code edited yet**).
> **Audience:** A fresh engineering agent starting with zero prior conversation context.
> **Goal:** Redesign client state management from the cleanest possible end state — collapsing ~23.4k LOC of fragmented state, 48 Svelte contexts, 112 state-layer `$effect`s, 8–10 hand-rolled Convex subscription wrappers, 6 module-level singletons, and 1,440 LOC of IndexedDB/Web-Locks machinery into a simple, strictly top-down architecture — **with ZERO regression in cold-load speed, warm-navigation speed, or perceived snappiness for contract cards, contracts, templates, and buyer links.**

---

## 1. Prime Directives & Repo Rules (`AGENTS.md`)

Read and follow these rules before modifying any file:

1. **Best end state, not smallest patch:** Never optimize for minimal diff size, and never preserve backwards compatibility (old IndexedDB schemas, legacy cookie/localStorage formats, superseded context hooks, compatibility wrappers). Design from the cleanest, simplest end state and work backward. Churn is expected and welcome if the end state is simpler.
2. **Speed & perceived snappiness are non-negotiable:** See **Section 3** in full. Do **not** sacrifice cold-load contract card speed, cold-load contract/template/buyer document speed, zero-reflow reveal, persistent `<SearchField>` focus, or instant warm navigation to simplify code. This plan achieves simplicity by **unifying** the mechanisms that deliver speed, not by removing the fast paths.
3. **Convex rule:** Before reading or modifying anything under `src/convex/` (including removing `hints` from `routeContent` queries in Phase 2), **read `src/convex/_generated/ai/guidelines.md` first**. Its rules override training-data assumptions.
4. **Tests rule:**
   - Do **not** create new tests or expand the test suite unless explicitly asked by the user.
   - Maintain affected existing fixtures and assertions through refactors. Do **not** weaken or delete assertions merely to make failures pass — update them to preserve their guarantees under the new architecture. (See **Section 6.2** for the exact user-approved distinction on IndexedDB assertions in `tests/client/caching.test.ts`.)
   - Run `npm run test:perf` whenever changing saving, scheduling, caching, or their tests.
   - Run `npm run verify` (`npm test && npm run test:perf && npm run build && npm run verify:loading-bundles`) as the full gate.
   - Do **not** run browser / Playwright checks — the user verifies real pixels and native browser behavior. Always report which automated guarantees were checked and which remain unverified.
5. **UI styling:** Keep static UI styles directly in inline Tailwind classes on rendered elements, reusing the app's existing tokens/styling.

### Essential Repo Docs to Read Before Editing
- `docs/performance-checks.md` — Automated guarantees and verification gates (`npm run verify`, `test:perf`, `verify:loading-bundles`).
- `docs/rendering-snappiness.md` — Document pagination, progressive reveal, retention, and interaction responsiveness.
- `docs/archive/work/early-contracts-cards-plan.md` — Exact perceived-snappiness & zero-remount guarantees for `/contracts` cards.
- `docs/archive/work/contract-loading-speed-plan.md` — Exact cold-open waterfalls and bundle budgets for `/contracts/[id]`, `/template`, and buyer links `/[token=buyerCode]`.
- `docs/lifecycle.md` — Saving, draft recovery, logout/company-exit flushing, and deletion semantics.
- `scripts/verify/verify-loading-bundles.mjs` — Hard static-import bundle boundaries checked on every build/verify.

---

## 2. Diagnosis: What Is Wrong Today (and What Is Good)

### Current Footprint
- **~23,430 LOC** (~24% of the ~97.4k-line `src/`) in client state/orchestration (`src/lib/auth/`, `src/lib/contract/`, `src/lib/playbook/`, `src/lib/discussions/`, `src/lib/buyer/`, `src/lib/document/runtime/`).
- **48 `setContext(...)` providers**, nested ~14 layers deep on workspace routes.
- **112 `$effect()` blocks** inside state modules, mostly wrapping `untrack()` to imperatively push values into controllers (`.configure()`, `.align()`, `.observeSource()`, `.reconcileStartup()`).

### What Is Done Well (PRESERVE THESE)
1. **Svelte 5 rune domain models:** `.svelte.ts` classes using `$state.raw` + `immutable()` (`DeepReadonly`) for large document ASTs/snapshots avoid deep-proxy overhead and keep validation/domain logic cleanly decoupled from UI.
   - **Keep:** `src/lib/contracts/state/persistence.svelte.ts` (`ContractPersistence`), `src/lib/contracts/state/review-controller.svelte.ts` (`ContractReviewController`), `src/lib/playbook/state/authoring-context.svelte.ts` (`AuthoringContext`), `src/lib/playbook/state/authoring-controller.svelte.ts` (`AuthoringController`), `src/lib/document/domain.ts` (`DocumentDomain`).
2. **Write durability & concurrency semantics:** Idempotent `operationId`s, `expectedStateRevision` / `expectedContentRevision`, conflict resolution, `sessionStorage` `DraftJournal` backup for unsaved contract selections, `beforeunload` warning, and flushing dirty editors before logout/company exit.
3. **Tenant isolation by scope identity:** Re-creating tenant state when `(profileId, membershipId, companyId)` changes prevents cross-tenant leaks.
4. **`ConvexConnection` proxy** (`src/lib/data/convex-connection.svelte.ts`): Cleanly cancels in-flight imperative requests and triggers reactive re-subscription when a `ConvexClient` is replaced.
5. **Document layout/pagination retention (`DocumentResources`) & visible-card warming (`visible-contracts.svelte.ts`):** Makes warm navigation between Home and Contracts instant.

### The 6 Structural Problems to Eliminate

1. **8–10 hand-rolled Convex `client.onUpdate` wrappers:**
   `convex-svelte`'s `useQuery` is used in only 2 files. Everywhere else, `client.onUpdate` is copy-pasted with slight variations of 15s timeouts, 350ms retry feedback holds, stale-error eviction, and generation guards:
   - `src/lib/data/read-query.svelte.ts` (203 LOC) & `read-paginated-query.svelte.ts` (292 LOC)
   - `ContractMetadataRead` in `src/lib/contracts/state/editors.svelte.ts` (L85–249, manual `listeners` Set)
   - `DiscussionReadState` in `src/lib/discussions/state/read-state.svelte.ts` (168 LOC, manual listener Sets)
   - `BuyerContract.observeLink` in `src/lib/buyer/state/contract.svelte.ts` (L243–356, manual `stateListeners` Set)
   - `TemplateAuthoringSession` in `src/lib/playbook/state/template-authoring-session.svelte.ts` (structure + per-item detail subscriptions)
   - `CsmBooking.svelte` (L255–336, `startInitialSubscription`)
   - `LinkActivityPanel.svelte` (L24–58, wraps `ConvexClient` in a second `Proxy` just to fence `onUpdate`)
   - `BuyerSeller` (`src/lib/buyer/state/seller.svelte.ts#L235`) and `queryOnce` (`src/lib/utils/query-once.ts`)
   - Plus `src/lib/data/convex-read-retry.ts` reaches into Convex's private `client.client.localQueryResult` / `addOnTransitionHandler` in 6 different callers.

2. **Four competing cold-start/cache tiers raced against each other:**
   - **~1,556 LOC of custom multi-tab IndexedDB + Web Locks + BroadcastChannel + localStorage inventory + legacy DB discovery + content-hint cookie** (`src/lib/data/persistent-cache-registry.ts` 532 LOC, `src/lib/workspace/read-storage.ts` 660 LOC, `src/lib/contracts/snapshot-storage.ts` 248 LOC, `src/lib/data/content-hint-codec.ts` 116 LOC) now caches *only* immutable frozen `templateVersions`, immutable `templateSources` prose, and up to 8 `templateDetails` (6 other stores were already deleted from `workspace-read-storage.ts#L194-203`). Contract cards are **not** in IndexedDB at all.
   - **~1,500+ LOC of scattered SSR-vs-live racing:** `AccountContext` (402 LOC — ~85% is a 10-reason startup withdrawal/receipt ledger), `StartupDataProvider.svelte` (200 LOC, 6 separate startup contexts), `startup-route-reads.ts` (147 LOC, 1.5s pre-subscriptions reporting receipts back to `AccountContext`), plus 3 independent `Promise.any([live, streamed])` + late-rejection-overrides-streamed implementations in `ContractEditor.load`, `TemplateSource.fetch`, and `BuyerContract.loadTemplate`.

3. **Deep context pyramid with sideways and upward data flow:**
   - `AccountSession.svelte` mounts `<AuthenticatedAccount />` (`SessionScope` + `AccountGate`) as a **sibling** of `{@render children()}`, forcing sideways mutations onto `AccountContext` and a 10-line `AccountContentScope.svelte` just to re-provide `ConvexClient`.
   - `WorkspaceScope.svelte` publishes `WorkspaceLive` **upward** into `AccountContext` so `ContractsFrame.svelte` (an *ancestor* of `WorkspaceScope`) can read it.
   - `WorkspaceLiveServices` is mutated imperatively by descendants (`services.warm`, `services.home`, `services.chrome`) so ancestors can render child snippets.
   - 9 overlapping user/session/workspace contexts + 6 separate startup contexts.

4. **Dual-channel imperative synchronization via `$effect` + `untrack`:**
   Controllers like `ContractEditors` and `TemplateAuthoringSession` receive readiness/freeze/transport state from *both* `WorkspaceScope`'s `$effect` calling `configure(...)` *and* `AccountLifecycle` calling `suspend()`/`resume()`/`freeze()`/`restartTransport()` via `registerEditor`.

5. **5 god classes fusing transport, caching, domain logic, and UI/DOM lifecycle:**
   - `TemplateAuthoringSession` (1,474 LOC)
   - `ContractEditors` / `ContractEditor` / `ContractMetadataRead` (1,345 LOC)
   - `DiscussionSession` (901 LOC)
   - `BuyerContract` (805 LOC)
   - `DocumentResources` (637 LOC)

6. **6 module-level mutable singletons undermining context scoping:**
   - `resources` in `src/lib/contracts/snapshot-cache.ts#L679`
   - `owners` in `src/lib/workspace/read-storage.ts#L69`
   - `users` in `src/lib/contracts/state/draft-recovery.svelte.ts#L13`
   - `activeStartupReleases` in `src/lib/data/startup/route-reads.ts#L8`
   - `clients`/`preferred`/`deletions` in `src/lib/data/persistent-cache-registry.ts#L45-53`
   - `pending`/`remembered` in `src/lib/auth/workspace-hints-storage.ts#L30-31`
   These force the entire `session.registerResources` + `captureMembershipRetirement` + `captureUserDraftCleanup` closure-capture choreography in `AuthBridge.svelte`.

---

## 3. Non-Negotiable Speed, Perceived-Snappiness & Security Invariants

**CRITICAL: Read this entire section before designing or editing a single component.**

Two key architectural decisions were approved with the user:
- **Decision 1A — Delete IndexedDB + Web Locks + `contentHints` cookie (~1,556 LOC):** Replace with a tiny, scoped in-memory `VersionCache` on `TenantWorkspace`.
  - *Why zero speed regression:* Contract cards are not stored in IndexedDB; warm card→contract navigation uses in-memory `VersionCache` + `DocumentResources`; cold hard-reloads of `/contracts/[id]` and `/template` already receive SSR-streamed content (Decision 2B below).
  - *Confirmed cleanup:* `src/lib/data/content-hint-codec.ts` (`dinu_content_v1`) exists **solely** to tell SSR which IndexedDB keys the browser already cached (`'snapshots' | 'versions' | 'templateSources' | 'templateDetails'`). Delete it along with `hooks.server.ts#L23` and the `hints` parameter on `api.contracts.contracts.routeContent`, `api.templates.sources.routeContent`, and `api.buyer.links.routeContent`.
- **Decision 2B — Keep SSR payload streaming, unified cleanly inside `LiveQuery` and `VersionCache`:**
  - *Why this is critical for speed:* On a cold load / browser refresh of `/contracts`, `/contracts/[id]`, `/template`, or `/[token=buyerCode]`, waiting for `Clerk script download → clerk.load() → getToken() → Convex WebSocket connect + auth → first query` adds **~500–1,200ms** of skeleton wait. The SvelteKit server already has the Clerk session cookie on the initial HTTP request and streams `homeBootstrap`, `routeBootstrap`+`routeContent`, `templateBootstrap`+`templateContent`, and `buyerBootstrap`+`buyerContent` immediately as unawaited Promises while ClerkJS downloads in parallel.
  - **We MUST preserve that exact cold-load speed** — we simply replace the 1,500+ lines of scattered withdrawal/receipt/race plumbing with one clean `seed` capability built directly into `LiveQuery` and `VersionCache`.

### Speed & Perceived-Snappiness Checklist (MUST NOT REGRESS)

1. **Cold `/contracts` (contract cards):**
   - `src/routes/(workspace)/contracts/+page.server.ts` MUST keep streaming `startup` (`api.accounts.accounts.homeBootstrap`) as an **unawaited Promise** (instant non-blocking HTML TTFB). Never `await startup` in the load function.
   - SSR HTML on Frame 0 (before `startup` resolves) MUST already render `data-workspace-frame`, `<AppHeader>`, `<SearchField>` (`Search contracts`), and `contracts-heading`, with zero private content (`data-private-content` absent, no `<article>` cards). See `tests/ssr/loading.test.ts`.
   - Contract cards + `CompanySetupPrompt` MUST appear as soon as `startup` resolves — **without waiting for ClerkJS `clerk.load()`, browser `getToken()`, or Convex WebSocket authentication**.
   - **Zero DOM teardown/remount across ALL three transitions (`Frame 0 → homeBootstrap seeded → live Convex WS`):** `<AppHeader>`, `<SearchField>` (its actual `<input>` DOM node, typed text, selection/caret, and focus), `<CompanySetupPrompt>`, and `<ContractCard>` nodes MUST NEVER unmount and remount.
   - Keep quiet loading framing (no 16-card skeleton parade), final grid column layout on frame 1, and reserved `Unread`/action padding on cards.
2. **Warm Home → Contract navigation (`/contracts` → `/contracts/[id]`):**
   - Preserve `visible-contracts.svelte.ts` (warming visible Home cards into the in-memory `VersionCache` + `DocumentResources` after primary paint).
   - Preserve `WorkspaceDestinations` (hover/intent & `onNavigate` preloading of route code + data).
   - Preserve `DocumentResources` (background pagination and retained paginated DOM keep-alive across route transitions).
   - Keep `lists.home` live on `TenantWorkspace` so returning to `/contracts` is instant with zero refetch flash.
3. **Cold `/contracts/[id]` & `/template`:**
   - Preserve `contracts/(document)/[id]/+page.server.ts` SSR `<title>` resolution (`resolvedRouteTitle`) + streamed `routeContent`.
   - Preserve `template/+page.server.ts` streamed `templateBootstrap` + `templateContent`.
   - Preserve `routeBootstrap`'s `uiPreferences` seed so automatic Help evaluation on `/contracts/[id]` does **not** stall behind an extra post-mount WebSocket round trip.
   - Feed SSR streamed content into `VersionCache` as a **seed** so the document renders immediately while the live Convex read confirms/promotes (or revokes!) it in the background.
4. **Cold Buyer Links (`/[token=buyerCode]`):**
   - Preserve `(buyer)/+layout.server.ts` SSR `<title>`, buyer cookie, `pageContext` (`buyer` vs `seller` preview classification), and streamed `buyerBootstrap` + `buyerContent`.
   - Preserve header-first reveal and progressive document rendering.
5. **Cold-Load WebSocket Framing & Bundle Budgets:**
   - **Single-roundtrip pre-auth registration (`docs/performance-checks.md#L42`):** When `ConvexClient` opens with `expectAuth: true`, queue `api.accounts.accounts.viewer` AND the current route's primary query (`api.contracts.contracts.home`, `api.contracts.contracts.state` + `api.accounts.accounts.uiPreferences`, `api.playbook.items.currentStructure` + `api.templates.sources.authoringSource`, or `api.accounts.profiles.colleagues`) before auth ACK so they travel in one WebSocket frame with **identical args** (Convex ref-counts identical `(query, args)` subscriptions with zero duplicate keys) and release cleanly via one `AbortController` on route change, retry, or handoff.
   - **`scripts/verify/verify-loading-bundles.mjs` MUST pass with zero violations.** None of `public account frame`, `workspace route loading frames`, `Contracts`, `persistent Contracts frame`, `creation admission`, `saved/help admission`, or `buyer contract entry` may statically import:
     `workspace-factory.ts`, `profiler.ts`, `DocumentViewer.svelte`, `authoring-controller.svelte.ts`, `docx`, `search-session.svelte.ts`, `DocumentSearchTools.svelte`, `UtilityPanel.svelte`, `DocumentSearchPanel.svelte` (or `AnonymousProvider.svelte` in the public frame).
   - Keep `convex/browser` dynamically imported only when entering workspace or when an active Clerk session exists (never eagerly bundled on unauthenticated `/login`).
   - Keep `WorkspaceStore` light: optional/heavy sub-modules (`AuthoringController`, `visible-contracts`, `CsmWidget`, `DocumentHost`, `TemplateWorkspace`) MUST remain lazily created or dynamically imported so `/contracts` does not bloat `root + (workspace) layout` (baseline 690.5 KB raw).
6. **Conservative Privacy & Authority for SSR Seeds:**
   - SSR seeds are **read-only display assistance** for the initial hard-load only, strictly bound to `{ userId, sessionId }` from the server-verified Clerk session (and `{ token }` for buyer links).
   - Never run mutations or initialize profiles from an SSR seed.
   - Never admit an SSR-seeded `TenantWorkspace` if `viewer` is `null`, `needsInitialization` is `true`, `membership`/`company` is `null`, `company.deletion` is active, or the route's bootstrap scope doesn't match `viewer`.
   - **Immediate withdrawal:** If Clerk loads signed-out or with a different `{ userId, sessionId }`, if Clerk fails to load, if auth enters `authentication-error` / `signing-out` / `signed-out` / `completing-deletion`, or if the live `viewer` query rejects or returns a different `(profileId, membershipId, companyId)`, immediately discard all seeds and destroy/replace `TenantWorkspace` so no stale/unauthorized DOM remains visible.
   - Never keep an SSR seed after its corresponding live Convex query delivers *any* result or error, or after a transport retry/replacement.

---

## 4. Target End-State Architecture

### 4.1 Component & Ownership Tree (Strictly Top-Down, Zero Frame-0 Remounts)

```text
src/routes/+layout.svelte
 └─ AppSessionProvider (sets 1 context: AppSession)
     │  Owns:
     │  • Clerk readiness + auth identity (also provides ClerkContext for auth-entry forms)
     │  • ConvexConnection (lazy-loaded once signed in / on workspace route; exposed reactively as `session.client`)
     │  • LiveQuery(api.accounts.accounts.viewer) — seeded by SSR bootstrap viewer when valid
     │  • Profile initialization (AccountPreparation → api.accounts.profiles.initialize once per transport generation)
     │  • Account deletion completion (isAccountDeletedError → signOut + clerk.client.destroy fallback + draft clear)
     │  • AccountLifecycle (phase + minimal dirty-editor registry: { pending, flush, discard })
     │  • Minimal layout hint cookie reader/writer (role + templateReady only; NO localStorage mirror)
     │  • Single active SSR initial-request seed bundle (`initialSeed`, auto-retired on route/auth/transport change)
     │
     ├─ src/routes/(entry)/+layout.svelte          ← uses AppSession directly (no WorkspaceStore)
     ├─ src/routes/(onboarding)/+layout.svelte     ← uses AppSession directly (no WorkspaceStore)
     │
     └─ src/routes/(workspace)/+layout.svelte
         └─ WorkspaceProvider (MOUNTED UNCONDITIONALLY — sets 1 context: WorkspaceStore)
             │  WorkspaceStore owns a reactive `tenant = $state.raw<TenantWorkspace | null>(null)`
             │  keyed internally by `scopeKey = "${profileId}:${membershipId}:${companyId}"`
             │  (derived from `session.liveViewer ?? session.validSeedViewer`).
             │
             │  • Frame 0 (before homeBootstrap resolves): `tenant` is `null`.
             │  • homeBootstrap resolves (scope S1): creates `TenantWorkspace(S1)` in read-only seeded mode.
             │  • Live Convex WS confirms SAME scope S1: `scopeKey` is unchanged! `TenantWorkspace(S1)`
             │    STAYS ALIVE and upgrades in place to `live = true` (queries attach, mutations enable).
             │  • Live viewer rejects, signs out, or returns S2 ≠ S1: `TenantWorkspace(S1).destroy()` runs
             │    immediately and `tenant` becomes `null` or `TenantWorkspace(S2)`.
             │
             ├─ AppHeader (mounted ONCE on Frame 0; reads `workspace.viewer ?? session.hints`; NEVER remounts!)
             ├─ Notices / AppStatus bubble / CsmWidget (lazy) / DocumentHost (lazy) / TemplateEditorHost (lazy)
             │
             └─ Route body:
                 • On `/contracts`: renders `<ContractsPage />` directly — `<SearchField>` mounts ONCE on
                   Frame 0 and NEVER remounts across `null → S1 (seeded) → S1 (live)`! Cards render as soon
                   as `workspace.tenant` has seeded or live `lists.home.data` and never remount on live upgrade.
                 • On ALL other workspace routes (`/contracts/[id]`, `/contracts/new`, `/template`,
                   `/template/setup`, `/settings`, `/team`, `/integrations`, `/guides`):
                   gated by `{#if workspace.tenant && workspace.admitted}` (with `{#key workspace.scopeKey}`
                   for strict DOM reset on tenant switch, plus `company.deletion` hold & `WorkspaceRedirect`
                   admission). Private DOM is NEVER rendered before admission.
```

**Why this eliminates every hack simultaneously:**
- **Solves SSR Frame 0 `<SearchField>` persistence cleanly:** Because `WorkspaceProvider` is mounted unconditionally on `/(workspace)` and swaps `workspace.tenant` internally rather than destroying the route tree on `null → S1 → live`, `<AppHeader>`, `<SearchField>`, `<CompanySetupPrompt>`, and every `<ContractCard>` mount **once** and never remount!
- **Eliminates `useConvexClient()` crashes during SSR-seeded mode:** Because workspace, onboarding, and invitation components read `session.client` (type `ConvexClient | undefined`) or call typed methods on `WorkspaceStore` / `AppSession` instead of calling `convex-svelte`'s `useConvexClient()`, components mount safely while `session.client === undefined` and TypeScript forces every mutation/action site to guard against pre-live state. (`setConvexClientContext` / `useConvexClient` is removed from workspace/onboarding/invitation completely; buyer routes can either use `BuyerSession.client` directly or keep a single anonymous client on `BuyerSession`.)
- **Eliminates the sibling driver & upward publication:** No `AccountSession` mounting `AuthenticatedAccount` as a sibling, no `AccountContentScope`, no `WorkspaceLive` published back up into `AccountContext`, no `WorkspaceLiveServices` mutated by descendants, no `ContractsFrame` inverted above `WorkspaceScope`.

### 4.2 Context Budget (48 Contexts → ~7 Contexts)

| Context | Owner | What It Provides |
| --- | --- | --- |
| `AppSession` | Root `+layout.svelte` (`AppSessionProvider`) | Clerk readiness/identity, `ConvexConnection` (`client`), live `viewer`, `AccountLifecycle`, SSR `initialSeed`, layout hints |
| `WorkspaceStore` | `(workspace)/+layout.svelte` (`WorkspaceProvider`) | Persistent shell state (`search`, `feedback`, `header`, `presentation`, `documents`) + reactive scoped `tenant: TenantWorkspace \| null` (`lists`, `contracts`, `template`, `hubspot`, `setup`, `preferences`, `destinations`, `versions`) |
| `BuyerSession` | `(buyer)/+layout.svelte` | Anonymous `ConvexClient`, `BuyerDocumentStore`, `BuyerSeller`, `BuyerActivity` |
| `DocumentWorkspace` | Mounted document viewer | Existing local viewer/source/renderer context |
| `InteractionController` / `Owner` | Shell & route sections | Existing keyboard shortcut / modal focus ownership |
| `PageMetadata` / `DocumentNavigation` | Root `+layout.svelte` | Tab title override & SvelteKit scroll snapshot |
| `ClerkContext` | `AppSessionProvider` | Only if auth-entry forms (`EmailCodeFlow`) still read `useClerkContext()`; otherwise those can read `session.clerk` too |

Everything else (all 6 `startup-data` contexts, `AccountContext`, `ViewerSession`, `Account`, `Viewer`, `WorkspaceHints`, `WorkspaceLiveServices`, `WorkspaceRuntime`, `WorkspaceDestinations`, `WorkspaceLists`, `WorkspaceTemplateReads`, `UiPreferences`, `CompanySetup`, `HubSpotDeals`, `WorkspaceFeedback`, `ContractEditors`, `TemplateSource`, `TemplateAuthoringSession` ×2, `BuyerLinkCopyFeedback`, `IntegrationFeedback`, `HeaderContent`, `CsmOnboardingPreview`) becomes a typed property on `AppSession` / `WorkspaceStore` / `TenantWorkspace` or a normal prop.

### 4.3 The Single Query Primitive (`LiveQuery` & `PaginatedQuery`)

Create `src/lib/convex/live-query.svelte.ts` and `src/lib/convex/paginated-query.svelte.ts`:

```ts
export interface SeedSource<T> {
  /** Synchronous value or streamed SSR Promise. */
  readonly value: T | Promise<T | null>;
  /** Reactive validity predicate (false immediately on route/auth/identity/scope invalidation). */
  readonly valid: () => boolean;
}

export interface LiveQueryOptions<Q extends FunctionReference<'query'>> {
  client: () => SnapshotClient | undefined;
  args: () => FunctionArgs<Q> | 'skip';
  generation?: () => number;
  seed?: () => SeedSource<FunctionReturnType<Q>> | undefined;
  timeoutMs?: number; // default 15_000
}
```

**Required semantics:**
- **SSR safety (`!browser`):** When `!browser`, `LiveQuery` / `PaginatedQuery` MUST NOT create `$effect.root()`, timers, or subscriptions. It exposes only a synchronous valid `seed` value (if any) and `isLoading = false`.
- **State getters:**
  - `data`: live data if received; otherwise resolved unretired `seed` (only while `seed.valid()` is true); otherwise `undefined`.
  - `liveData`: strictly confirmed data from the *current* live subscription attempt (never returns SSR seed or stale data from a previous transport). Replaces `currentData`.
  - `isSeeded`: `boolean` — true while displaying unretired SSR seed before live confirmation.
  - `isLoading`, `retrying`, `error`, `rejected`, `liveRejected`.
- **Automatic seed retirement:** The instant the live subscription delivers *any* value, delivers *any* error, `retry()` is called, `generation()` increments, or `seed.valid()` returns `false`, `seed` is permanently discarded.
- **Retry & eviction:** `retry()` retires any seed, cancels any pre-auth warm subscription for the route, waits for Convex cached error eviction (encapsulated inside `src/lib/convex/eviction.ts`), holds retry feedback for `MIN_RETRY_FEEDBACK_MS` (350ms), and increments revision.
- **Usage:** Direct class instantiation (`new LiveQuery(...)` with explicit `.destroy()`) inside `.svelte.ts` stores; thin `useLiveQuery(...)` wrapper for Svelte components that calls `onDestroy(() => q.destroy())`.

### 4.4 The Single In-Memory `VersionCache` & Reactive Late-Revocation Contract

Create `src/lib/workspace/version-cache.svelte.ts` (~150 LOC, owned by `TenantWorkspace` and by `BuyerSession` — **zero module globals, zero IndexedDB, zero Web Locks**):

- Caches immutable frozen `templateVersions` and immutable `templateSources` prose (by fingerprint) in bounded LRU `Map`s (entry count + byte cap, matching existing limits: 24 entries / 32 MB for versions, 4 entries / 16 MB for template sources).
- Deduplicates concurrent in-flight loads per key.
- **Reactive handle & late-revocation contract (CRITICAL):**
  Instead of returning a one-shot `Promise<T>` that goes blind after an SSR seed wins, expose a reactive `VersionEntry<T>` (`$state.raw` fields: `data: T | undefined`, `confirmed: boolean`, `error: Error | undefined`, `revoked: boolean`) via `observe(key, fetcher, { seed?, signal? })` (plus an async `load(...)` helper for imperative callers):
  1. If `key` is already **confirmed** in memory: LRU-touch and return `{ data, confirmed: true }`.
  2. Otherwise start `liveFetch` (bounded by 15s `ReadAttempt`) immediately.
  3. If a valid SSR `seed` Promise is provided, observe it in parallel:
     - If `seed` resolves first (and passes `validTemplate(...)` + identity/fingerprint validation + `seed.valid()`): publish `{ data: seeded, confirmed: false }` immediately so the document renders on frame 1! **Keep `liveFetch` running.**
     - When `liveFetch` succeeds: promote in place (`confirmed = true`, retaining object reference if equal so the document viewer doesn't recompile/re-paginate!).
     - **If `liveFetch` rejects or `seed.valid()` becomes `false` before confirmation:** immediately evict `key` from cache and flip the reactive entry to `{ data: undefined, confirmed: false, revoked: true, error }` so `ContractSession` / `TemplateSourceStore` / `BuyerDocumentStore` immediately hides the unauthorized/stale view and shows its retry/error UI!
  4. `destroy()` aborts all in-flight `ReadAttempt`s and clears all maps in 3 lines.

### 4.5 Non-Happy-Path Lifecycle Flows (DO NOT DROP)

An implementing agent MUST preserve all four of these flows explicitly inside `AppSession` and `WorkspaceStore`:

1. **First-login profile initialization (`needsInitialization`):**
   - When `session.authenticated && liveViewer?.needsInitialization`, `AppSession` runs `api.accounts.profiles.initialize` at most **once per `transportGeneration`** (preserving `AccountPreparation` semantics and `tests/backend/accounts/startup.test.ts`). Never trigger initialization from an SSR seed.
2. **Deleted account completion (`isAccountDeletedError`):**
   - If `viewer` query or `profiles.initialize` throws `isAccountDeletedError`, `AppSession` immediately clears user `DraftJournal`s in `sessionStorage`, clears the hint cookie, withdraws SSR seeds, and runs `completeAccountDeletion()` (including the `clerk.signOut` → `clerk.client.destroy()` fallback from `AuthBridge.svelte#L53-L88`).
3. **`(onboarding)` & `(entry)` routes (authenticated without a workspace):**
   - `/onboarding` (`OnboardingFlow.svelte`), `/invitation` (`InvitationLink.svelte`), and `(entry)/+layout.svelte` ("Switch account" footer) run outside `(workspace)`. They read `useAppSession()` directly (`session.viewer`, `session.client`, `session.authenticated`, `session.signOut()`).
   - If an authenticated user with `membership === null` hits a `/(workspace)` route, `WorkspaceProvider` renders `<WorkspaceRedirect>` to `/onboarding` (or `/invitation` if returning there), preserving `WorkspaceBoundary.svelte#L18-L24`.
4. **Company deletion hold (`viewer.company.deletion`):**
   - When `deletionPending` is true, `WorkspaceStore` pauses non-hold background work (`DocumentResources.paused = true`, cancels prefetching, freezes/pauses editors via reactive `canAct`), hides/inerts non-`availableDuringHold` routes, and preserves `TemplateEditorHost`'s `templateDetour` so visiting `/settings` during a hold retains authoring work on return.

---

## 5. Phased Implementation Plan (Bottom-Up — Every Phase Compiles & Passes Tests)

**Why bottom-up:** Earlier drafts replaced the auth root *before* child stores, which would break compilation across 3 phases at once. This bottom-up order keeps `npm run check` and targeted test suites green after **every single phase**.

### Phase 1: Unified Query Layer + Migrate Isolated Leaf Consumers
1. Create:
   - `src/lib/convex/eviction.ts` (single consolidated home for stale-error eviction + `holdRetryFeedback` + `logReadError`).
   - `src/lib/convex/live-query.svelte.ts` (`LiveQuery`, `useLiveQuery`, `SeedSource` — SSR-safe!).
   - `src/lib/convex/paginated-query.svelte.ts` (`PaginatedQuery`, `usePaginatedQuery` — SSR-safe!).
2. Migrate isolated leaf consumers off hand-rolled `onUpdate` / `useQuery` / `useReadQuery`:
   - `src/lib/csm/components/CsmBooking.svelte` (replace `startInitialSubscription` L255–336)
   - `src/lib/buyer/components/LinkActivityPanel.svelte` (remove nested `ConvexClient` `Proxy` L24–58)
   - `src/lib/buyer/state/seller.svelte.ts` (replace `client.onUpdate` L235)
   - `src/lib/contracts/components/RepWorkspace.svelte` (replace `useQuery(api.hubspot.quotes.latest)`)
   - `src/lib/onboarding/JoinCompanyStep.svelte` & `src/lib/settings/DeleteAccountModal.svelte`
3. **Checkpoint:** `npm run check` + `npm run test:components -- tests/components/csm` + buyer tests.

### Phase 2: Delete IndexedDB, Web Locks & `contentHints`; Introduce `VersionCache`
*(Read `src/convex/_generated/ai/guidelines.md` first before editing `src/convex/`!)*
1. Create `src/lib/workspace/version-cache.svelte.ts` (with reactive `VersionEntry` + late-revocation contract from §4.4).
2. Remove IndexedDB + Web Locks + `contentHints` cookie:
   - Delete `src/lib/data/persistent-cache-registry.ts` (532 LOC)
   - Delete `src/lib/workspace/read-storage.ts` (660 LOC)
   - Delete `src/lib/contracts/snapshot-storage.ts` (248 LOC)
   - Delete `src/lib/contracts/browser-storage.ts` (23 LOC)
   - Delete `src/lib/data/content-hint-codec.ts` (116 LOC)
   - Remove `event.locals.contentHints` from `src/hooks.server.ts#L23` and `src/app.d.ts`.
   - Remove `hints` arg from `contracts/(document)/[id]/+page.server.ts`, `template/+page.server.ts`, `(buyer)/+layout.server.ts`, and the corresponding `routeContent` queries in `src/convex/contracts/contracts.ts`, `src/convex/templates/sources.ts`, `src/convex/buyer/links.ts` (run `npx convex codegen` + backend `tsc`).
3. Temporarily back existing `ContractSnapshotCache` / `TemplateSource` disk calls by `VersionCache` (or drop their disk calls directly) while keeping them compiling until Phase 4 replaces them.
4. Update `tests/client/caching.test.ts` (and remove `tests/client/snapshot-storage-observer.ts`) per **Section 6.2**.
5. **Checkpoint:** `npx convex codegen`, `npx tsc --project src/convex/tsconfig.json --noEmit`, `npm run test:perf`, `npm run check`.

### Phase 3: Decompose Discussions & Buyer State
1. **Discussions (`src/lib/discussions/`):**
   - Delete `src/lib/discussions/state/read-state.svelte.ts` (168 LOC); replace with `LiveQuery(api.discussions.discussions.list)`.
   - Split `session.svelte.ts` (901 LOC) into:
     - `src/lib/discussions/transport.ts` (seller Convex mutation vs buyer `/api/buyer/discussions` HTTP + Clerk token refresh & `preparePostAccount`).
     - `src/lib/discussions/composer.svelte.ts` (active create/reply/edit/delete UI state + uncertain write handling).
     - `src/lib/discussions/discussion-store.svelte.ts` (thin coordinator tying feed `LiveQuery`, `DiscussionTransport`, `DiscussionComposer`, and `DiscussionReads`).
2. **Buyer (`src/lib/buyer/`):**
   - Split `contract.svelte.ts` (805 LOC) into:
     - `src/lib/buyer/buyer-document-store.svelte.ts` (~200 LOC): link `LiveQuery` (seeded by `buyerBootstrap`), `VersionCache` (seeded by `buyerContent` with reactive late-revocation), `BuyerDownload`.
     - Move `BuyerDocumentHost` dynamic code loading, DOM `target` attachment, paint timing, and `HelpSession` into `BuyerContractPage.svelte`.
   - Consolidate buyer contexts into `BuyerSession` in `(buyer)/+layout.svelte` (`client`, `document`, `seller`, `activity`).
3. **Checkpoint:** `npm run check` + `npm run test:ssr` + `npm run test:components -- tests/components/viewer` + `npm run verify:loading-bundles`.

### Phase 4: Decompose Contracts & Playbook God Classes + Remove `useConvexClient()`
1. **Contracts (`src/lib/contract/`):**
   - **Keep:** `persistence.svelte.ts`, `review-controller.svelte.ts`, `optimistic.ts`, `saved.ts`, `changes.ts`, `approval.ts`, `visible-contracts.svelte.ts`.
   - **Refactor `draft-recovery.svelte.ts`:** Remove the module-level `const users = new Map()` global; create an instance-owned `DraftStore` scoped to `(userId, membershipId)` on `ContractStore`, with explicit static `clearUserDrafts(userId)` for logout / account deletion / company exit.
   - **Replace `editors.svelte.ts` (1,345 LOC) + `snapshot-cache.ts` (740 LOC) with:**
     - `src/lib/contract/contract-store.svelte.ts` (~260 LOC): owns `ContractSession` map, shared metadata `LiveQuery` pool (ref-counted + LRU 4), `DraftStore` + background recovery pump (concurrency 2), optimistic rename/delete, and `ContractPrefetcher` (preserving `visible-contracts.svelte.ts` warming, `batchState`, urgent/displaced grace window, navigation reservations).
     - `src/lib/contract/contract-session.svelte.ts` (~200 LOC): one contract's metadata `LiveQuery`, `versions.observe(...)` (with optional `routeContent` SSR seed + reactive late-revocation), `ContractPersistence`, `DraftJournal`, and derived `DocumentSourceInput`.
   - Decouple `DocumentResources` from the global `snapshot-cache` callback subscription; feed prepared contracts directly from `ContractStore`.
2. **Playbook (`src/lib/playbook/`):**
   - **Keep:** `authoring-controller.svelte.ts`, `authoring-context.svelte.ts`, `save-transport.ts`, and all pure geometry/validation/overlay/draft modules.
   - **Replace `template-source.svelte.ts` (395 LOC) + `template-authoring-session.svelte.ts` (1,474 LOC) with:**
     - `src/lib/playbook/state/template-source.svelte.ts` (~90 LOC): observes viewer's `templateSource` fingerprint, reads prose via `versions.observe(...)` (with optional `templateContent` SSR seed + reactive late-revocation).
     - `src/lib/playbook/playbook-store.svelte.ts` (~320 LOC, instantiated for `'rep'` and `'buyer'`): structure `LiveQuery` (seeded by `templateBootstrap` for `'rep'`), bounded LRU map of item-detail `LiveQuery`s + nearby preloading, mutation submission slot + optimistic `projectedStructure` + recovery/conflict handling, and lazy `AuthoringController` creation (preserving `verify-loading-bundles.mjs`).
3. **Eliminate `useConvexClient()` from all workspace, onboarding, and invitation components:**
   Migrate the ~18 remaining `useConvexClient()` call sites (`ContractsLive`, `ContractRoute`, `RepWorkspace`, `ContractCreation`, `ContractCommentsView`, `HubSpotRelink`, `HubSpotUninstall`, `CsmBooking`, `CsmWidget`, `csm-setup-call.svelte.ts`, `TemplateSetup`, `TemplateSetupIntake`, `DeleteAccountModal`, `SettingsDeletionHoldCard`, `settings/+page.svelte`, `team/+page.svelte`, `BuyerLinkBar`, `OnboardingFlow`, `InvitationLink`) to use typed store actions or `session.client` (guarded when `!session.client`).
4. **Checkpoint:** `npm run check` + `npm run test:perf` + `tests/components/contracts/` + `tests/components/authoring/` + `tests/components/creation/`.

### Phase 5: Collapse Auth + Workspace Root Pyramid (`AppSession` + `WorkspaceStore`)
Now that every child store uses `LiveQuery` + `VersionCache` and zero components depend on `AccountContext` or `useConvexClient()`, perform the clean root cutover:
1. Build `src/lib/session/app-session.svelte.ts` + `src/lib/session/AppSessionProvider.svelte`:
   - Owns Clerk readiness/identity, lazy `ConvexConnection`, live `viewer` `LiveQuery` (seeded from SSR bootstrap), `AccountPreparation` (`api.accounts.profiles.initialize`), `completeAccountDeletion`, simplified `AccountLifecycle` (`registerEditor({ pending, flush, discard })`), single active `initialSeed` holder, minimal cookie-only `WorkspaceHints`, and clean pre-auth single-frame route pre-warming (`AbortController`-scoped, no receipts).
2. Build `src/lib/workspace/workspace-store.svelte.ts` (`WorkspaceStore` + `TenantWorkspace`) + `src/lib/workspace/WorkspaceProvider.svelte`:
   - Mounted unconditionally in `src/routes/(workspace)/+layout.svelte` (§4.1).
   - `TenantWorkspace` owns `versions`, `lists`, `contracts`, `template`, `hubspot`, `setup`, `preferences`, `destinations`, and derives readiness reactively from `session.canAct`, `session.frozen`, `session.transportGeneration`, and `viewer.company.deletion` (zero dual-channel `configure` vs `registerEditor` push!).
   - Move `ContractsFrame`'s content directly into `/contracts` (with persistent `<SearchField>` surviving `Frame 0 → seeded → live` with zero DOM remount!).
   - Keep `DocumentHost`, `TemplateEditorHost` (including `templateDetour`), `AppHeader`, notices/status bubble, and lazy `CsmWidget` in the persistent workspace shell without upward `WorkspaceLiveServices` mutations.
3. Update `(entry)/+layout.svelte` and `(onboarding)/+layout.svelte` + `OnboardingFlow` + `InvitationLink` to read `useAppSession()`.
4. Delete the superseded root/context pyramid:
   `AuthBridge.svelte`, `AccountSession.svelte`, `AuthenticatedAccount.svelte`, `SessionScope.svelte`, `AccountGate.svelte`, `AccountContentScope.svelte`, `RequireAccount.svelte`, `StartupDataProvider.svelte`, `startup-data.ts`, `startup-route-reads.ts`, `account-context.svelte.ts`, `WorkspaceBoundary.svelte`, `WorkspaceScope.svelte`, `WorkspaceShell.svelte`, `workspace-live.svelte.ts`, `workspace-lists.svelte.ts`, `workspace-template-reads.svelte.ts`, `ui-preferences.svelte.ts`, `read-query.svelte.ts`, `read-paginated-query.svelte.ts`, `convex-read-retry.ts`, `query-once.ts`, `ContractsFrame.svelte`, and the `localStorage` mirror in `workspace-hints-storage.ts`.

### Phase 6: Final Cleanup, Test Maintenance & Full Verification
1. Sweep for any remaining orphaned files, unused types/exports, or dead context symbols.
2. Update affected test harnesses (without adding new tests):
   - `tests/ssr/loading.test.ts` & `tests/ssr/startup-streams.test.ts` (verify `.svelte-kit/loading-fixtures/workspace.html` hydration passes cleanly).
   - `tests/components/loading/*`, `tests/components/home/*`, `tests/components/contracts/*`, `tests/components/authoring/*`, `tests/components/viewer/*` (update harness wrappers such as `LoadingHarness.svelte`, `HomeSnappinessHarness.svelte`, `SnappinessContext.svelte`, `RouteHarness.svelte` to mount `AppSessionProvider` / `WorkspaceProvider`).
3. Run the full verification gate (Section 6.1).

---

## 6. Verification Gate & Test Maintenance Rules

### 6.1 Mandatory Commands
```sh
npx convex codegen
npx tsc --project src/convex/tsconfig.json --noEmit
npm run verify
```
`npm run verify` executes:
1. `npm test` (`test:ssr` → `test:backend` → `test:client` → `test:components`)
2. `npm run test:perf` (all 7 saving, creation, startup, caching, scheduling, CSM provider/availability files)
3. `npm run build` (`svelte-kit sync` → `svelte-check` → `check:tools` → `vite build`)
4. `npm run verify:loading-bundles` (verifies heavy document/search/authoring/docx modules stay out of public/persistent roots)

### 6.2 Explicit Policy for `tests/client/caching.test.ts` (`npm run test:perf`)
Because Decision 1A intentionally removes IndexedDB disk caching and Web Locks:
- **Intentionally retired:** IndexedDB disk-reopen assertions, Web Locks lease checks, and `tests/client/snapshot-storage-observer.ts`.
- **MUST BE PRESERVED intact** (adapted to `VersionCache` + `ContractPrefetcher`):
  1. Immutable template version request deduplication (shared single in-flight read across concurrent consumers).
  2. In-memory reopen with zero network re-fetch and independence from mutable metadata updates.
  3. Bounded entry count & byte-budget LRU eviction.
  4. Cancellation / abort handling and stale-result fences.
  5. Controlled warming admission (concurrency cap, hidden-tab pause, navigation reservation, urgent promotion).

### 6.3 Manual Browser Checks to Report as Unverified
Per `AGENTS.md`, do not run Playwright or real-browser automation. After `npm run verify` passes, explicitly report that the following remain for manual user verification:
- Cold-load WebSocket frames (auth + viewer + active-route registration in 1 round trip, no duplicate query keys).
- Real perceived paint/snappiness on `/contracts` (cards + persistent `<SearchField>` focus across SSR → live upgrade), `/contracts/[id]`, `/template`, and buyer links `/[token=buyerCode]`.
- Warm Home ↔ Contract ↔ Template switching, logout/company-switch draft cleanup, and company-deletion hold detours.

---

## 7. Key Files Map (Quick Reference)

| Subsystem | Replaced / Deleted | Kept / New End State |
| --- | --- | --- |
| Query layer | `src/lib/data/read-query.svelte.ts`, `read-paginated-query.svelte.ts`, `convex-read-retry.ts`, `src/lib/utils/query-once.ts` | New `src/lib/convex/live-query.svelte.ts`, `paginated-query.svelte.ts`, `eviction.ts` |
| IndexedDB & hints | `persistent-cache-registry.ts`, `workspace-read-storage.ts`, `snapshot-storage.ts`, `browser-storage.ts`, `snapshot-cache.ts`, `content-hint-codec.ts`, `hooks.server.ts#L23` `contentHints`, `routeContent` `hints` args | New scoped in-memory `src/lib/workspace/version-cache.svelte.ts` (with reactive late-revocation) |
| Root session & SSR | `AuthBridge.svelte`, `AccountSession.svelte`, `AuthenticatedAccount.svelte`, `SessionScope.svelte`, `AccountGate.svelte`, `AccountContentScope.svelte`, `RequireAccount.svelte`, `StartupDataProvider.svelte`, `startup-data.ts`, `startup-route-reads.ts`, `account-context.svelte.ts`, `workspace-hints-storage.ts` (`localStorage` part) | New `src/lib/session/app-session.svelte.ts` + `AppSessionProvider.svelte`; keep `convex-connection.svelte.ts`, `account-lifecycle.svelte.ts` (minimal), `account-preparation.ts`, `clerk-script.ts`, `navigation.ts`, `routes.ts`, `workspace-hint-cookie.ts` |
| Workspace shell | `WorkspaceBoundary.svelte`, `WorkspaceScope.svelte`, `WorkspaceShell.svelte`, `workspace-live.svelte.ts`, `workspace-lists.svelte.ts`, `workspace-template-reads.svelte.ts`, `ui-preferences.svelte.ts`, `ContractsFrame.svelte` | New `src/lib/workspace/workspace-store.svelte.ts` (`WorkspaceStore` + `TenantWorkspace`) + `WorkspaceProvider.svelte`; keep `WorkspacePresentation`, `WorkspaceDestinations`, `DocumentHost`, `TemplateEditorHost` |
| Contracts | `src/lib/contracts/state/editors.svelte.ts` | Keep `persistence.svelte.ts`, `review-controller.svelte.ts`, `optimistic.ts`, `saved.ts`, `visible-contracts.svelte.ts`; refactor `draft-recovery.svelte.ts` off global map; new `contract-store.svelte.ts` + `contract-session.svelte.ts` |
| Playbook | `src/lib/playbook/state/template-authoring-session.svelte.ts`, old `template-source.svelte.ts` | Keep `authoring-controller.svelte.ts`, `authoring-context.svelte.ts`, `save-transport.ts`, and all pure geometry/validation/overlay modules; new `playbook-store.svelte.ts` + slim `template-source.svelte.ts` |
| Discussions | `src/lib/discussions/state/read-state.svelte.ts`, monolithic `session.svelte.ts` | Keep `reads.svelte.ts`, `composer-textarea.svelte.ts`, `delete-confirmation.svelte.ts`, `viewer-bootstrap.ts`; split into `transport.ts`, `composer.svelte.ts`, `discussion-store.svelte.ts` |
| Buyer | Monolithic `src/lib/buyer/state/contract.svelte.ts`, `LinkActivityPanel.svelte` Proxy | Keep `seller.svelte.ts` (on `LiveQuery`), `activity.svelte.ts`, `download.svelte.ts`, `links.svelte.ts`, `startup.ts`; split into `buyer-document-store.svelte.ts` + UI host in `BuyerContractPage.svelte` + `BuyerSession` |
| Server loads | Remove `hints` arg from `routeContent` calls & `src/convex/*` queries | **KEEP** SSR streaming in `contracts/+page.server.ts`, `contracts/(document)/[id]/+page.server.ts`, `template/+page.server.ts`, `(buyer)/+layout.server.ts`, and auth/hint load in `(workspace)/+layout.server.ts` |

---

## 8. Expected End-State Outcome

- **~8,500–11,500 LOC deleted** from client state and orchestration (~40–50% reduction).
- **48 contexts → ~7 contexts** with strictly top-down data flow.
- **8–10 hand-rolled `onUpdate` implementations → 1** (`LiveQuery` / `PaginatedQuery`).
- **6 cache/persistence tiers → 2** (Convex + scoped in-memory `VersionCache`, plus `sessionStorage` `DraftJournal` and a minimal layout hint cookie).
- **0 module-level mutable tenant registries** and **0 workspace `useConvexClient()` calls**.
- **Zero speed regression:** Cold-load SSR streaming for `/contracts` cards, `/contracts/[id]`, `/template`, and buyer links is fully preserved; `<AppHeader>`, `<SearchField>`, `<CompanySetupPrompt>`, and `<ContractCard>` never remount from SSR Frame 0 through live upgrade; single-roundtrip pre-auth WebSocket framing is preserved; warm navigation keeps `VersionCache`, visible-card warming, `WorkspaceDestinations`, and `DocumentResources` pagination retention; and `verify-loading-bundles.mjs` stays green.
