# Client / SvelteKit Server / Convex Split — Refactor Plan

Created: November 29, 2026  
Status: **Planning only — not started. Do not implement until explicitly instructed by the user.**

---

## 1. Purpose & Context for Executing Agents

This plan addresses structural, security, runtime, and module-boundary issues found across the app's three-tier split:

1. **Browser (Client):** Svelte 5 SPA, `convex-svelte` / `ConvexClient`, interactive document composition/pagination/highlights/search, and immutable IndexedDB caches.
2. **SvelteKit Server (Vercel):** `src/hooks.server.ts`, `+layout.server.ts` / `+page.server.ts`, `src/lib/server/**`, and `src/routes/api/**`.
3. **Convex Backend:** Queries, mutations, actions (`'use node'` and default runtime), HTTP actions (`src/convex/http.ts`), and `_storage`.

### Required reading before making any edits
- `AGENTS.md` (no backwards-compatibility layers; start from the cleanest end state; no new/expanded tests unless explicitly asked; mandatory `npm run test:perf` / `npm run verify` when touching saving, scheduling, or caching).
- `src/convex/_generated/ai/guidelines.md` (mandatory before touching any file under `src/convex/`).
- `docs/local-first-architecture.md`, `docs/account-routes.md`, `docs/rendering-snappiness.md`, `docs/cookies-and-activity.md`.
- `docs/archive/work/contract-loading-combined-plan.md` (`P01–P38` live in the working tree: early Home cards, SSR streaming for Home/saved/template/buyer, `ImmutableContentStore`, `ImmutableStorage`, `dinu_content_v1` cookie manifests, and backend prose omission). Inspect current files on disk before editing so nothing conflicts with `P01–P38`.

---

## 2. Hard Constraints & Regression Prevention (CRITICAL)

### Primary product constraint: **Do NOT regress loading speed of contracts or contract cards**
The user explicitly requires that **loading contract cards (`/contracts`) and loading contracts (`/contracts/[id]`, `/template`, and buyer links `/[token]`) must not get slower—and should get faster where possible.**

Every phase must preserve these hot-path speed properties:

1. **Pre-Clerk Home card paint (`/contracts`):**
   - `src/routes/(workspace)/contracts/+page.server.ts` MUST continue streaming `api.accounts.accounts.homeBootstrap` unawaited so cards, header presentation, and setup progress render before ClerkJS loads.
   - `ContractsFrame` MUST remain outside `<RequireAccount recoveryOnly={home}>` in `src/routes/(workspace)/+layout.svelte` with stable keyed card/avatar DOM nodes and persistent search input across preview → live handoff.
2. **Cold-start SSR streaming + warm IndexedDB omission + non-serialized WS fallback:**
   - **Keep** SSR streaming (`routeBootstrap` / `routeContent`, `templateBootstrap` / `templateContent`, `buyerBootstrap` / `buyerContent`), `ImmutableContentStore` / `ImmutableStorage`, and `dinu_content_v1` prose omission. Do **not** delete SSR document streaming—it overlaps Convex DB reads with ClerkJS/JS boot on cold deep links and first-time buyer visits.
   - **Never serialize live WS fallback behind a slow 5 s SSR wait.** A stalled or failed SSR stream must never delay live WebSocket recovery.
3. **Zero ClerkJS on anonymous buyer visits:**
   - Anonymous visitors on `/[token=buyerCode]` MUST continue bypassing `withClerkHandler` in `src/hooks.server.ts` and never downloading ClerkJS (`src/lib/buyer/state/seller.svelte.ts`).
4. **Cooperative main-thread document rendering:**
   - Preserve the 8 ms `DocumentScheduler` (`src/lib/document/runtime/scheduler.ts`), `P30` prefix preparation, and canonical prose sharing in `ImmutableContentStore` (`P31`/`P32`).
5. **Loading bundle boundaries (`npm run verify:loading-bundles`):**
   - `scripts/verify/verify-loading-bundles.mjs` enforces that none of the 9 heavy modules (`/src/lib/document/runtime/workspace-factory.ts`, `profiler.ts`, `DocumentViewer.svelte`, `authoring-controller.svelte.ts`, `/node_modules/docx/`, `search-session.svelte.ts`, `DocumentSearchTools.svelte`, `UtilityPanel.svelte`, `DocumentSearchPanel.svelte`) or `AnonymousProvider.svelte` leak into the public account frame, workspace route loading frames, `Contracts` / `ContractsFrame`, creation admission, saved/help admission, or buyer contract entry. If files move in Phase 5, update checked roots without weakening any rule.

### Non-negotiable security & correctness invariants
- **Multi-tenant isolation & withdrawal:** Every SSR assist, live read, and IndexedDB scope must remain fenced by `userId`/`sessionId`/`profileId`/`membershipId`/`companyId`/deployment URL. `AccountContext` startup withdrawal must remain one-way (terminal).
- **Fail-closed buyer seller classification:** `BuyerCredential.kind === 'unknown'` (`src/lib/server/buyer/token.ts`) must continue returning `account-error` on SSR and HTTP `503` on `/api/buyer/*` rather than misclassifying a company member as an anonymous buyer.
- **Response headers:** All protected/buyer/entry routes retain `Cache-Control: private, no-store`; buyer and invitation routes retain `Referrer-Policy: no-referrer` (plus `X-Robots-Tag: noindex, nofollow` on buyer routes).
- **Convex rules:** Never read `Date.now()` inside a Convex `query`. Preserve `operationReceipts` idempotency and optimistic concurrency (`expectedStateRevision`, `expectedContentRevision`, `expectedGeneration`) on all mutations.

### Deliberately Excluded / Keep As-Is (Do NOT Churn)
- **DOCX upload path:** Direct Browser → Convex HTTP `POST /template-setup/upload` (`src/convex/templates/setup.ts:377-444`) → Convex Node parser (`src/convex/templates/sourceParser.ts`). Already bypasses Vercel's 4.5 MB cap with streaming SHA-256 deduplication. (Only normalize its `.convex.site` URL resolution in Phase 1.1.)
- **Buyer activity & discussion ingress:** SvelteKit `/api/buyer/activity` & `/api/buyer/discussions` → `X-Buyer-Ingest-Secret` Convex HTTP → `internal*` functions (`src/convex/http.ts:64-153`), with first-party `HttpOnly` `dinu_buyer` cookie (`src/lib/server/cookies.ts`).
- **HubSpot OAuth split:** Thin cookie/redirect SvelteKit shell (`src/routes/api/hubspot/{install,callback}/+server.ts`) + Convex state machine (`src/convex/hubspot/oAuth.ts`).
- **`api.buyer.activity.recent` (`src/convex/buyer/activity.ts:346-403`):** Intentionally avoids `Date.now()` in a reactive Convex `query`. Uses `by_contractId_and_visitId_and_expiresAt` ordered `desc` so unexpired rows always sort first, paired with daily `expire` cron and client display-clock filtering.
- **Isolated `BuyerSeller` auth client (`src/lib/buyer/state/seller.svelte.ts`):** Keeping optional authenticated `pageContext` on its own `ConvexClient` keeps anonymous visits free of auth state and prevents Clerk failures from breaking public buyer reads.
- **Client-triggered `api.accounts.accounts.completeSetup` (`src/lib/workspace/company-setup/company-setup.svelte.ts`, `src/convex/accounts/accounts.ts:232-243`):** Deliberately kept as lazy per-viewer evaluation. Because `membershipSetupState` is per-membership while checklist steps depend on company-level facts and role, eagerly stamping `setupCompletedAt` inside every company mutation would require multi-member write fan-out across every member's `membershipSetupState` (plus role switches) for negligible architectural gain.
- **Keeping editors/caches mounted in `WorkspaceScope.svelte`:** Deliberately excluded from splitting out of `(workspace)/+layout.svelte`. Moving `ContractEditors` / `TemplateSource` / `TemplateAuthoringSession` into child route layouts destroys them on navigation, breaking Settings detours during company deletion holds (`docs/account-routes.md:77-81`), the 4-entry visited-contract subscription LRU, and Home card demand-warming; dynamically importing them inside `(workspace)/+layout.svelte` still loads `ContractSnapshotCache` on Home right after paint and adds async service-registry complexity for minor gain on `/settings`, `/team`, and `/guides`.

---

## 3. Target End State

| Tier | Clean Responsibility | Must NOT Own |
|---|---|---|
| **Convex (Backend)** | Single source of truth for authz, RBAC, tenant isolation, domain validation, HubSpot eligible-deal pagination, **all** DOCX import **and** Word `.docx` export (both seller and buyer), avatar upload ingestion, and rate limiting | First-party `HttpOnly` cookies, edge GeoIP/UA headers, HTML rendering |
| **SvelteKit Server (Vercel)** | Coarse auth redirects (`hooks.server.ts`), security headers, first-party `HttpOnly` cookies (`dinu_buyer`, `hubspot_oauth`), uniform thin proxies for `/api/buyer/*` (activity, discussions, download) and `/api/hubspot/*`, unified `ServerReadOwner` HTTP transport, and non-blocking SSR streaming for cold-start speed | `docx` / `saxes` / `composeExport` execution, multi-query 15 MB download snapshot assembly, raw uncancelled `ConvexHttpClient` calls |
| **Browser (Client)** | Interactive document composition/pagination/highlights/search, **one** unified Convex subscription/retry layer, immutable IndexedDB cache + manifest hints, fast-pathed live/SSR server snapshot ingestion (keyed/budgeted by backend fingerprint/bytes rather than full main-thread re-serialization), and clean client-only module boundaries | Trust-boundary enforcement, client-side audience filtering, multi-roundtrip HubSpot deal pagination loops, `convex/values` validators or server-only export code |

---

## 4. Open Product Decisions (Confirm With User Before Coding These Specific Items)

1. **`api.accounts.memberships.setRole` RBAC policy (Phase 1.6):**
   - Currently `src/convex/accounts/memberships.ts:7-16` lets any member (`requireMembership`) patch their own `role` to `'admin' | 'rep'`, exposed in Settings (`src/lib/settings/settings-fields.ts:30-37`).
   - This nullifies the backend `rep` vs. `admin` RBAC boundary (an invited rep can self-promote to approve their own concessions, edit playbooks, remove admins, or uninstall HubSpot; owners can also demote themselves to `rep` while keeping `manageOwnership: true`).
   - **Confirm:** Lock role changes to `requirePermission(ctx, 'manageMembers')` + prevent owners from self-demoting without ownership transfer, OR keep self-switching intentionally?
2. **Raw SSR `<title>` on `/contracts/[id]` (Phase 3.1):**
   - Currently `src/routes/(workspace)/contracts/(document)/[id]/+page.server.ts:33` blocks the initial HTML response on `await metadata` (Clerk JWT mint + `api.contracts.contracts.routeBootstrap`) solely to put `Negotiate with {buyerName}` in raw unhydrated HTML `<title>` (`tests/ssr/contract-titles.test.ts`).
   - Streaming `routeBootstrap` unawaited flushes HTML immediately so ClerkJS, JS chunks, and Convex WS warm in parallel with the server Convex read, updating `<title>` from `"Negotiate a contract"` → `"Negotiate with {buyerName}"` when the stream resolves.
   - **Confirm:** OK to stream `routeBootstrap` and update `tests/ssr/contract-titles.test.ts`, OR must the buyer name appear in raw unhydrated HTML?

---

## 5. Phased Execution Plan

### Phase 1 — Close Trust-Boundary & Policy Leaks in Convex

#### 1.1 Enforce `_storage` ownership & image validation on avatars (+ standardize Convex HTTP origin)
- **Files:** `src/convex/accounts/avatars.ts`, `src/convex/http.ts`, `src/convex/platform/lib/uploadHttp.ts`, `src/convex/platform/storageOwnership.ts`, `src/routes/(workspace)/settings/+page.svelte`, `src/lib/templates/components/TemplateSetup.svelte:231-234`.
- **Current problem:** `api.accounts.avatars.commitAvatar` (`src/convex/accounts/avatars.ts:26-45`) checks only `file.size <= 2 MB` and client-supplied `file.contentType`. It never verifies that the caller uploaded `args.avatarId` or that `args.avatarId` is unowned (`fileOwned`), allowing attachment of another tenant's `_storage` ID and leaking a signed URL via `api.accounts.accounts.viewer`. Abandoned step-2 uploads also orphan blobs until the 24 h sweep. Separately, `TemplateSetup.svelte:233` derives `.convex.site` via `env.PUBLIC_CONVEX_URL!.replace('.convex.cloud', '.convex.site')` instead of using `env.PUBLIC_CONVEX_SITE_URL`.
- **Target end state:**
  - Replace the 3-step `generateUploadUrl` → browser POST → `commitAvatar` flow with a single authenticated Convex HTTP action `POST /avatars/upload` (+ `OPTIONS` preflight, mirroring `/template-setup/upload`): verify Bearer Clerk JWT + `requireAvatarTarget(company, membershipId)`, cap body at 2 MB while streaming, sniff magic bytes (JPEG, PNG, WebP, GIF, AVIF) to derive true MIME type rather than trusting client headers, store in `_storage`, and atomically patch profile/company & delete old unowned avatar (discarding the newly stored file if commit fails). Remove `api.accounts.avatars.generateUploadUrl` and `api.accounts.avatars.commitAvatar`.
  - Extract a tiny client helper (e.g., `convexSiteUrl()`) reading `env.PUBLIC_CONVEX_SITE_URL` (with clean fallback to `.replace('.convex.cloud', '.convex.site')` only if unset in dev) and use it in both `TemplateSetup.svelte` and `settings/+page.svelte`.
- **Regression traps:**
  - Check existing backend tests for avatars (`convex-test` supports `t.fetch('/avatars/upload', ...)` for `httpAction` routes—verify how `/template-setup/upload` is tested in `tests/backend/` and mirror that pattern).
  - Preserve CORS preflight (`src/convex/platform/lib/uploadHttp.ts`), `membershipId` fencing, and `editCompanyProfile` permission enforcement for company avatars.

#### 1.2 Filter `buyer`-audience items server-side on frozen contract reads
- **Files:** `src/convex/templates/templates.ts:461-549`, `src/convex/contracts/contracts.ts:188-205`, `src/convex/contracts/lib/startupValidators.ts`, `src/lib/contracts/state/editors.svelte.ts:378`, `src/lib/contracts/persisted-values.ts`, `src/lib/contracts/snapshot-cache.ts`, `src/lib/data/startup/saved.ts`, `src/lib/data/content-hint-codec.ts` / `SAVED_CONTENT_SCHEMA` owner.
- **Current problem:** `/template` gates `audience === 'buyer'` items behind `requirePermission(ctx, 'manageTemplate')` (`src/convex/playbook/items.ts:435-438`, `src/convex/templates/sources.ts:63-66`), yet `api.templates.templates.frozenContent` (`src/convex/templates/templates.ts:461-490`) and `api.contracts.contracts.routeContent` (`src/convex/contracts/contracts.ts:188-205`) check only `requireMembership` and call `reader.readItems()`, returning **both** `rep` and `buyer` items—which the contract editor immediately discards via `items.filter(isRepItem)` (`src/lib/contracts/state/editors.svelte.ts:378`).
- **Target end state:**
  - Add `readRepItems()` to `versionReader` in `src/convex/templates/templates.ts` (mirroring `readBuyerExplanations()` at line 541: `version.items.filter((ref) => ref.audience === 'rep')`) so `readSavedContentWire` neither reads buyer revisions from Convex DB nor sends them over the wire.
  - Reconcile `itemCount` cleanly across the saved projection: `version.items` already carries `ref.audience`, so derive `repItemCount` (`version.items.filter((ref) => ref.audience === 'rep').length`) consistently across `contracts.routeBootstrap`, `contracts.routeContent`, `templates.frozenContent`, `contentWire`, definition digests (`P38`), and `persisted-values.ts` (ensuring `items.length === repItemCount` holds everywhere without mutating stored `templateVersions` docs).
  - Bump the disposable saved IndexedDB schema version (`SAVED_CONTENT_SCHEMA`) so previously cached versions with mixed `rep`+`buyer` items are cleanly discarded on upgrade (no migration reader, per `P35` and `AGENTS.md`).
  - Remove redundant client-side `items.filter(isRepItem)` filtering in `editors.svelte.ts` (assert `item.audience === 'rep'` in untrusted IndexedDB validation instead).
- **Regression traps:**
  - Verify `snapshotBytes` / definition digest / `sameSavedReadIdentity` comparisons match identically between `routeBootstrap`, `routeContent`, and `frozenContent`.
  - Confirm buyer links (`src/convex/buyer/links.ts`) are untouched (they use `readBuyerExplanations()`).

#### 1.3 Enforce HubSpot rename lock in `api.contracts.contracts.rename`
- **Files:** `src/convex/contracts/contracts.ts:351-375`, `src/routes/(workspace)/contracts/[id]/settings/ContractSettings.svelte:63,183-216`.
- **Current problem:** `ContractSettings.svelte` disables manual renaming whenever HubSpot is installed, but `api.contracts.contracts.rename` only calls `requireContractWork` (which allows HubSpot-linked contracts with an available deal) and permits direct mutation calls to rename them.
- **Target end state:** Check `await installation(ctx, access.companyId)` inside `api.contracts.contracts.rename` and throw `ConvexError` matching the exact policy in `ContractSettings.svelte` (verify whether unlinked manual contracts while HubSpot is installed are blocked or allowed so client and server enforce the identical rule).

#### 1.4 Enforce collapsed `BreakGroup` boundary collisions on Convex
- **Files:** `src/lib/document/selection/model.ts:368-375`, `src/lib/playbook/source-picking.ts:83-108`, `src/lib/playbook/geometry-index.ts`, `src/lib/document/source/validation-codec.ts`, `src/convex/templates/authoringValidation.ts`, `src/convex/playbook/items.ts:105-138`.
- **Current problem:** The UI rejects two boundary rules on adjacent empty paragraphs that collapse into one visual `BreakGroup`, while Convex `PlaybookGeometryIndex` only checks exact `afterBlockKey` equality on `ValidationSourceFacts`.
- **Target end state:** Encode/derive empty-paragraph break-group membership in `ValidationSourceFacts` and enforce `shareBoundaryBreak` inside shared `PlaybookGeometryIndex` so browser and Convex enforce the exact same collision rule.
- **Regression traps:** Check `validation-codec.ts` and `authoringValidation.ts` binary chunk layout; if adding a flag bit to `ValidationSourceFacts`, verify how `templateSourceValidationChunks` are validated/rebuilt and confirm all backend/seed fixtures remain valid.

#### 1.5 Constant-time secret check for `X-Buyer-Ingest-Secret`
- **Files:** `src/convex/http.ts:64-115` (and new `/buyer/download` in Phase 2).
- **Target end state:** Extract a shared `matchesIngestSecret(provided: string | null, expected: string | undefined)` helper using constant-time byte comparison over equal-length SHA-256 digests, used by all secret-gated buyer HTTP routes.

#### 1.6 `api.accounts.memberships.setRole` (gated on Decision #1)
- **Files:** `src/convex/accounts/memberships.ts:7-16`, `src/routes/(workspace)/settings/+page.svelte:139`, `src/lib/settings/settings-fields.ts:30-37`.
- **Action:** Apply the RBAC policy confirmed by the user in Decision #1.

---

### Phase 2 — Consolidate All Word Export & Server HTTP Transport

#### 2.1 Move buyer `.docx` generation from Vercel into Convex Node
- **Files:**
  - `src/convex/exports/lib/wordGeneration.ts` (`'use node'`)
  - `src/convex/buyer/links.ts:540-582`
  - `src/convex/http.ts`
  - `src/convex/buyer/activityQuota.ts` (or `@convex-dev/rate-limiter` config)
  - `src/routes/api/buyer/[token]/download/+server.ts`
  - `src/lib/buyer/state/download.svelte.ts`
- **Current problem:** Seller exports run in Convex Node (`wordExportGeneration.ts`), while buyer exports run in Vercel Serverless (`api/buyer/[token]/download/+server.ts`). This duplicates the `docx` runtime into Vercel, ships up to 15 MB JSON snapshots (+ unused buyer explanations on fallback) across 2–4 WAN round-trips, and omits both `Origin` checks and rate limiting.
- **Target end state:**
  1. Replace public `api.buyer.links.downloadSnapshot` and `api.buyer.links.authorizeDownload` with internal queries inside Convex (ensuring any split fallback reads **blocks only**, never buyer explanations).
  2. Add `generateBuyerWordExport` (`'use node'` internalAction) in `src/convex/exports/lib/wordGeneration.ts` sharing `composeExport` + `generateWord`, re-verifying `displayIdentity` before returning `{ bytes: ArrayBuffer, filename: string }` (with explicit guard for Convex's 16 MB action return limit).
  3. Add `POST /buyer/download` in `src/convex/http.ts`: enforce `matchesIngestSecret`, enforce rate limiting via `@convex-dev/rate-limiter` (keyed by link token + optional `X-Buyer-Browser` / ephemeral bucket), call `internal.exports.lib.wordGeneration.generateBuyer`, and return the `.docx` stream with `Content-Type`, `Content-Disposition: attachment; filename*=UTF-8''...`, and `Cache-Control: private, no-store`.
  4. Shrink `src/routes/api/buyer/[token]/download/+server.ts` to a ~25-line streaming proxy: enforce `request.headers.get('origin') === url.origin`, validate `displayIdentity` (64 hex chars), forward to `${PUBLIC_CONVEX_SITE_URL}/buyer/download` with `X-Buyer-Ingest-Secret`, optional `X-Buyer-Browser`, and `request.signal` / timeout, and stream the response back.
- **Regression traps:** Preserve exact `409` conflict handling on stale `displayIdentity` (`BuyerDownload` UI depends on it), `429 Retry-After` handling, and confirm `docx` no longer appears in `.svelte-kit/output/server` chunks.

#### 2.2 Standardize all SvelteKit→Convex server calls on `ServerReadOwner`
- **Files:** `src/lib/server/workspace/request-reads.ts`, `src/routes/(entry)/invitation/+page.server.ts:22-41`, `src/routes/api/hubspot/install/+server.ts:15-21`, `src/routes/api/hubspot/callback/+server.ts:22-27`.
- **Target end state:** Extend `ServerReadOwner` cleanly to accept an optional deadline (default 5,000 ms; 15,000 ms for invitation preview and HubSpot OAuth external exchanges) and `.action(...)`, then migrate all raw `new ConvexHttpClient(...)` usages onto `ServerReadOwner` so every server call gets `request.signal` abort propagation, deadlines, and `cache: 'no-store'`.

#### 2.3 Align coarse server auth guards
- **Files:** `src/hooks.server.ts:41-50`, `src/routes/(onboarding)/+layout.server.ts`, `src/routes/(onboarding)/onboarding/+page.server.ts`, `src/routes/(workspace)/+layout.server.ts:10-16`.
- **Target end state:** Extend the unauthenticated cookie fast-redirect in `hooks.server.ts` to cover `/(onboarding)` alongside `/(workspace)`; enforce `!auth?.userId || !auth?.sessionId` consistently in both `(workspace)/+layout.server.ts` and `(onboarding)/+layout.server.ts`; remove redundant `(onboarding)/onboarding/+page.server.ts`.
- **Regression traps:** Preserve the `!callback`, `method === 'GET'`, and `sec-fetch-dest === 'document'` guards on fast-redirects.

#### 2.4 Audit & harden `src/lib/server/buyer/token.ts` Clerk token minting
- **Files:** `src/lib/server/buyer/token.ts:58-69`.
- **Current problem:** Manually `POST`s to `https://api.accounts.clerk.com/v1/sessions/${sessionId}/tokens/convex` with hardcoded `'Clerk-API-Version': '2026-05-12'` to get `AbortSignal` support outside `@clerk/backend`.
- **Target end state:** Check whether installed `@clerk/backend@^3.23.0` supports passing `AbortSignal` (or custom `fetch`) into `createClerkClient` / `sessions.getToken`; if so, switch to the SDK call and remove the hardcoded REST URL & API version pin. If not, isolate the version constant with a clear comment and fail-closed verification.

---

### Phase 3 — Make SSR Streaming + WebSocket Faster & Cleaner (Preserve All Fast Paths)

#### 3.1 Un-block SSR on `/contracts/[id]` (gated on Decision #2)
- **Files:** `src/routes/(workspace)/contracts/(document)/[id]/+page.server.ts`, `src/routes/+layout.svelte:29-44`, `src/lib/data/StartupDataProvider.svelte`, `src/lib/auth/SessionScope.svelte`, `tests/ssr/contract-titles.test.ts`.
- **Current problem:** `[id]/+page.server.ts:33` `await`s `metadata` before returning HTML, blocking `<head>` preconnect, ClerkJS download, JS chunks, and Convex WS warming by 300–2000 ms (and omits the `!env.PUBLIC_CONVEX_URL` guard present on `/contracts` and `/template`).
- **Target end state (if Decision #2 approves):** Return `routeBootstrap` and `routeContent` as unawaited streamed Promises (matching `contracts/+page.server.ts` and `template/+page.server.ts`), flush HTML immediately with `"Negotiate a contract"`, and update `<title>` reactively when `routeBootstrap` resolves. Attach rejection handling immediately so Node never sees unhandled rejections.

#### 3.2 Eliminate redundant cold/warm WS prose transfers WITHOUT serializing fallback behind SSR
- **Files:**
  - `src/lib/data/startup/route-reads.ts:83-119`
  - `src/lib/contracts/state/editors.svelte.ts:695-765`
  - `src/lib/playbook/state/template-source.svelte.ts:199-283`
  - `src/lib/buyer/state/contract.svelte.ts:409-458`
- **Current problems:**
  1. `startup-route-reads.ts:83-90` calls `client.onUpdate(api.templates.templates.frozenContent, { versionId })` **without `hints`**, missing cache-key sharing with `{ versionId, hints }` (`src/convex/templates/templates.ts:462`) and bypassing warm IndexedDB prose omission. Similarly, line 108 subscribes `api.templates.sources.authoringSource` eagerly even when local IndexedDB has a positive manifest hit.
  2. When SSR `routeContent` / `templateContent` / `buyerContent` has **already settled validly** by the time the client mounts (the normal case while ClerkJS boots), `editors.svelte.ts:708` / `template-source.svelte.ts` / `buyer/contract.svelte.ts` STILL unconditionally launch a duplicate full-content WS query (`loadFrozenVersion` / `authoringSource` / `templateContent`)—transferring multi-MB prose twice on cold loads.
- **Target end state:**
  1. **Fix `startup-route-reads.ts`:** Keep pre-subscribing lightweight metadata reads (`contracts.state`, `accounts.uiPreferences`, `playbookItems.currentStructure`, `contracts.home`, `profiles.colleagues`), and stop blindly pre-subscribing full-prose queries (`frozenContent`, `authoringSource`) without hints/manifest awareness.
  2. **Avoid double transfer WITHOUT adding serial tail latency:**
     - Local IndexedDB (250 ms bounded opportunity) still runs first / wins immediately on warm hits.
     - If an eligible SSR content stream has **already resolved validly** (and passes all identity/witness checks), accept it directly and **do not** start a redundant full-content WS query; rely on the live metadata subscription (`contracts.state`, `currentStructure` / viewer `templateSource`, `buyerLinks.currentState`) as the continuous live revocation/identity gate (withdrawing and fetching live if live metadata rejects or changes version/fingerprint/displayIdentity).
     - If the SSR stream is **still pending** when live recovery runs, keep racing live WS (or cancel the in-flight WS content query once SSR resolves validly and live metadata corroborates) so a slow/failed 5 s SSR stream **never** adds serial latency before WS starts!
- **Regression traps (CRITICAL):**
  - Never block or serialize WS fallback on an unsettled 5 s SSR promise (`editors.svelte.ts:707` invariant!).
  - Preserve every witness check (`sameSavedReadIdentity`, `sameTemplateReadIdentity`, `sameBuyerReadIdentity`) and live-rejection withdrawal guarantee.
  - Run `npm run test:perf` to verify all stream-race and withdrawal assertions.

#### 3.3 Unify client Convex read/subscription adapters & clean dead startup types
- **Files:** `src/lib/data/read-query.svelte.ts`, `src/lib/data/read-paginated-query.svelte.ts`, `src/lib/data/convex-read-retry.ts`, `src/lib/contracts/state/editors.svelte.ts:85-249`, `src/lib/playbook/state/template-authoring-session.svelte.ts:882-1036`, `src/lib/buyer/state/contract.svelte.ts:243-341`, `src/lib/contracts/components/RepWorkspace.svelte:117`, `src/lib/data/startup/data.ts:44-50`, `src/app.d.ts:10-22`.
- **Target end state:**
  - Extract one shared headless read-subscription primitive (usable from both Svelte components via `useReadQuery` and class controllers) owning the 15 s timeout, `waitForQueryEviction`, `holdRetryFeedback`, `releaseStartupRouteReads`, and `transportGeneration` fencing. Refactor `ContractMetadataRead`, `TemplateAuthoringSession.syncReads`, and `BuyerContract.observeLink` onto it.
  - Switch `RepWorkspace.svelte:117` from raw `useQuery(api.hubspot.quotes.latest, ...)` to `useReadQuery`.
  - Check whether `convex@^1.46.0` still reproduces the stale-error replay on unsubscribe/resubscribe; if fixed upstream, delete the private-internal `localQueryResult`/`addOnTransitionHandler` workaround in `convex-read-retry.ts`; if still needed, keep it strictly isolated there.
  - Delete unused `StartupHome` / `setStartupHome` / `useStartupHome` and declare all actual page-data keys (`workspaceIdentity`, `routeBootstrap`, `routeContent`, `resolvedRouteTitle`) in `src/app.d.ts`.

---

### Phase 4 — Move Client-Orchestrated Backend Workflows Into Convex

#### 4.1 Server-side HubSpot eligible-deal pagination
- **Files:** `src/convex/hubspot/deals.ts`, `src/lib/integrations/state/hubspot-deals.svelte.ts:103-241`, `src/lib/integrations/components/HubSpotDealPicker.svelte:63-189`.
- **Current problem:** Browser fetches a raw HubSpot page via `action(api.hubspot.deals.list)`, feeds `dealIds` into reactive `query(api.hubspot.deals.eligibility)`, blocks clicking until eligibility resolves, and loops on a 250 ms client timer (`seekingMore`) whenever a page contains only already-linked deals.
- **Target end state:** Inside `api.hubspot.deals.list` (Convex action), cross-check returned HubSpot deal IDs against `savedContracts` via an internal query and advance HubSpot cursor pages server-side (bounded to a safe max page count per call, e.g., 5 pages) until returning a page of eligible deals + `nextCursor`. Delete the 250 ms `seekingMore` client polling loop; rely on `hubspotDeals.commit` as the atomic final uniqueness fence (keep reactive `eligibility` only if live cross-tab disabling while the modal is open is desired, without blocking initial selection).
- **Regression traps:** Bound server-side page advancing so a workspace with hundreds of already-linked deals doesn't hit Convex action timeouts or HubSpot rate limits.

#### 4.2 Streamline contract preflight/flush/commit chains (respecting Convex mutation vs. action rules)
- **Files:** `src/lib/buyer/state/links.svelte.ts:48-118`, `src/lib/contracts/components/RepWorkspace.svelte:135-199`, `src/convex/hubspot/quoteActions.ts`, `src/convex/exports/lib/wordGeneration.ts`.
- **Current problem:**
  - Copying a buyer link can chain up to 4 sequential client round-trips (`contracts.state` → `contracts.save` → `contracts.state` → `buyerLinks.ensureLatest`).
  - Quote push and Word export serially run `api.hubspot.deals.check` from the client before calling Convex actions that already run in the action runtime.
- **Target end state:**
  - **Buyer link copy (`links.svelte.ts`):** Reuse the editor's already-live `stateRevision` / `buyerLink` metadata when clean instead of re-querying `contracts.state` before and after save.
  - **Actions (`hubspotQuoteActions.push`, `wordExport.generate`):** Move the live HubSpot deal health check inside the Convex action itself (returning structured block state if unavailable) to cut an extra client→Convex→HubSpot round-trip.
  - **Important Convex constraint on `approvals.*` (`src/lib/contracts/state/review-controller.svelte.ts`):** `approvals.decide`, `approvals.request`, and `approvals.complete` are Convex **mutations** and **cannot** call external HubSpot HTTP APIs directly. Do **not** wrap approval mutations in Convex actions just to move preflight—leave `approvals.*` as atomic mutations with their existing `requireContractWork` + `expectedStateRevision` + `expectedGeneration` fences.

---

### Phase 5 — Fix Module, Bundle & Main-Thread Boundaries *(Further Speeds Up Loads)*

#### 5.1 Enforce strict server/client module placement
- **Files:**
  - Move `src/lib/document/export/{content,html,numbering,quote-identity}.ts` → `src/lib/server/document/export/` (update imports in `src/convex/exports/lib/wordGeneration.ts`, `src/convex/hubspot/quoteActions.ts`, and tests). Keep `src/lib/document/export/download.ts` (browser `URL.createObjectURL` helper) in `src/lib/document/export/`.
  - Split `src/lib/contracts/changes.ts` into pure client-safe helpers/types (`src/lib/contracts/changes.ts` with zero `convex/values` imports) and Convex validators (`src/lib/contract/changes-validators.ts`, imported only by `src/convex/**`).
  - Delete duplicate `canonicalBytes` in `src/convex/templates/lib/sourceStorage.ts:12-20` and reuse `src/lib/document/canonical-json.ts`.
  - Remove redundant lazy indirection on `AccountContentScope.svelte` in `src/lib/auth/RequireAccount.svelte` if `convex-svelte` is statically imported by `WorkspaceScope`/`OnboardingFlow` anyway (verify whether signed-out `/invitation` still benefits from keeping it lazy—keep it only if `verify:loading-bundles` or entry-route bundle size actually benefits).
- **Regression traps:** Convex imports `../lib/server/...` cleanly via relative paths (`src/convex/tsconfig.json` uses `"moduleResolution": "Bundler"`), while SvelteKit enforces compile-time protection against browser imports of `$lib/server/*`. Verify `convex/values` no longer leaks into client chunks that `persisted-values.ts` was guarding.

#### 5.2 Fast-path certified server snapshots on the browser main thread (aligned with `P31`/`P32`)
- **Files:**
  - `src/lib/document/source/immutable-source.ts`
  - `src/lib/document/compose/compiled-document.ts`
  - `src/lib/document/source/validate-source.ts`
  - `src/lib/document/domain.ts`
  - `src/lib/contracts/snapshot-cache.ts` (and `ImmutableContentStore`)
  - `src/lib/contracts/state/editors.svelte.ts`
  - `src/lib/playbook/state/template-source.svelte.ts`
- **Current problem & `P31`/`P32` coupling:** Today, `immutableDocumentSource(blocks)` (`src/lib/document/source/immutable-source.ts:59-75`) recursively clones/freezes `blocks`, runs `validateStorageArrays(blocks)`, runs `canonicalJson(block)` + `TextEncoder.encode(block)` on **every block** to compute `source.identity` and `source.jsonBytes` (which `ImmutableContentStore` uses for canonical sharing and its 32 MiB memory budget), AND `CompiledDocument` (`src/lib/document/compose/compiled-document.ts:14`) then runs full `validateDocumentSource(blocks)` on top of that—even for freshly delivered, backend-certified Convex/SSR snapshots.
- **Target end state (clean, cohesive redesign of certified vs. untrusted intake):**
  - Keep **untrusted intake** (IndexedDB reads, raw/test inputs) running full `validTemplate` + `immutableDocumentSource` (deep plain-data freeze + `validateStorageArrays` + `canonicalJson` + UTF-8 bytes) + `validateDocumentSource`.
  - Add a **certified server-snapshot intake** for fresh responses from authenticated Convex / verified SSR envelopes:
    - Key canonical prose deduplication and `ImmutableContentStore` memory budgeting by the **backend-provided `templateSourceFingerprint` and stored source byte size** (already present on `savedReadIdentity` / `templateReadIdentity` / `buyerReadIdentity`!) instead of computing `canonicalJson(block)` + `TextEncoder.encode(block)` across every block on the critical first-paint path.
    - Build `SourceIndex` + `CompiledDocument` via a certified path (`buildSourceIndex` without re-running `validateStorageArrays` or per-block UTF-8 encoding).
    - Compute exact complete-record UTF-8 bytes only inside the deferred, post-paint IndexedDB persistence transaction (`P33` maintenance), never blocking initial document open.
- **Regression traps (CRITICAL):**
  - **Never** route IndexedDB reads through the certified intake path—IndexedDB is untrusted browser storage and MUST keep full structural/byte validation.
  - Preserve `ImmutableContentStore`'s 24-source / 24-version / 32 MiB memory eviction bounds, active lease protection, and cross-consumer canonical array identity (`saved` + `template` sharing the same frozen `blocks` array reference when `templateSourceFingerprint` matches).
  - Run `npm run test:perf` to verify every `P31`/`P32` compiler build-count, identity-reuse, and cache-budget assertion passes.

---

### Phase 6 — Fixtures, Documentation & Verification

1. **Maintain affected existing fixtures/assertions only** (per `AGENTS.md`: do not create new tests or expand the test suite unless explicitly asked; never weaken assertions merely to make failures pass).
2. **Update architecture docs** to stay in sync with actual ownership:
   - `docs/local-first-architecture.md`
   - `docs/account-routes.md`
   - `docs/cookies-and-activity.md`
   - `docs/rendering-snappiness.md`
3. **Run full verification gates:**
   - `npm run test:perf` (mandatory for saving/scheduling/caching changes)
   - `npm run verify` (`npm test`, `npm run test:perf`, `npm run build`, `npm run verify:loading-bundles`)
   - Report clearly which automated guarantees were verified and which manual/native checks remain unverified (e.g., live Vercel↔Convex cold-load latency, native multi-tab IndexedDB/Web Locks, opening exported `.docx` files in Microsoft Word).

---

## 6. Suggested Execution Order & Checkpoints

1. **Checkpoint A (Security & Runtime Consolidation):** Phase 1 + Phase 2 → `npm run verify`.
2. **Checkpoint B (Faster, Cleaner SSR + Unified Reads):** Phase 3 → `npm run test:perf` + `npm run verify`.
3. **Checkpoint C (Workflow, Module & Main-Thread Cleanup):** Phase 4 + Phase 5 + Phase 6 → `npm run test:perf` + `npm run verify`.
