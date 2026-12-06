# Early Server-Verified Contract Cards on `/contracts` — Implementation Plan

Status: ready for implementation (no code changes made yet).  
Repository: `/Users/juliennewman/Documents/oceans-agreed`

## 1. Objective

Make the initial **contract cards** on `/contracts` appear as soon as the server-streamed `homeBootstrap` payload arrives — **without waiting for external ClerkJS 6.38.0, `clerk.load()`, a second browser `getToken()`, or Convex WebSocket authentication** — while strictly preserving (and improving) every perceived-snappiness guarantee already built into the app.

> **Core rule:** **Perceived snappiness is more important than raw benchmark performance.**  
> Never trade an instant real frame for a blank white screen, never introduce a skeleton-card parade, never cause a full card-grid teardown/remount or avatar flicker, never steal `<SearchField>` focus, and never let `CompanySetupPrompt` jump in above already-painted cards.

### Repo-wide engineering rules to follow (`AGENTS.md`)

- **Best end state, not smallest patch:** Do not hack around the existing structure with backwards-compatibility shims. Build the cleanest, simplest end state even if it requires churn.
- **UI styling:** Put static UI styles directly in inline Tailwind classes on rendered elements; reuse the app's existing tokens/styling.
- **Convex code:** Before editing anything under `src/convex/`, read `src/convex/_generated/ai/guidelines.md`.
- **Tests:** Do **not** create new tests or expand the test suite unless explicitly asked. Maintain affected existing fixtures/assertions through refactors without weakening guarantees. Run `npm run test:perf` whenever changing saving, scheduling, or caching; run `npm run verify` for full verification. Do not run browser/Playwright checks — the user verifies real pixels and native browser behavior.

---

## 2. Full Context: Why Contract Cards Wait Today

### 2.1 Current end-to-end waterfall on cold `/contracts` load

```text
GET /contracts
  1. src/hooks.server.ts
     └─ withClerkHandler() verifies Clerk session cookie server-side.
  2. src/routes/(workspace)/+layout.server.ts
     └─ Verifies auth.userId (redirects to /login if signed out), sets Cache-Control: private, no-store,
        reads workspaceHints cookie.
  3. src/routes/(workspace)/contracts/+page.server.ts
     └─ Calls auth.getToken({ template: 'convex' })  [HTTPS POST to api.accounts.clerk.com]
        and starts ConvexHttpClient.query(api.accounts.accounts.homeBootstrap, {})
     └─ Returns { startup: Promise<StartupData | null> } WITHOUT awaiting (instant TTFB!).
     └─ homeBootstrap returns { viewer, home: { scope, contracts (24 cards) }, setup } atomically.

Browser receives SSR HTML (instant header + SearchField + "Contracts" heading + LoadingWheel):
  4. Downloads & hydrates Root +layout (210 KB raw) + Workspace +layout (651.5 KB raw, 125 chunks!).
  5. ClerkSessionProvider downloads external ClerkJS 6.38.0 (~300KB+) and awaits clerk.load() HTTP RTTs.
     ❌ LOCK 1: StartupDataProvider refuses to expose already-arrived `startup` until
        `clerk.session?.id` and `clerk.user?.id` match AND `generation === session.transportGeneration`.
     ❌ LOCK 2: AuthBridge ignores identity until `clerk.isLoaded === true`.
     ❌ LOCK 3: AccountSession won't mount <AuthenticatedAccount> until `preparedSessionId` is set.
  6. <SessionScope> mounts, calls clerk.session.getToken({ template: 'convex' }) AGAIN (2nd Clerk RTT),
     connects Convex WebSocket, waits for backend JWT ACK (`authenticated = true`).
     ❌ LOCK 4: AccountGate.svelte:26 has `if (!auth.isAuthenticated) return undefined;` —
        completely ignoring `startup().viewer` until Convex WS auth succeeds!
  7. RequireAccount flips from <AccountLoading><WorkspaceSkeleton> to <AccountContentScope><WorkspaceBoundary>:
     ❌ DESTROYS the entire WorkspaceSkeleton tree (header, SearchField, heading) and mounts
        WorkspaceScope → WorkspaceShell → Workspace → ContractsFrame from scratch!
  8. ContractsFrame mounts:
     ❌ DELAY 1: Holds already-in-memory cards behind <LoadingWheel> for 2 more rAFs (`headingsPainted`).
     ❌ DELAY 2: Dynamically loads Contracts.svelte (only 9.9 KB unique delta!), rendering
        ContractsOpeningResults first, then TEARING DOWN and remounting every <ContractCard> when
        Contracts.svelte resolves!
     ❌ FLASH 1: `gridWidth = $state(0)` → `contractGridColumns(0) === 1` → slices to only 4 cards on
        frame 1 before `bind:clientWidth` fires and snaps to 12–24 cards!
     ❌ FLASH 2: `ContractCard` hides `Unread` badge and `LinkActivity` button (`pr-[56px]` vs `pr-[76px]`)
        while `!metadataCurrent` (i.e. while showing fresh `homeBootstrap` cards before WS `contracts.home`).
```

### 2.2 Key files you must read before editing

| Area | Files |
| --- | --- |
| Server auth & SSR stream | `src/hooks.server.ts`, `src/lib/server/buyer/token.ts` (for `CLERK_JWT_KEY` newline pattern), `src/routes/(workspace)/+layout.server.ts`, `src/routes/(workspace)/contracts/+page.server.ts` |
| Root & session lifecycle | `src/routes/+layout.svelte`, `src/lib/auth/ClerkSessionProvider.svelte`, `src/lib/auth/AuthBridge.svelte`, `src/lib/auth/account-lifecycle.svelte.ts`, `src/lib/workspace/viewer-session.svelte.ts`, `src/lib/data/StartupDataProvider.svelte`, `src/lib/data/startup/data.ts`, `src/lib/auth/AccountSession.svelte`, `src/lib/auth/SessionScope.svelte`, `src/lib/auth/AccountGate.svelte`, `src/lib/auth/RequireAccount.svelte`, `src/lib/auth/AccountLoading.svelte`, `src/lib/auth/SessionStatus.svelte` |
| Workspace layout & shell | `src/routes/(workspace)/+layout.svelte`, `src/lib/workspace/WorkspaceFrame.svelte`, `src/lib/workspace/WorkspaceBoundary.svelte`, `src/lib/workspace/WorkspaceScope.svelte`, `src/lib/workspace/WorkspaceShell.svelte`, `src/lib/workspace/Workspace.svelte`, `src/lib/workspace/WorkspaceSkeleton.svelte`, `src/lib/workspace/chrome/AppHeader.svelte`, `src/lib/workspace/chrome/AppHeaderLayout.svelte`, `src/lib/workspace/chrome/AccountMenu.svelte`, `src/lib/ui/interactions.ts` |
| Contracts page & cards | `src/routes/(workspace)/contracts/+page.svelte`, `src/lib/contracts/components/ContractsFrame.svelte`, `src/lib/contracts/components/Contracts.svelte`, `src/lib/components/workspace/ContractsOpeningResults.svelte`, `src/lib/components/workspace/ContractsLayout.svelte`, `src/lib/contracts/components/ContractsResultsLayout.svelte`, `src/lib/contracts/components/ContractGrid.svelte`, `src/lib/contracts/state/search.svelte.ts`, `src/lib/components/workspace/contracts.ts`, `src/routes/(workspace)/home-page.ts`, `src/lib/contracts/components/ContractCard.svelte`, `src/lib/contracts/components/ContractCardLayout.svelte`, `src/lib/buyer/components/CopyBuyerLink.svelte`, `src/lib/buyer/components/LinkActivity.svelte`, `src/lib/buyer/state/links.svelte.ts`, `src/lib/workspace/company-setup/CompanySetupPrompt.svelte`, `src/lib/workspace/company-setup/company-setup.svelte.ts` |
| Convex queries & guidelines | `src/convex/_generated/ai/guidelines.md`, `src/convex/accounts/accounts.ts`, `src/convex/contracts/lib/directory.ts`, `src/convex/accounts/lib/authorPresentation.ts` |
| Bundle & test gates | `scripts/verify/verify-loading-bundles.mjs`, `tests/components/home/home-snappiness.test.ts`, `tests/components/home/harnesses/HomeSnappinessHarness.svelte`, `tests/components/viewer/harnesses/SnappinessContext.svelte`, `tests/components/loading/loading-boundaries.test.ts`, `tests/components/loading/harnesses/LoadingHarness.svelte`, `tests/ssr/loading.test.ts`, `tests/ssr/startup-streams.test.ts` |

### 2.3 Perceived-snappiness guarantees that MUST NOT regress

1. **Instant non-blocking HTML TTFB:** `contracts/+page.server.ts` keeps streaming `startup` as an unawaited Promise. Never `await startup` in the page server load.
2. **Quiet real frame, no 16-card skeleton grid:** Keep `ContractsLayout` + `ContractsResultsLayout` with a compact loading indicator — never reintroduce a skeleton-card parade.
3. **Persistent usable `<SearchField>`:** The actual `<input>` DOM node, typed value, selection, and focus MUST survive initial load, `startup` arrival, live WebSocket upgrade, search settlement, and retries without ever remounting or stealing focus.
4. **No `CompanySetupPrompt` jump:** `homeBootstrap` already returns `viewer`, `home`, and `setup` together atomically. Render `CompanySetupPrompt` alongside the early `startup` cards in the exact same frame so cards never get shoved downward later.
5. **No card geometry morphing:** Every card must paint in its final column layout (4 rows matching the container breakpoint, not 4 cards in 1 column) and with its final right-padding / `Unread` / action slots reserved on frame 1.
6. **Lightweight Contracts bundle boundary:** Keep all heavy modules listed in `scripts/verify/verify-loading-bundles.mjs` (`workspace-factory.ts`, `profiler.ts`, `DocumentViewer.svelte`, `authoring-controller.svelte.ts`, `docx`, `search-session.svelte.ts`, `DocumentSearchTools.svelte`, `UtilityPanel.svelte`, `DocumentSearchPanel.svelte`) completely out of the static import closure of the public frame and `/contracts`.
7. **Conservative privacy & authority:**
   - Server-verified `startup` is **read-only display assistance** for the initial load only, fenced to `{ userId, sessionId }` from the server-verified Clerk session.
   - Never run mutations or initialize profiles from `startup`.
   - Never admit early cards if `startup.viewer` is `null`, `needsInitialization` is `true`, `membership` or `company` is `null`, `company.deletion` is present, or `startup.home` scope doesn't match `startup.viewer`.
   - Withdraw early preview cards immediately if Clerk loads signed-out or with a different `{ userId, sessionId }`, if `clerk` readiness fails, if `session.phase === 'authentication-error'`, or if live `viewer` rejects/returns `null`.
   - All other workspace routes (`/contracts/[id]`, `/contracts/new`, `/template`, `/template/setup`, `/settings`, `/team`, `/integrations`, `/guides`) plus `/onboarding` and `/invitation` retain their existing live-auth gate (`RequireAccount` + `WorkspaceBoundary`).

---

## 3. Target End-State Architecture

### 3.1 Why a single persistent `/contracts` tree (instead of rendering cards inside `WorkspaceSkeleton`)

Right now, `WorkspaceScope`, `WorkspaceShell`, `Contracts`, `CopyBuyerLink`, `LinkActivity`, and `CompanySetupPrompt` call `useConvexClient()` unconditionally during mount, while `AccountContentScope` (which provides `ConvexClient` context) only mounts after ClerkJS + Convex WS finish.

Rendering preview cards inside `WorkspaceSkeleton` would be a **trap**: the moment `RequireAccount` flips to `WorkspaceBoundary`, Svelte would destroy `WorkspaceSkeleton` and mount a brand-new `WorkspaceShell` + `ContractsFrame` — tearing down and recreating `<header>`, `<SearchField>`, every `<ContractCard>`, and every avatar `<img>`.

Instead, apply the **same sibling-driver pattern `AccountSession` already uses for `AuthenticatedAccount`**:

```text
src/routes/(workspace)/+layout.svelte
  ├─ Provides persistent, Convex-free layout contexts:
  │    - InteractionController (mounted once for the workspace layout)
  │    - BuyerLinkCopyFeedback (so existing buyer links can copy + show toast even during preview!)
  │    - HeaderContent (header notices/status registration)
  │    - ContractsSearchSession (when on /contracts)
  │    - WorkspaceLiveBridge (reactive $state.raw<WorkspaceLive | undefined> populated by live host)
  │
  ├─ <WorkspaceFrame>
  │    ├─ ONE persistent <WorkspaceHeader /> (renders <AppHeaderLayout> once — NEVER unmounts!)
  │    │    - Uses live viewer + AccountMenu + WorkspaceStatus + notices when `live` is attached
  │    │    - Uses startup.viewer (else workspaceHints) while `live` is pending
  │    │    - Hidden during /onboarding redirect (when live viewer has no membership)
  │    │
  │    ├─ When on `/contracts` AND not in live deletion hold AND not redirecting to `/onboarding`:
  │    │    └─ {@render children()}  ──► <ContractsFrame /> (ALWAYS the SAME mounted instance!)
  │    │         - Frame 0 (before startup): real SearchField + disabled New contract + delayed LoadingWheel
  │    │         - Startup arrives (~200-400ms): IMMEDIATELY renders CompanySetupPrompt + ContractGrid + ContractCards
  │    │         - Live attaches: ZERO remount! Same DOM seamlessly switches to live `lists.home`,
  │    │           enables browse search, warming, live card actions, and New contract.
  │    │
  │    └─ <RequireAccount> (always mounted!)
  │         ├─ While !workspaceAdmitted || !owner.client:
  │         │    - On `/contracts`: renders ONLY the fixed bottom recovery/delay toast (when delayed or failed);
  │         │      does NOT render WorkspaceSkeleton (since persistent header + ContractsFrame are already on screen!).
  │         │    - On all other workspace routes: renders <WorkspaceSkeleton header={false} /> (+ recovery toast).
  │         └─ Once workspaceAdmitted && owner.client:
  │              └─ <AccountContentScope>
  │                   └─ <WorkspaceBoundary>
  │                        └─ <WorkspaceScope> (publishes live handle into WorkspaceLiveBridge!)
  │                             └─ <WorkspaceShell> (mounts CsmWidget, feeds header slots, NO duplicate <header>!)
  │                                  └─ <Workspace>
  │                                       - On `/contracts`: renders nothing for `{@render children()}`
  │                                         (keeps DocumentHost, TemplateEditorHost, navigation hooks,
  │                                          and deletion-hold/redirect handling alive!).
  │                                       - On all other workspace routes: renders `{@render children()}` normally!
```

### 3.2 Complete state machine for `/contracts`

| State | Header | Setup Prompt | Contract Cards | Card Actions & Toolbar | Recovery / Banners |
| --- | --- | --- | --- | --- | --- |
| **1. Pre-startup** (`!earlyPreview && !live`) | `AppHeaderLayout` from `workspaceHints` (`loading={true}`) | Hidden | Delayed `<LoadingWheel>` (hidden for first ~130ms via CSS delay) | Persistent usable `<SearchField>`; `New contract` disabled | Bottom recovery banner if `session.delayed` or auth error |
| **2. Early preview** (`earlyPreview && !live`) | `AppHeaderLayout` populated with `startup.viewer` role, nav, and profile avatar (non-menu until live) | Rendered immediately from `startup.setup` (`Create link` button disabled until live; all nav links work!) | Real `<ContractGrid>` + `<ContractCard>`s from `startup.home.contracts` with final 4-row CSS cap, `Unread` pills, and final action padding | `<a href="/contracts/...">` navigates immediately; `<SearchField>` filters 24 cards locally; `CopyBuyerLink` copies immediately if `buyerLinkToken` is already a string (disabled if `null`); `LinkActivity` slot reserved & disabled; `New contract` disabled | Bottom status banner if `session.delayed` (10s) |
| **3. Live upgrade** (`live` attaches; same session) | **Same `<header>`** gains interactive `<AccountMenu>`, `<WorkspaceStatus>`, and notices in-place | **Same `<CompanySetupPrompt>`** upgrades to live `setupHints` & enables `Create link` | **Same `<ContractGrid>` & `<ContractCard>` nodes** seamlessly adopt `live.lists.home` (falls back to `startup.home` until first WS frame arrives — zero dip!) | Live `contracts.browse` starts if settled search is non-empty; `CopyBuyerLink` link-creation & `LinkActivity` enable; `New contract` enables from live prerequisites; idle warming starts after paint | Normal live error/status handling |
| **4. Ineligible startup** (`startup === null`, `needsInitialization`, no membership, or `company.deletion`) | Stays in pre-startup header | Hidden | Stays in pre-startup quiet loading frame | Waits for `live` → normal onboarding redirect / `profiles.initialize` / deletion hold | Normal |
| **5. Ghost session / mismatch** (`clerk.isLoaded` with `!clerk.session` or different `userId`/`sessionId`) | Immediately drops `startup.viewer` | Immediately hidden | Immediately withdrawn (`earlyPreview` → `false`) | `AuthBridge` redirects to `/login` or loads actual session | Normal |
| **6. Terminal auth failure** (`readiness.status === 'error'` or `session.phase === 'authentication-error'` or `owner.rejected`) | Reverts to loading/placeholder header | Immediately hidden | Immediately withdrawn (conservative privacy) | Fixed bottom recovery banner (`Try again` / `Log out`) | Existing `AccountLoading` / `SessionStatus` recovery |
| **7. Live deletion hold or membership loss** | Persistent header shows deletion notice (or hides during full-screen onboarding redirect) | Unmounted | `<ContractsFrame>` unmounts cleanly (releases shortcuts/queries/modals per `docs/account-routes.md:84`) | Redirects to `/onboarding` or shows Settings hold notice | Existing behavior |
| **8. Route transitions** (`/contracts` ↔ `/contracts/[id]` or other routes) | **Same persistent `<header>`** stays mounted across all workspace routes! | Normal | On return to `/contracts` while `live`: cards appear on frame 1 with all 4 rows (`firstVisit = false`, CSS 4-row cap, live cache hit!) | `WorkspaceScope` & `lists.home` stay alive across all workspace routes | Normal |

### 3.3 Why Svelte context stays clean (zero `useConvexClient()` crashes during preview)

Components inside `<ContractsFrame>` (`ContractsFrame`, `ContractCard`, `CopyBuyerLink`, `LinkActivity`, `CompanySetupPrompt`) live outside `<AccountContentScope>`. Instead of calling `useConvexClient()` unconditionally on mount:
- They read `const bridge = useWorkspaceLiveBridge();` (`bridge.live` is `undefined` during preview, and becomes `{ client, viewer, lists, editors, feedback, destinations, companySetup, ... }` the moment `WorkspaceScope` mounts!).
- Extract `createReadPaginatedQuery(client, ...)` in `src/lib/data/read-paginated-query.svelte.ts` (matching the existing `createReadQuery(client, ...)` in `src/lib/data/read-query.svelte.ts:28`), or accept a reactive `() => ConvexClient | undefined` so `ContractsFrame` activates `contracts.browse` cleanly when `bridge.live?.client` becomes defined.
- `LinkActivity.svelte` only subscribes to `api.buyer.activity.recent` and mounts `<FloatingSurface>` when `open && bridge.live?.client` (saving 24 eager subscriptions/surfaces on initial paint too!).
- `CopyBuyerLink.svelte` instantiates `BuyerLinkController` lazily on click (or copies existing `token` directly to `navigator.clipboard` with zero Convex client needed when `typeof token === 'string'`!).
- `CompanySetupPrompt.svelte` reads `bridge.live?.client` and `bridge.live?.editors` inside `createLink()` (only when clicked, with the button disabled while `!bridge.live`).
- Keep `HomeSnappinessHarness.svelte` / `SnappinessContext.svelte` working cleanly by populating the same `WorkspaceLiveBridge` context in test harnesses!

---

## 4. Detailed Implementation Phases

### Phase 1 — Server Identity, Fast `homeBootstrap` & Network Hints

1. **Normalize `CLERK_JWT_KEY` in `src/hooks.server.ts`**
   - Read `privateEnv.CLERK_JWT_KEY?.replace(/\\n/g, '\n')` (exact pattern used in `src/lib/server/buyer/token.ts:32`) and pass `jwtKey` into `withClerkHandler(...)` when present.
   - Prevents Vercel cold starts from falling back to a remote Clerk JWKS fetch if `CLERK_JWT_KEY` uses escaped `\n` literals.
2. **Expose server-verified session identity in `src/routes/(workspace)/+layout.server.ts`**
   - Return `serverSession: auth && 'userId' in auth && auth.userId && 'sessionId' in auth && auth.sessionId ? { userId: auth.userId, sessionId: auth.sessionId } : null` alongside `workspaceHints`.
   - Note: `serverSession` is only trusted for read-only SSR display matching on the initial load; ClerkJS remains authoritative once loaded.
3. **Parallelize creator hydration in `src/convex/contracts/lib/directory.ts` (read `src/convex/_generated/ai/guidelines.md` first)**
   - In `readDirectory(...)` (`src/convex/contracts/lib/directory.ts:94-149`), add optional `companyName?: string` parameter (passed from `accounts.ts` `homeBootstrap` and `contracts.ts` `home`/`browse`, where `company` is already fetched!).
   - In `src/convex/accounts/lib/authorPresentation.ts`, let `sellerAuthorName` accept optional `companyName` so it skips redundant `ctx.db.get('company', companyId)` when profile has no name/email.
   - Inside `resolveCreator` (`src/convex/contracts/lib/directory.ts:121-127`), run `sellerAuthorName(...)` and `profile?.avatarId ? ctx.storage.getUrl(profile.avatarId) : null` with `Promise.all` instead of sequentially awaiting one after the other.
4. **Network & font preload fixes in `src/routes/+layout.svelte`**
   - Add `<link rel="preconnect" href={env.PUBLIC_CONVEX_URL} crossorigin="anonymous" />` whenever `env.PUBLIC_CONVEX_URL` is configured (matches the Clerk preconnect in `src/lib/auth/clerk-script.ts:18` and starts Convex DNS+TCP+TLS during HTML parse).
   - Conditionally preload `Newsreader` (`editorialFont`) **only** when `route.document || route.presentation === 'buyer-document'`, and preload `Inter Variable` (`@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url` — verify exact filename in `node_modules/@fontsource-variable/inter/files/`) on workspace routes so card titles don't suffer late font discovery/swap.

---

### Phase 2 — Unlock `StartupDataProvider` & Fix Cold-Start Pre-Subscription Races

1. **Expose glitch-free initial-transport state on `AccountLifecycle` (`src/lib/auth/account-lifecycle.svelte.ts` & `src/lib/workspace/viewer-session.svelte.ts`)**
   - Currently `transportGeneration` starts at `0` (before `clerk.isLoaded`), increments to `1` on the first `identity(...)` call, and increments to `2+` on `retryAuth()` or session replacement.
   - Previously `StartupDataProvider` captured `generation` inside an `$effect`, which meant a 1-tick mismatch window when `transportGeneration` moved `0 → 1` and `generation` was still `undefined`.
   - Add `readonly initialTransport: boolean` (or track `initialSessionId` synchronously inside `AccountLifecycle`):
     - Starts `true` while `phase === 'loading'` (before Clerk loads).
     - Stays `true` for the **first** non-null `identity(sessionId, userId, true)` call.
     - Becomes `false` permanently on `retryAuth()`, on a second `identity(...)` change (account switch), or on `end(...)` / sign-out.
2. **Update `src/lib/data/StartupDataProvider.svelte`**
   - Read `serverSession = untrack(() => page.data.serverSession ?? null)` (only for the initial SSR load; reset when `page.data.startup` changes).
   - Compute `current()` as:
     - Must have `data !== null`, `session.initialTransport`, `!session.closing`, `readiness.status !== 'error'`, `session.phase !== 'authentication-error'`, and `!accountContext?.rejected`.
     - **If `clerk.isLoaded`:** require `data.sessionId === clerk.session?.id && data.userId === clerk.user?.id` (strict live Clerk verification — immediately drops to `null` if Clerk says signed-out or mismatched!).
     - **If `!clerk.isLoaded`:** require `serverSession !== null && data.sessionId === serverSession.sessionId && data.userId === serverSession.userId` (allows early read-only display as soon as the SSR stream resolves!).
   - Export a helper or derived `canPreviewContracts(startup: StartupData | null)` checking:
     - `startup?.viewer && !startup.viewer.needsInitialization && startup.viewer.membership && startup.viewer.company && !startup.viewer.company.deletion && startup.home`
     - Scope witness match: `startup.home.scope.profileId === startup.viewer.profile.id && startup.home.scope.membershipId === startup.viewer.membership.id && startup.home.scope.companyId === startup.viewer.company.id`.
   - **Important:** Do **not** remove `if (!auth.isAuthenticated) return undefined;` from `AccountGate.svelte`! `AccountGate` still governs full live account admission (`RequireAccount`) for mutations, `/onboarding`, `/invitation`, and all non-`/contracts` routes. Only `/contracts`'s read-only display lane reads `startup` before `auth.isAuthenticated`.
3. **Fix `StartupPreparation.warm()` race in `src/lib/auth/AccountSession.svelte`**
   - Line 145 currently has `else if (workspaceRoute && !AuthenticatedAccount) preparation.warm();`.
   - If the local `AuthenticatedAccount` chunk finishes loading before external ClerkJS (the common warm-cache case), `preparation.warm()` never runs while waiting on Clerk!
   - Change condition to `else if (workspaceRoute && !session.preparedSessionId) preparation.warm();` so the Convex client always begins warming while ClerkJS downloads and initializes.
4. **Fix `/login` → `/contracts` pre-subscription miss in `src/lib/auth/SessionScope.svelte`**
   - Line 29 captures `const initialStartupPath = untrack(() => page.url.pathname);`. During login, `SessionScope` mounts while `page.url.pathname` is still `'/login'`, so `registerStartupRouteReads(client, '/login')` misses `api.contracts.contracts.home`!
   - Pass/read the active destination path (e.g., if `page.url.pathname === '/login'` or `navigating.to`, resolve `navigating.to?.url.pathname ?? localReturn(page.url.searchParams.get('returnTo'))`) so `registerStartupRouteReads` pre-subscribes to `api.contracts.contracts.home` during login handoff as well.

---

### Phase 3 — Single Persistent Workspace Header & Live Bridge (Zero Teardown)

1. **Create `src/lib/auth/workspace-live-bridge.svelte.ts`**
   - Defines `WorkspaceLive`: the reactive live workspace handle published by `WorkspaceScope` / `WorkspaceShell`:
     ```ts
     export interface WorkspaceLive {
       readonly client: ConvexClient;
       readonly viewer: () => Viewer;
       readonly lists: WorkspaceLists;
       readonly editors: ContractEditors;
       readonly feedback: WorkspaceFeedback;
       readonly destinations: WorkspaceDestinations;
       readonly companySetup: ReturnType<typeof setCompanySetup>;
       readonly headerNotice?: Snippet;
       readonly headerStatus?: Snippet;
       readonly accountMenu?: Snippet;
       readonly onWarmTemplate: () => void;
     }
     ```
   - Exposes `setWorkspaceLiveBridge()` / `useWorkspaceLiveBridge()` with a reactive `$state.raw<WorkspaceLive | undefined>()` slot (`bridge.live`) plus `set(live)` / `clear(live)` (identity-checked clear so an outgoing keyed workspace never clears a replacement!).
2. **Hoist Convex-free chrome owners into `src/routes/(workspace)/+layout.svelte`**
   - Mount `InteractionController` (`setInteractionController` + `onMount(() => interactions.mount())`), `BuyerLinkCopyFeedback` (`setBuyerLinkCopyFeedback` + `onDestroy`), and `HeaderContent` (`setHeaderContent`) once at the `(workspace)/+layout.svelte` level instead of inside `WorkspaceShell.svelte`.
   - Render **ONE persistent `<AppHeaderLayout>`** inside `<WorkspaceFrame>` (hidden only when `live` is attached and `!live.viewer().membership` / redirecting to `/onboarding`, or keep existing screen-layout redirect behavior):
     - Header props derive seamlessly from `bridge.live?.viewer()` → `earlyStartup?.viewer` → `hints`:
       - `role`, `permissions`, `templateReady`, `profile`
       - `loading={!bridge.live}` (or allow clicking nav links once `earlyStartup` is present while keeping `<AccountMenu>` slot upgraded when `bridge.live` attaches!)
       - Measures `--app-header-height` via `ResizeObserver` once on mount (previously only inside `AppHeader.svelte`, which meant the skeleton header didn't measure dynamic notice bars!).
       - Renders `bridge.live.accountMenu`, `bridge.live.headerNotice`, `bridge.live.headerStatus` (plus `BuyerLinkCopyFeedback` toast even during preview if the user copies an existing link!).
3. **Split `/contracts` mounting cleanly in `src/routes/(workspace)/+layout.svelte`**
   - Determine `const isContractsRoute = $derived(page.route.id === '/(workspace)/contracts');`.
   - Determine `const showContractsPage = $derived(isContractsRoute && (!bridge.live || (Boolean(bridge.live.viewer().membership && bridge.live.viewer().company) && !bridge.live.viewer().company.deletion)));`.
   - Render `{#if showContractsPage}{@render children()}{/if}` directly below the single persistent header — **outside** `<RequireAccount>`!
   - Render `<RequireAccount>` right below it:
     - Add a prop or `loading` snippet on `<RequireAccount>` for `(workspace)/+layout.svelte`:
       - On non-`/contracts` routes: renders `<WorkspaceSkeleton header={false} ...>` (because the single persistent header is already mounted above!) + recovery banner.
       - On `/contracts`: renders **only** the fixed bottom recovery/delay banner when `failure || session.delayed` (never replaces `<ContractsFrame>`!).
     - Inside `<RequireAccount><WorkspaceBoundary><WorkspaceScope><WorkspaceShell><Workspace>`:
       - `WorkspaceScope` + `WorkspaceShell` publish `bridge.live` on initialization and clear it on destroy (preserving the exact `${profile.id}:${membership.id}:${company.id}` `#key`!).
       - `WorkspaceShell` no longer renders a duplicate `<AppHeader>` (it passes its notice/status/`AccountMenu` snippets to `bridge` and still mounts `<CsmWidget>` after `presentation.canStart()`).
       - `Workspace` skips rendering `{@render children()}` when `page.route.id === '/(workspace)/contracts'` (avoiding double-mounting `ContractsFrame`), while still rendering `{@render children()}` for every other route AND keeping `DocumentHost`, `TemplateEditorHost`, `beforeNavigate`/`afterNavigate`, and deletion-hold handling active across the entire workspace!
   - **Check `AccountMenu` / `WorkspaceStatus` / `AppHeader.svelte`:** Reuse or fold `AppHeader.svelte` into the single persistent header component cleanly so there's zero duplicate header markup.
   - **Check `AccountLoading.svelte`:** Keep `<AccountLoading>` working identically for `LoadingHarness.svelte`, `/onboarding`, and `/invitation` (all pass `inline` or render outside `(workspace)/+layout.svelte`).

---

### Phase 4 — Unified Zero-Jank `ContractsFrame`, Card Geometry & Micro-Wins

1. **Merge `Contracts.svelte` into `ContractsFrame.svelte` and remove `ContractsOpeningResults.svelte`**
   - Currently `ContractsFrame` imports `ContractsOpeningResults`, `ContractCard`, `ContractGrid`, `CopyBuyerLink`, `LinkActivity`, and `home-page.ts`, while lazy-loading `Contracts.svelte` saves only **9.9 KB** and triggers a full teardown/remount of every `<ContractCard>` when `Contracts.svelte` resolves!
   - Consolidate into one clean `ContractsFrame.svelte` (keep `createVisibleContractWarming` dynamically imported on idle *after* `live` cards paint, so warming code stays off the critical path and `verify-loading-bundles` stays strictly clean!).
   - Delete `src/lib/components/workspace/ContractsOpeningResults.svelte` and `src/lib/components/workspace/contracts.ts` (and remove `loadContracts()` from `src/lib/auth/destination-code.ts`), then update `scripts/verify/verify-loading-bundles.mjs` so `Contracts` / `persistent Contracts frame` checks `ContractsFrame.svelte` and `contracts/+page.svelte` against the exact same `heavy` ban list.
2. **Drive `ContractsFrame.svelte` seamlessly across Pre-Startup → Early Preview → Live**
   - `const live = $derived(bridge?.live);`
   - `const early = $derived(canPreviewContracts(startupData()) ? startupData()! : null);`
   - `const activeViewer = $derived(live?.viewer() ?? (early?.viewer?.membership && early.viewer.company ? { ...early.viewer, membership: early.viewer.membership, company: early.viewer.company } : undefined));`
   - **Contracts list resolution:**
     - When `live` is present: use `live.lists.home` (falling back to `early?.home?.contracts` while `live.lists.home.data === undefined` and `!live.lists.home.rejected`!) and `createReadPaginatedQuery(() => live?.client, api.contracts.contracts.browse, ...)` for settled non-empty search or `expandedBrowse`.
     - When `live` is **not** yet present and `early?.home` exists: use `early.home.contracts` directly, filtered immediately by `matchingHomeRows(early.home.contracts.page, requestedQuery)`!
     - Never declare `empty` (`"No contracts found"`) from a non-empty search while `!live` or while `contracts.browse` is still loading!
     - If `early?.home.contracts.page.length === 0 && early.home.contracts.isDone && !requestedQuery`: can show `"No contracts yet"` immediately!
   - **CompanySetupPrompt:**
     - Render `<CompanySetupPrompt />` immediately when `live?.companySetup.progress` OR `early?.setup?.progress` is present!
     - Update `CompanySetupPrompt.svelte` to read `activeViewer` + `setupProgress` from `live ?? early`, keeping navigation links active immediately and disabling the `"Create link"` button until `live` is ready.
   - **Remove the artificial 2-frame `headingsPainted` hold:**
     - Remove `headingsPainted` / `afterStartupPaint` gating `showContent` in `ContractsFrame.svelte` — the heading is already rendered on frame 0 in the persistent frame, so cards should paint the very frame their data arrives!
   - **Add a ~130ms spinner delay in `ContractsResultsLayout.svelte`:**
     - Give the `<LoadingWheel>` container a CSS fade-in delay (e.g. `opacity-0 animate-[loading-wheel-in_150ms_ease-out_130ms_forwards]`) so when cards arrive fast (<130ms from stream or live cache), users **never see a spinner flash** — cards simply appear cleanly.
3. **Eliminate the `gridWidth = 0` → 4-card flash using pure CSS container queries (`ContractGrid.svelte`)**
   - Today `let gridWidth = $state(0)` causes `visibleLimit = 4 * 1 = 4` on frame 1 (even on route returns when all 24 cards are in RAM!).
   - Fix:
     - Add a `cappedRows` (or `limit={visibleRows}`) behavior where the initial 4-row cap (`visibleRows === 4` and not expanded) is enforced via pure CSS `@container` rules on the grid container (`[&>*:nth-child(n+5)]:hidden @[600px]:[&>*:nth-child(n+5)]:flex @[600px]:[&>*:nth-child(n+9)]:hidden @[900px]:[&>*:nth-child(n+9)]:flex @[900px]:[&>*:nth-child(n+13)]:hidden @[1200px]:[&>*:nth-child(n+13)]:flex @[1200px]:[&>*:nth-child(n+17)]:hidden @[1500px]:[&>*:nth-child(n+17)]:flex @[1500px]:[&>*:nth-child(n+21)]:hidden @[1800px]:[&>*:nth-child(n+21)]:flex`) — **zero JS `clientWidth` wait needed for frame-1 exact 4-row display!**
     - Keep `bind:clientWidth={gridWidth}` only to determine whether the `"Show more"` button is needed when `list.cards.length <= 24` (or default initial `gridWidth` from `typeof window !== 'undefined' ? window.innerWidth : 1200` as a fallback so `"Show more"` doesn't flash unnecessarily either).
     - Double-check Tailwind v4 container query selector generation with `npm run build` so every breakpoint (`600px`, `900px`, `1200px`, `1500px`, `1800px`) matches `ContractGrid.svelte:13` (`grid-cols-1 @[600px]:grid-cols-2 @[900px]:grid-cols-3 @[1200px]:grid-cols-4 @[1500px]:grid-cols-5 @[1800px]:grid-cols-6`).
4. **Stop card geometry morphing & reduce per-card mount cost (`ContractCard.svelte`, `CopyBuyerLink.svelte`, `LinkActivity.svelte`)**
   - **Show SSR `Unread` & `LinkActivity` immediately:** In `ContractCard.svelte`, treat fresh `homeBootstrap` cards as having current display metadata (`showMetadata = metadataCurrent || fromFreshStartup`) so `Unread` pills, `LinkActivity` buttons, and `pr-[76px]` vs `pr-[56px]` paint in their **final geometry on frame 1** with zero shift when live WS arrives!
   - **Instant copy for existing links during preview (`CopyBuyerLink.svelte`):**
     - If `typeof token === 'string'`, clicking Copy writes `${location.origin}${buyerPath(token)}` directly to `navigator.clipboard` and calls `feedback.show(false)` — works **even before ClerkJS/Convex WS finish!**
     - If `token` is `null`/`undefined` (creating a new link requires live Convex): disable the button while `!live` (same `size-6` slot, zero layout shift!).
     - Instantiate `BuyerLinkController` lazily on click (not eagerly for all 24 cards on mount!).
   - **Lazy `LinkActivity.svelte`:**
     - Render the trigger button immediately in its final slot (disabled while `!live`, zero shift!).
     - Move `useReadQuery(api.buyer.activity.recent, ...)` and `<FloatingSurface>` into a child component mounted **only** inside `{#if open && live}` — eliminates 24 eager query effects + 24 `FloatingSurface` instances on initial grid paint!
   - **Hoist `Intl.DateTimeFormat`:** Move `const dateFormatter = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' });` to a `<script module>` block in `ContractCard.svelte` instead of constructing 24 instances on mount.
5. **Defer non-critical workspace subscriptions (`WorkspaceScope.svelte`)**
   - Gate `api.accounts.accounts.uiPreferences` and `api.hubspot.connections.status` (when initially landing on `/contracts`) behind `presentation.canStart()` — or check every consumer (`WorkspaceShell` for `CsmWidget` collapsed state & `integrations.observe`, `NewContract`, `Integrations`) to ensure none break when those start after first cards paint. (Skip deferring `hubspotConnections.status` if hovering `New contract` immediately needs it — `uiPreferences` is completely safe to defer behind `presentation.canStart()` since `CsmWidget` already waits for `presentation.canStart()`!)
   - Also only attach `onbeforeunload={warnBeforeUnload}` in `WorkspaceScope.svelte:228` when `sessions.pending || authoring.pending || buyerAuthoring.pending` is true (preserves browser `bfcache`).

---

### Phase 5 — Cut Workspace Hydration Bloat Directly Slowing `/contracts`

From `.svelte-kit/loading-modules.json`, `(workspace)/+layout.svelte` currently ships **651.5 KB raw across 125 chunks** before `/contracts` can hydrate! Trim the biggest zero-risk offenders right now:

1. **Fix all 5 `phosphor-svelte` barrel imports (drops 2,998 modules / 19.2 KB immediately!)**
   Change barrel imports `from 'phosphor-svelte'` to deep imports `from 'phosphor-svelte/lib/...'` in:
   - `src/lib/integrations/components/IntegrationDetailsLayout.svelte:4` (`CaretRightIcon`)
   - `src/lib/integrations/components/IntegrationScreenshots.svelte:2` (`CaretLeftIcon`, `CaretRightIcon`)
   - `src/lib/integrations/components/IntegrationDetails.svelte:5` (`ArrowSquareOutIcon`)
   - `src/lib/document/components/tools/StructuralBoundaryControls.svelte:11` (`BookmarkSimple` → verify export name in `node_modules/phosphor-svelte/lib/`)
   - `src/lib/document/components/render/StructuralBoundaryAnchor.svelte:9` (`BookmarkSimple`)
2. **Stop `WorkspaceSkeleton.svelte` from statically importing every route's skeleton & parsing all 6 markdown guides**
   - Currently `WorkspaceSkeleton.svelte` statically imports `GuideArticleLayout` → `src/lib/guides/index.ts`, which runs `import.meta.glob('/src/lib/guides/content/**/*.md', { eager: true })` and **synchronously parses all 6 markdown files during `/contracts` startup** (`43.3 KB` + `29.2 KB` guide icons!).
   - Also statically imports `IntegrationDetailsLayout`, `IntegrationCatalogLayout`, `TemplateSetupBookingFrame`, `TemplateSetupLayout`, `DocumentSkeleton`, `UtilityRail`, `SettingsLayout`, `ContractSettingsLayout`, `TeamLayout`, `GuidesLayout`.
   - On `/contracts`, `WorkspaceSkeleton` is no longer even used for the Contracts body! Split `WorkspaceSkeleton.svelte` so non-common route skeletons (especially `GuideArticleLayout` / `src/lib/guides/index.ts`, `IntegrationDetailsLayout`, `TemplateSetupBookingFrame`, `DocumentSkeleton`) are either lazy-loaded per route or rendered via route-local skeletons, keeping the `(workspace)/+layout` static closure ultra-lean.
3. **Verify bundle reduction**
   - Run `npm run build && npm run verify:loading-bundles` and inspect `.svelte-kit/loading-modules.json` to confirm `(workspace)/+layout.svelte` chunk count & raw KB dropped substantially and zero `heavy` modules entered any restricted boundary.

---

## 5. Verification Plan & Affected Automated Tests

Per `AGENTS.md`: do **not** create new tests unless asked; maintain affected existing tests/fixtures without weakening guarantees; report which automated guarantees were checked and which remain manual browser verification.

### Existing tests to inspect and maintain

1. **`tests/components/home/home-snappiness.test.ts` & `tests/components/home/harnesses/HomeSnappinessHarness.svelte` & `tests/components/viewer/harnesses/SnappinessContext.svelte`**
   - Update harnesses to provide `WorkspaceLiveBridge` (and optionally test both early-preview and live states through existing assertions).
   - Update the assertions that specifically checked the removed 2-frame `headingsPainted` hold (`revealFirstVisit()`) and the removed `Contracts.svelte` deferred-module split — **while strictly keeping** every guarantee for:
     - Persistent `<SearchField>` DOM identity, value, and focus across transitions and retries,
     - Provisional local filtering via `matchingHomeRows` without false `"No contracts found"`,
     - Scoped startup card acceptance & mismatched-scope rejection,
     - Independent `New contract` enabling from real prerequisites,
     - Idle template warming & interaction pause/resume,
     - No duplicate empty `contracts.browse` reads.
2. **`tests/components/loading/loading-boundaries.test.ts` & `tests/ssr/loading.test.ts`**
   - `LoadingHarness.svelte` tests generic `<RequireAccount>` without `serverSession` in `page.data`; confirm all existing assertions continue passing unchanged.
   - Verify `tests/ssr/startup-streams.test.ts` continues passing (immediate non-blocking SSR HTML + 5s bounded `homeBootstrap` stream).
3. **`scripts/verify/verify-loading-bundles.mjs`**
   - Update the `'Contracts'` / `'persistent Contracts frame'` entry list if `Contracts.svelte` is merged into `ContractsFrame.svelte`, keeping every single `heavy` module ban intact.
4. **Commands to run before finishing**
   - `npm run test:perf` (mandatory per `AGENTS.md` when touching caching/scheduling)
   - `npm run verify` (runs `npm test`, `npm run test:perf`, `npm run build` including `svelte-check` + `check:tools`, and `npm run verify:loading-bundles`)
   - `npx tsc --noEmit -p src/convex/tsconfig.json` (if any file in `src/convex/` changed)

### Manual browser checks (leave for user; report as unverified)

- Cold hard reload on `/contracts` (throttled network / slow Clerk CDN): header + search input paint immediately; real contract cards + setup prompt appear as soon as the `homeBootstrap` stream finishes — **before** ClerkJS/WS settle; zero `<LoadingWheel>` flash when fast; zero DOM swap, avatar flicker, or focus loss when live WS attaches.
- Type in `<SearchField>` immediately on cold load before cards arrive, and keep typing across `startup` arrival and live WS upgrade: exact same cursor/focus, immediate local filtering, then authoritative live search.
- Click a contract card `<a href="/contracts/...">` during the early preview window (before WS connects) → navigates smoothly to the saved contract view.
- Click **Copy buyer link** on a card with an existing link during early preview → copies immediately with toast; verify cards without links and `LinkActivity` stay aligned and become active once WS connects with zero padding jump.
- Desktop (1440px+) & mobile (375px) cold load and return from `/contracts/[id]` → exact 4-row column layout on frame 1 (no 4-card pop-in).
- Multi-tab logout / account switch race & offline/blocked ClerkJS error → preview cards withdraw cleanly and Retry / Log out banner works.
- Deletion hold & onboarding redirect (companyless account) → never flashes contracts; redirects/holds cleanly.

---

## 6. Out-of-Scope Optional Follow-Ups (Do NOT Build in This Pass Unless Asked)

These pair directly with this architecture later for even faster card arrival:

1. **Zero-hop Clerk session token (`~100–250ms` faster `homeBootstrap`):** Customize Clerk's default `__session` JWT claims (`email`, `email_verified`, `name`, `aud`) + configure Convex `customJwt` in `src/convex/auth.config.ts` so `auth.getToken()` on the server returns the cookie JWT in 0ms with zero `POST api.accounts.clerk.com/v1/sessions/{id}/tokens/convex` hop (and the browser WS can also authenticate immediately without waiting for ClerkJS). Requires Clerk Dashboard configuration.
2. **Eliminate the `/` → `/contracts` 307 redirect (`src/routes/(workspace)/+page.server.ts`):** Serve the contracts route directly at `/` (or via SvelteKit `reroute`) to remove an entire extra network round-trip for root-URL visits.
3. **Synchronous session-fenced `localStorage` card display cache:** Persist the top 12–24 card summaries + `setupComplete` (~4 KB JSON, fenced to deployment + user + session + membership + company) so returning visits paint real cards in `<16ms` before even `homeBootstrap` finishes.
4. **Vercel region co-location & Fluid Compute:** Pin `@sveltejs/adapter-vercel` region in `svelte.config.js` to match the Convex deployment's AWS region to eliminate cross-continent SSR hops.
