# API Redesign Plan

> **Status:** Planned — **do not implement until explicitly instructed.**
> **Philosophy:** Start from the cleanest, simplest end state and work backwards. Do not preserve backwards compatibility or add compatibility shims. Preserve every runtime correctness, security, and performance invariant already proven in the codebase.

---

## 1. Context & Non-Negotiable Invariants

### What is already strong (preserve these)
- **Convex validator & query hygiene:** 100% of public non-HTTP Convex functions define both `args` and `returns` validators. There are zero `.collect()` calls, zero DB `.filter()` scans, zero `Date.now()` reads inside reactive queries, zero `ctx.scheduler` calls targeting `api.*`, and typed `env` is read from `src/convex/_generated/server`.
- **Auth & tenant isolation foundations:** Identity always comes from `ctx.auth.getUserIdentity()` (`tokenIdentifier`), enforcing verified email and deletion/hold checks (`src/convex/accounts/lib/auth.ts`). Company-scoped mutations pass `membershipId` as a stale-tab / company-switch fence (`requireMembership(ctx, membershipId)` verifies `membership.profileId === profile._id`).
- **Idempotency & optimistic concurrency:** Critical writes use durable `operationId` receipts and revision/generation/epoch checks.
- **SSR witness-verified streaming (`docs/rendering-snappiness.md` P15–P21, P38):** Fast SSR metadata/bootstrap queries settle separately from multi-MB streamed content queries, each independently re-authorized and matched by exact witness equality. **Never collapse bootstrap + content into a single blocking read or weaken witness matching.**
- **Optimistic home query key:** `src/lib/contracts/optimistic.ts` and `src/lib/data/startup/route-reads.ts` subscribe to and patch `api.contracts.contracts.home` with `{}` because paginated queries carry client-generated IDs. Keep a dedicated non-paginated first-page query with `{}`.
- **Loading bundle boundaries (`scripts/verify/verify-loading-bundles.mjs`):** Heavy document modules and `docx` must never enter public, loading, or buyer-entry browser chunks.

### Problems This Redesign Eliminates
1. **Over-fragmented, implementation-leaking public Convex surface:** 90 public functions across 29 flat files in `src/convex/`. Runtime splits (`'use node'`), historical refactors, and SSR bundles leak into top-level `api.*` namespaces (8 public HubSpot files, 4 public template files, 3 public invitation files, 7 overlapping public `buyerLinks` queries, UI preferences split across `accounts`, `profiles`, and `memberships`).
2. **Duplicated/unhardened HTTP & export transports:**
   - **Buyer Word export** runs on SvelteKit/Vercel (`POST /api/buyer/[token]/download`), making 2–4 sequential `ConvexHttpClient` queries (`downloadSnapshot` → fallback `currentState` + `templateContent` → fresh-client `authorizeDownload`), leaking internal read-budget fallback (`{ kind: 'too-large' }`) into public Convex queries, with no `Origin` check, no rate limit, and all errors swallowed into HTTP `409`.
   - **Template DOCX upload** (`POST /template-setup/upload`) uses `Access-Control-Allow-Origin: *`, passes `membershipId` and `filename` in URL query parameters, and has no rate limiting.
   - **HTTP edge rough edges:** `X-Buyer-Ingest-Secret` uses non-constant-time `!==` in `src/convex/http.ts`; `POST /api/buyer/discussions` overloads viewer bootstrap (`kind: 'viewer'`) and writes (`kind: 'write'`) into one endpoint; `GET /api/hubspot/callback` silently swallows all errors (`catch {}`); 3 empty directories remain under `src/routes/api/` (`avatar`, `buyer/name`, `contracts`).
3. **Inconsistent API conventions:**
   - **4 competing error/outcome styles:** plain-string `ConvexError`, structured `ConvexError({ code, message })`, `{ status }` unions, and `{ kind }` / `{ outcome }` / `null` returns — plus a raw `new Error('Invalid save operation')` thrown on bad client input in `src/convex/playbook/items.ts:161`.
   - **Stray `membershipId` inconsistencies:** Missing on `memberships.setRole` and `hubspotOAuth.start`, while present on one query (`hubspotDeals.eligibility`) even though all other 36 queries omit it.
   - **Naming drift:** Contract ID is `id` in most modules but `contractId` in `hubspotDeals.*` and `hubspotRecipients.request`; template version ID is `versionId` in `templates.frozenContent` vs `templateVersionId` in `buyerLinks.templateContent`; public DTOs mix raw `_id` / `_creationTime` with mapped `id` / `createdAt`.
   - **Duplicated `operationId` validation:** 3 different regexes/errors across `operationReceipts.ts`, `playbookItems.ts`, and `csmBookings.ts`.
4. **Uneven rate limiting:** `@convex-dev/rate-limiter` is missing on expensive/externally-backed public endpoints (`wordExport.generate`, buyer Word download, `invitationEmail.invite` [up to 50 emails/call], `templateSetup.upload` [10 MB + Node DOCX parse], `hubspotDeals.list`, `hubspotDeals.check`, `hubspotOAuth.start`).
5. **Concrete contract bug:** `contracts.batchState` (`src/convex/contracts/contracts.ts:262-272`) deduplicates `ids` via `[...new Set(ids)]` while returning an unkeyed positional `Array<liveContractMetadata | null>`, breaking index mapping on duplicate inputs.
6. **RBAC policy tension on `memberships.setRole`:** `docs/clerk-auth.md:141-158` explicitly specifies self-selectable `rep` / `admin` roles without approval, meaning every backend `admin` permission check is currently self-bypassable via `setRole({ role: 'admin' })`.

---

## 2. Explicit Product Decision Gate (Confirm Before Phase 1)

Confirm this single product-policy question before starting Phase 1:

- **Decision A — `setRole` / RBAC model:**
  - **Option A1 (Lock down RBAC — recommended if admin permissions are intended as real security):** Replace self-service `setRole` with admin-gated `company.setMemberRole({ membershipId, targetMembershipId, role })`. Prevent demoting the company owner, make `isOwner` strictly imply admin permissions in `permissionsForRole`, and update Settings/Team UI (`src/routes/(workspace)/settings/+page.svelte`, `src/lib/settings/SettingsRoleCard.svelte`, `src/routes/(workspace)/team/+page.svelte`) plus `docs/clerk-auth.md`.
  - **Option A2 (Keep documented self-service role switching):** Keep `account.setRole`, add required `membershipId` fencing (fixing the invariant in `docs/clerk-auth.md:160`), keep `isOwner` ownership-only as documented, and explicitly comment in `src/convex/accounts/lib/permissions.ts` that `role` is a self-selected workspace mode rather than an adversarial security boundary.

---

## 3. Target End-State Specification

### 3.1 Three-Layer Boundary Map

| Layer | Responsibility | Exact Surface |
| :--- | :--- | :--- |
| **Convex Domain RPC** (`api.<domain>.*`) | All live client queries, mutations, and actions | 12 domain namespaces (§3.2) |
| **Convex Startup RPC** (`api.startup.*`) | All SSR streaming bootstrap & content witness queries | `src/convex/startup.ts` (7 queries) |
| **Convex HTTP** (`src/convex/http.ts`) | External webhooks, streaming binary upload/download, secret-gated buyer ingress | `POST /clerk/webhook`, `POST /cal/webhook`, `POST+OPTIONS /template-setup/upload`, `POST+OPTIONS /buyer/download`, `POST /buyer/activity`, `POST /buyer/discussions` |
| **SvelteKit `/api/*`** | Only routes requiring first-party `HttpOnly` cookies, Vercel edge headers, or browser OAuth redirects | `POST /api/buyer/activity`, `POST /api/buyer/discussions/viewer`, `POST /api/buyer/discussions`, `POST /api/hubspot/install`, `GET /api/hubspot/callback` |

### 3.2 Exact Public-Facade vs Internal-Module File Map

**Core structural rule:** Public Convex files are **thin domain facades** (argument validation, auth/fencing, rate limiting, delegating to internal/helper modules). Heavy state machines, storage engines, cleanup jobs, and cron/scheduler targets stay in **internal-only files** (zero public `query`/`mutation`/`action` exports) so no file turns into a 2,000-line monolith and internal cron/worker structure remains clean.

#### Public Convex Modules (ONLY files that appear in `api.*`)

| Public File (`api.*`) | Runtime | Public Functions | Delegates To (Internal / Helper Modules) |
| :--- | :--- | :--- | :--- |
| `src/convex/account.ts` | V8 | `viewer`, `uiPreferences`, `setupHints`, `completeSetup`, `initialize`, `setName`, `setHelpHidden`, `setSupportWidgetCollapsed`, `setRole` *(Option A2 only)*, `deletionOptions` | `accountViews.ts`, `membershipSetupState.ts`, `membershipUiPreferences.ts`, `profileUiPreferences.ts`, `accountDeletionState.ts` |
| `src/convex/accounts/deletion.ts` | `'use node'` | `execute`, `cancelHold` | `internal.accountDeletionState.*` (renamed from current `accountDeletion.ts` V8 internals; delete `accountDeletionActions.ts`) |
| `src/convex/company.ts` | V8 | `create`, `setName`, `setApprovalEmail`, `colleagues`, `removeMember`, `transferOwnership`, `leave`, `setMemberRole` *(Option A1 only)*, `generateAvatarUploadUrl`, `commitAvatar` | `auth.ts`, `companyInvitationsInternal.ts`, `storageOwnership.ts` (delete `companies.ts`, `profiles.ts`, `memberships.ts`, `avatars.ts` once merged) |
| `src/convex/invitations.ts` | V8 *(drop `'use node'`)* | `list`, `inbox`, `send`, `accept`, `revoke`, `preview`, `resolve` | `invitationsInternal.ts` (`prepareDelivery`, `expire` — renamed from `companyInvitations.ts` internals; `send` uses `crypto.getRandomValues` + `@noble/hashes/sha2.js` + `deliverEmail`; delete `invitationEmail.ts`, `invitationLinks.ts`) |
| `src/convex/contracts/contracts.ts` | V8 | `home`, `browse`, `state`, `batchState`, `create`, `save`, `rename`, `remove` | `contractDirectory.ts`, `contractSaving.ts`, `contractState.ts`, `contractPolicy.ts`, `contractCleanup.ts` |
| `src/convex/contracts/approvals.ts` | V8 | `request`, `decide`, `complete` | `contractState.ts`, `emailDeliveries.ts`, `hubspotRecords.ts`, `buyerLinksInternal.ts` |
| `src/convex/discussions/discussions.ts` | V8 | `list`, `write`, `markSeen` | `discussionCommands.ts`, `discussionContext.ts`, `discussionService.ts` (`buyerViewer` and `buyerWrite` stay `internalQuery`/`internalMutation` in `discussionsInternal.ts` or in `discussions.ts`) |
| `src/convex/buyer.ts` | V8 | `pageContext`, `state`, `content`, `ensureLink`, `recentActivity` | `buyerLinksInternal.ts` (holds `capture`, `downloadSnapshot`, `authorizeDownload`, `resolveView`, `syncBuyerLink`, etc. — renamed from `buyerLinks.ts`) and `buyerActivity.ts` (internal-only `record`, `recordBatch`, `expire`) |
| `src/convex/templates/templates.ts` | V8 | `setupStatus`, `saveSetupIntake`, `structure`, `batchItems`, `saveItem`, `deleteItem`, `authoringSource`, `frozenContent` | `templateVersions.ts` (current `templates.ts` internals), `templateSourceStorage.ts`, `templateSetupInternal.ts` (current `templateSetup.ts` `httpAction` + internals), `playbookItemsInternal.ts` (current `playbookItems.ts` internals) |
| `src/convex/csm.ts` | V8 | `onboardingAvailability`, `availability`, `attempt`, `setupOpening`, `book`, `checkStatus`, `checkSetup`, `revisit` | `csmBookingsInternal.ts` (current `csmBookings.ts` webhook + internals) and `csmSetupAppointments.ts` (becomes internal-only) |
| `src/convex/hubspot/connection.ts` | V8 | `status`, `startOAuth`, `finishOAuth`, `uninstall`, `uninstallQuotes` | `hubspotConnectionsInternal.ts`, `hubspotOAuthInternal.ts`, `hubspotUninstallInternal.ts`, `hubspotQuotesInstallation.ts` (internal-only) |
| `src/convex/hubspot/deals.ts` | V8 | `list`, `eligibility`, `link`, `check`, `refreshBuyer`, `refreshBuyerPublic` | `hubspotDealsInternal.ts`, `hubspotRecipientsInternal.ts`, `hubspotApi.ts` |
| `src/convex/hubspot/quotes.ts` | V8 | `latest`, `push`, `check` | `hubspotQuotesInternal.ts`, `hubspotQuoteActionsInternal.ts` (internal `send` action) |
| `src/convex/exports/word.ts` | `'use node'` | `generate` (seller) | `wordExportGeneration.ts` (shared Node `generateWord` for both seller `generate` and internal `generateBuyerBytes` called by `POST /buyer/download`) |
| `src/convex/startup.ts` | V8 | `home`, `contractBootstrap`, `contractContent`, `templateBootstrap`, `templateContent`, `buyerBootstrap`, `buyerContent` | Shared read builders from `account.ts`, `contracts.ts`, `templates.ts`, `buyer.ts` |

> **Important Convex folder rule:** Never create both `src/convex/hubspot.ts` and `src/convex/hubspot/`. All public HubSpot modules live under `src/convex/hubspot/{connection,deals,quotes}.ts`. `tests/backend/**` already uses recursive `import.meta.glob('.../src/convex/**/*.*s')`, so nested folders work with `convex-test` automatically.
> **Internal paths & crons:** Whenever an internal file is renamed (`accountDeletion.ts` → `accountDeletionState.ts`, `companyInvitations.ts` → `invitationsInternal.ts`, etc.), update every `internal.*` reference in `src/convex/crons.ts`, `src/convex/http.ts`, `src/convex/platform/recovery.ts`, `scripts/ops/operator-types.ts`, `scripts/seed/reconcile-production-seed.mjs`, and `tests/`.

---

### 3.3 Uniform Contract Rules

#### 1. `membershipId` Fencing Rule (Exact — Including Validated Exceptions)
- **All standard company-scoped mutations and actions** require `membershipId: v.id('memberships')` and call `requireMembership(ctx, args.membershipId)` or `requirePermission(ctx, perm, args.membershipId)`.
  - Add `membershipId` to `account.setRole` (if Option A2) / `company.setMemberRole` (if Option A1).
  - Add `membershipId` to `hubspot.connection.startOAuth` (passed via hidden `<input name="membershipId">` from `src/lib/integrations/components/IntegrationDetails.svelte` into `POST /api/hubspot/install`).
- **Explicit, justified exemptions (do NOT break these):**
  - `hubspot.connection.finishOAuth`: Called from `GET /api/hubspot/callback` after HubSpot's browser redirect, which has no client-supplied `membershipId`. The server-stored `hubspotOAuthStates.membershipId` (written during `reserve`) **already enforces exact `membershipId` equality** in `claim` and `commit`.
  - `accountDeletion.execute`: Intentionally accepts `{ mode, companyId }` and resolves the caller via `membershipForProfile` instead of `requireMembership` because `requireMembership` calls `requireCompany`, which **throws while `company.deletion` is active**—using `requireMembership` would break `retryHold`. Keep the `companyId` + `mode` fence here and document why.
- **No public query takes `membershipId`:** Remove `membershipId` from `hubspot.deals.eligibility` (`src/lib/integrations/state/hubspot-deals.svelte.ts` already keys subscriptions by `owner` and passes `accountId`, `installedAt`, and `requestIdentity` to fence connection/company identity).

#### 2. Uniform Error Model (`src/convex/apiErrors.ts`)
- Define a small, finite `ApiErrorCode` union and helper `apiError(code: ApiErrorCode, message: string)`:
  - Auth/access: `UNAUTHENTICATED`, `ACCOUNT_DELETED`, `ACCOUNT_INITIALIZING`, `COMPANY_UNAVAILABLE`, `COMPANY_DELETION_PAUSED`, `ACCESS_CHANGED`, `FORBIDDEN`
  - Input/idempotency/limits: `VALIDATION_ERROR`, `OPERATION_INVALID`, `OPERATION_REUSE_MISMATCH`, `RATE_LIMITED`, `CAPACITY_EXCEEDED`
  - State/domain: `NOT_FOUND`, `CONFLICT`, `PRECONDITION_FAILED`, `PROVIDER_UNAVAILABLE`
  - Client-branched domain codes: `HUBSPOT_DEAL_ALREADY_LINKED`, `HUBSPOT_INSTALLATION_RETIRED`, `TEMPLATE_SAVE_REJECTED`, `DISCUSSION_IDENTITY_CHANGED`
- Every public-facing throw in `src/convex/` uses `apiError(code, message)` — **zero raw `new Error(...)` for client-facing validation** (fixes `playbookItems.saveTemplateItem:161`) and **zero plain-string `ConvexError('...')` throws**.
- Provide one shared client error parser (`src/lib/api-errors.ts` with `apiErrorCode(error)` and `apiErrorMessage(error, fallback)`) and replace the ad-hoc parsing duplicated across:
  - `src/lib/auth/account-errors.ts`
  - `src/lib/contracts/saved.ts`
  - `src/lib/contracts/work-policy.ts`
  - `src/lib/playbook/save-transport.ts`
  - `src/lib/contracts/components/RepWorkspace.svelte` (also replace its local `new ConvexError('...')` throws with `apiError` or plain UI errors)
  - `src/convex/http.ts` and `src/convex/platform/lib/uploadHttp.ts`
- *Blast-radius note:* There are ~276 `new ConvexError(...)` calls in `src/convex/`. Do this systematically by domain in Phase 4, keeping the human-readable `message` strings identical where existing tests assert on message text (and updating assertions that check raw `error.data === '...'` to `error.data.message` / `error.data.code`).

#### 3. Uniform Discriminated Union Tag (`status`)
Standardize public response unions to use `status` everywhere (eliminating `kind` / `outcome` drift on public endpoints):
- `startup.contractBootstrap`, `startup.buyerBootstrap`, `buyer.pageContext`, `buyer.state`, `contracts.state` → `{ status: 'current', ... } | { status: 'unavailable' } | { status: 'account-error' }`
- `templates.setupStatus` → `{ status: 'released' | 'waiting' | 'intake' | 'upload' | 'booking', ... }`
- `hubspot.deals.check` → `{ status: 'available' | 'unavailable' | 'indeterminate', generation?: number }`
- Retain `status` on `contracts.create`, `contracts.save`, `templates.saveItem`, `templates.deleteItem`, `approvals.complete`, `invitations.preview`, `invitations.resolve`.
- Document clearly in `apiErrors.ts`: **local-first sync/idempotent mutations** (`contracts.save`, `templates.saveItem`, `templates.deleteItem`) return `{ status: 'conflict' | 'deleted' | 'missing', ... }` because the client reconciles state inline; **imperative mutations** (`approvals.decide`, `contracts.rename`, etc.) throw `apiError('CONFLICT' | 'NOT_FOUND', ...)`.

#### 4. Uniform Argument & DTO Naming
- **Arguments:**
  - Contract ID is always `contractId` (replace `id` across `contracts.*`, `approvals.*`, `discussions.*`, `buyer.ensureLink`, `buyer.recentActivity`, `wordExport.generate`, `hubspot.quotes.latest`, `hubspot.quotes.push`, `startup.contractBootstrap`, `startup.contractContent`).
  - Template version ID is always `templateVersionId` (replace `versionId` on `templates.frozenContent`).
  - URL-param lookups (`contracts.state`, `startup.contractBootstrap`, `startup.contractContent`) take `v.string()` + `normalizeId` and return `{ status: 'unavailable' }` / `null`; all mutations and resolved reads take `v.id(...)`.
- **Keyed batch reads:**
  - Fix `contracts.batchState` to return `v.array(v.object({ id: v.string(), contract: v.union(liveContractMetadata, v.null()) }))` (matching `templates.batchItems`), updating `src/lib/contracts/snapshot-cache.ts:705`.
- **DTO field normalization (`_id` / `_creationTime` → `id` / `createdAt`):**
  - Normalize `contractCard`, `contractMetadata`, `liveContractMetadata` (`src/convex/contracts/lib/savedValidators.ts`), `currentStructureView` items, and `hydratedTemplateItem` (`src/convex/playbook/lib/validators.ts`).
  - Update shared domain model `RepInstructionRecord` in `src/lib/playbook/model.ts:29-33` (currently derives `_id` and `_creationTime` directly from `Doc<'playbookItems'>`) to use `id` and `createdAt` (mapped cleanly at the Convex DB boundary).
  - **Bump disposable IndexedDB cache schema versions** when changing cached DTO fields so stale persisted records are discarded cleanly on upgrade:
    - `src/lib/contracts/snapshot-storage.ts` (`SnapshotStorage`: bump schema `20` → `21`)
    - `src/lib/workspace/read-storage.ts` (line 206: bump schema `9` → `10`)
    - `src/lib/buyer/content-storage.ts` (`BuyerContentStorage`: bump schema `2` → `3`)
    - Update matching schema-version assertions in `docs/rendering-snappiness.md` and `tests/client/` / `tests/components/`.

#### 5. Single Shared `operationId` Validator
- Use `validateOperationId` in `src/convex/platform/operationReceipts.ts` across all idempotent mutations (`contracts`, `approvals`, `buyer.ensureLink`, `discussions`, `templates.saveItem`, `csm.book`, `hubspot.deals.link`, `hubspot.quotes.push`, `wordExport.generate`), throwing `apiError('OPERATION_INVALID', 'Invalid operation identity.')`.

#### 6. Complete Rate Limiting (`src/convex/rateLimits.ts`)
Centralize `@convex-dev/rate-limiter` definitions and add missing guards to:
- `wordExportSeller` (per `membershipId`, e.g. 10/min, burst 5) — checked inside `contractExports.prepare` / `wordExport.generate`
- `wordExportBuyer` (per buyer `token`, e.g. 10/min, burst 4) — checked inside `POST /buyer/download` before invoking Node DOCX generation
- `invitationsSend` (per `companyId`, e.g. 60 emails/hour, consuming `emails.length` tokens) — checked inside `invitations.send`
- `templateUpload` (per `companyId`, e.g. 10/10min, burst 3) — checked inside `templateSetupInternal.authorize` **before** reading/hashing/storing the 10 MB body
- `hubspotDealRead` (per `companyId`, e.g. 60/min, burst 20) — checked inside `hubspot.deals.list` & `hubspot.deals.check`
- `hubspotOAuthStart` (per `companyId`, e.g. 10/10min, burst 5) — checked inside `hubspot.connection.startOAuth`

---

### 3.4 HTTP Edge & Buyer Download Redesign

1. **Unified Buyer Word Download via Convex HTTP Streaming (`POST /buyer/download`):**
   - **Why Convex HTTP instead of `client.action()` returning `v.bytes()`:** Returning multi-MB `v.bytes()` over the Convex realtime WebSocket incurs ~33% base64 JSON bloat, blocks/stalls the live WebSocket, and loses native `AbortSignal` cancellation used by `BuyerDownload`.
   - **Exact flow:**
     1. Register `POST /buyer/download` and `OPTIONS /buyer/download` in `src/convex/http.ts`.
     2. Validate `Origin` via shared `httpCors(request)` helper (see #2 below).
     3. Parse bounded JSON body `{ token: string, displayIdentity: string }` (strict 64-hex check, max 512 bytes) — never put `token` in a URL query string.
     4. Enforce `wordExportBuyer` rate limit (return `429` with `Retry-After` if exceeded).
     5. Call Node `internalAction` `internal.exports.lib.wordGeneration.generateBuyerBytes({ token, displayIdentity })`:
        - Reads via `internal.buyerLinksInternal.downloadSnapshot` (with internal fallback to `currentState` + `templateContent` if `too-large`).
        - Generates `.docx` via shared `generateWord(...)` from `src/lib/server/docx/word.ts`.
        - Re-verifies via fresh-transaction `internal.buyerLinksInternal.authorizeDownload({ token, displayIdentity })` **after** generation (preserving the exact post-generation revocation guarantee!).
        - Returns `{ bytes: ArrayBuffer, filename: string }` internally to the `httpAction`.
     6. Stream raw `bytes` back from the `httpAction` with `Content-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `Content-Disposition: attachment; filename*=UTF-8''...`, `Access-Control-Expose-Headers: Content-Disposition`, and `Cache-Control: private, no-store`.
     7. Return accurate HTTP status codes: `400` (bad body), `403` (disallowed origin), `409` (contract changed / link unavailable), `429` (rate limited), `503` (transient failure).
   - Update `src/lib/buyer/state/download.svelte.ts` to `fetch` `${convexSiteUrl}/buyer/download` with `signal: attempt.signal` (preserving full `AbortSignal` cancellation).
   - Delete `src/routes/api/buyer/[token]/download/+server.ts`.
   - Keep `downloadSnapshot` and `authorizeDownload` strictly `internalQuery` (removing them from public `api.*`).

2. **Shared CORS Helper (`src/convex/httpCors.ts`, replacing `uploadHttp.ts` wildcard):**
   - Resolve allowed origin(s) from `env.APP_URL` (parse `.origin`) plus optional comma-separated `env.CORS_ALLOWED_ORIGINS` (declared in `src/convex/convex.config.ts`) so local dev (`http://localhost:5173`) and Vercel preview origins work cleanly without falling back to `Access-Control-Allow-Origin: *`.
   - Always emit `Vary: Origin` and reflect only an explicitly matched origin. Reject unmatched browser origins with `403`.

3. **Harden `/template-setup/upload`:**
   - Move `membershipId` and `filename` out of URL query parameters into headers `X-Membership-Id` and `X-Filename` (`encodeURIComponent(file.name)`), updating `Access-Control-Allow-Headers` and `src/lib/templates/components/TemplateSetup.svelte:231-245`.
   - Use shared `httpCors(request)` and enforce `templateUpload` rate limit inside `authorize`.

4. **Constant-Time Secret Check (`src/convex/http.ts`):**
   - Add `timingSafeEqualString(a: string, b: string)` using SHA-256 digests (`@noble/hashes/sha2.js`) XORed across all 32 bytes (leaks neither content nor length) and apply it to `X-Buyer-Ingest-Secret` in `/buyer/activity` and `/buyer/discussions`.

5. **Split `/api/buyer/discussions` Viewer vs Write (Keeping Token Out of URLs):**
   - Add `src/routes/api/buyer/discussions/viewer/+server.ts` (`POST`, body `{ token }`, reads/ensures `HttpOnly` buyer cookie, returns viewer identity).
   - Restrict `src/routes/api/buyer/discussions/+server.ts` (`POST`) exclusively to writes (`{ token, operationId, command }`, requires existing buyer cookie).
   - **Never use `GET ?token=...`** so bearer buyer tokens never enter URL logs or browser history.
   - Update `src/lib/discussions/state/session.svelte.ts` (`fetch('/api/buyer/discussions/viewer', ...)` vs `fetch('/api/buyer/discussions', ...)`).

6. **Observability on `/api/hubspot/callback`:**
   - In `src/routes/api/hubspot/callback/+server.ts`, log a structured non-sensitive failure line (`purpose`, error code/stage only—never `code`, `state`, or tokens) inside `catch`.

7. **Audit `src/lib/server/buyer/token.ts` Clerk token call:**
   - Verify whether `@clerk/backend` `3.23+` supports passing an `AbortSignal` to `clerk.sessions.getToken(sessionId, 'convex')`. If yes, replace the raw `fetch('https://api.accounts.clerk.com/v1/sessions/...')`; if no, extract `CLERK_API_VERSION` to a documented top-level constant explaining the `AbortSignal` constraint.

8. **Remove empty leftover directories:** `src/routes/api/avatar`, `src/routes/api/buyer/name`, `src/routes/api/contracts`.

---

## 4. Phased Execution Plan

Run `npx convex codegen` after every Convex structural change and `npm run check` at the end of every phase.

### Phase 1 — Shared Primitives, RBAC Decision, Fencing & Rate Limits
1. Create `src/convex/apiErrors.ts`, `src/convex/rateLimits.ts`, and `src/lib/api-errors.ts`.
2. Unify `validateOperationId` across `operationReceipts.ts`, `playbookItems.ts`, and `csmBookings.ts`.
3. Apply **Decision A** on `setRole` (and add `membershipId` fencing).
4. Add `membershipId` to `hubspotOAuth.start` (plus hidden form field in `IntegrationDetails.svelte` and parsing in `POST /api/hubspot/install`). Remove `membershipId` from `hubspotDeals.eligibility` and `src/lib/integrations/state/hubspot-deals.svelte.ts`. Keep documented exemptions on `hubspotOAuth.finish` and `accountDeletion.execute`.
5. Fix `contracts.batchState` to return `{ id, contract }[]` and update `src/lib/contracts/snapshot-cache.ts`.
6. Fix `playbookItems.saveTemplateItem:161` to throw `apiError('OPERATION_INVALID', ...)`.
7. Reconcile `templateSources.authoringSource` vs `routeContent` authorization rules explicitly.
8. Wire `@convex-dev/rate-limiter` checks into `invitationEmail.invite`, `wordExport.generate`, `templateSetup.authorize`, `hubspotDeals.list`, `hubspotDeals.check`, and `hubspotOAuth.start`.

### Phase 2 — Unified Buyer Word Export & HTTP Edge Hardening
1. Create `src/convex/httpCors.ts` (and add optional `CORS_ALLOWED_ORIGINS` to `src/convex/convex.config.ts`).
2. Convert `buyerLinks.downloadSnapshot` and `buyerLinks.authorizeDownload` to `internalQuery`.
3. Add `generateBuyerBytes` internal Node action to `src/convex/exports/lib/wordGeneration.ts` and register `POST` + `OPTIONS /buyer/download` in `src/convex/http.ts` with `wordExportBuyer` rate limiting and `httpCors`.
4. Update `src/lib/buyer/state/download.svelte.ts` to call `${convexSiteUrl}/buyer/download` and delete `src/routes/api/buyer/[token]/download/+server.ts`.
5. Update `tests/backend/exports/buyer-download.test.ts` to test the Convex HTTP `/buyer/download` flow (preserving all displayIdentity, revocation, large-doc fallback, and rate-limit assertions).
6. Harden `/template-setup/upload` (shared `httpCors`, header-based `X-Membership-Id` & `X-Filename`, update `TemplateSetup.svelte`), add constant-time `X-Buyer-Ingest-Secret` check in `src/convex/http.ts`, split `/api/buyer/discussions/viewer` vs `/api/buyer/discussions`, add non-sensitive failure logging to `/api/hubspot/callback`, audit `src/lib/server/buyer/token.ts`, and remove empty `src/routes/api/{avatar,buyer/name,contracts}` directories.

### Phase 3 — Namespace Consolidation & `api.startup.*` Extraction
Execute domain-by-domain, running `npx convex codegen` and updating all callers in `src/lib/`, `src/routes/`, `scripts/`, and `tests/` in lockstep:
1. **Extract `src/convex/startup.ts` (`api.startup.*`):** Move `home`, `contractBootstrap`, `contractContent`, `templateBootstrap`, `templateContent`, `buyerBootstrap`, `buyerContent`. Update SSR loaders (`src/routes/**/+*.server.ts`), startup types (`src/lib/auth/*startup*.ts`, `src/lib/buyer/startup.ts`), and literal path mocks in `tests/ssr/contract-titles.test.ts`, `tests/ssr/startup-streams.test.ts`, and `tests/backend/accounts/startup.test.ts`.
2. **Consolidate `src/convex/invitations.ts`:** Drop `'use node'` from `send` (Web Crypto + `@noble/hashes/sha2.js`), merge public exports from `companyInvitations`, `invitationEmail`, `invitationLinks`, keep `prepareDelivery`/`expire` in `invitationsInternal.ts`.
3. **Consolidate `src/convex/hubspot/{connection,deals,quotes}.ts`:** Move public exports from the 8 HubSpot files into the 3 folder facades; keep internal workers/state in internal-only modules.
4. **Consolidate `src/convex/csm.ts`:** Expose all 8 public CSM functions; move `csmBookings` webhook + internals to `csmBookingsInternal.ts` and make `csmSetupAppointments.ts` internal-only.
5. **Consolidate `src/convex/templates/templates.ts`:** Expose all 8 public template/setup/playbook functions; move internals into `templateVersions.ts`, `templateSetupInternal.ts`, `playbookItemsInternal.ts`. Update `scripts/seed/reconcile-production-seed.mjs`.
6. **Consolidate `src/convex/buyer.ts`:** Expose `pageContext`, `state`, `content`, `ensureLink`, `recentActivity`; keep `buyerLinksInternal.ts` and `buyerActivity.ts` internal-only.
7. **Consolidate `src/convex/account.ts`, `src/convex/accounts/deletion.ts`, `src/convex/company.ts`:** Move internal V8 deletion functions into `accountDeletionState.ts`, make `accountDeletion.ts` `'use node'` (`execute`, `cancelHold`), merge `accounts`/`profiles`/`memberships` into `account.ts`, and merge `companies`/`avatars`/`profiles.colleagues` into `company.ts`.
8. Update `src/convex/crons.ts`, `src/convex/http.ts`, `src/convex/platform/recovery.ts`, and `scripts/ops/operator-types.ts` for any renamed internal modules.

### Phase 4 — Uniform Errors, `status` Discriminants, Arg Names & DTO Normalization
1. Migrate public `ConvexError` throws to `apiError(code, message)` domain-by-domain and switch frontend parsers to `src/lib/api-errors.ts`.
2. Normalize public discriminated union tags (`kind` / `outcome` → `status`) across `startup.*`, `buyer.*`, `contracts.state`, `templates.setupStatus`, `hubspot.deals.check`.
3. Normalize argument names (`contractId`, `templateVersionId`) across all public endpoints and callers.
4. Normalize public DTOs (`_id` / `_creationTime` → `id` / `createdAt`) across contracts and playbook items (`savedContractValidators.ts`, `playbookValidators.ts`, `src/lib/playbook/model.ts`, UI/stores/caches) and bump IndexedDB schema versions (`snapshot-storage.ts` 20→21, `workspace-read-storage.ts` 9→10, `content-storage.ts` 2→3).
5. Update docs (`docs/clerk-auth.md`, `docs/data-model.md`, `docs/account-routes.md`, `docs/local-first-architecture.md`, `docs/rendering-snappiness.md`, `docs/deployment.md`).

### Phase 5 — Verification & Surface Audit
1. Audit `src/convex/_generated/api.d.ts`:
   - Confirm ONLY the 15 intended modules (`account`, `accountDeletion`, `company`, `invitations`, `contracts`, `approvals`, `discussions`, `buyer`, `templates`, `csm`, `hubspot/{connection,deals,quotes}`, `wordExport`, `startup`) appear under `api.*`.
   - Confirm every public non-HTTP function has both `args` and `returns` validators and obeys the `membershipId` fencing rule.
2. Run:
   - `npm run format:check`
   - `npm run verify` (`test:ssr`, `test:backend`, `test:client`, `test:components`, `test:perf`, `build` [includes `svelte-check` + `check:tools`], `verify:loading-bundles`)
3. Report which automated guarantees passed and which browser/runtime behaviors remain unverified.

---

## 5. Repo & Test Impact Checklist for the Implementing Agent

- **Testing rules (`AGENTS.md`):** Do **not** add new tests unless explicitly asked. Maintain existing fixtures and assertions through the refactor without weakening guarantees.
- **Test suites that assert API names, paths, or DTO/error shapes:**
  - `tests/ssr/` (`contract-titles.test.ts`, `startup-streams.test.ts`) — **literal string Convex paths** like `'accounts/accounts:homeBootstrap'`, `'contracts/contracts:routeBootstrap'`, `'buyer/links:routeBootstrap'`.
  - `tests/backend/{accounts,contracts,csm,exports,hubspot}/` — direct `api.*` and `internal.*` calls, `buyer-download.test.ts` HTTP/download assertions, `ConvexError` assertions.
  - `tests/client/` & `tests/client/downloads/` — IndexedDB schema versions (`20`, `9`, `2`), DTO field validators (`_id` → `id`), `batchState` shape.
  - `tests/components/{authoring,contracts,creation,csm,downloads,home,loading,viewer}/` — mocked Convex client responses keyed on `api.*` references and DTO shapes.
  - `tests/perf/` — mandatory per `AGENTS.md` whenever saving, scheduling, or caching changes (`npm run test:perf`).
- **Scripts outside `src/`:**
  - `scripts/seed/reconcile-production-seed.mjs` (calls `api.playbook.items.saveTemplateItem` and `internal.platform.operator.*` / `internal.templates.authoringValidation.certify`)
  - `scripts/ops/operator-types.ts` (typed `internal.*` map)
  - `scripts/verify/verify-loading-bundles.mjs` (verifies `docx` and heavy viewer modules stay out of loading/public/buyer-entry bundles)
- **Convex rules:**
  - Always read `src/convex/_generated/ai/guidelines.md` first.
  - Run `npx convex codegen` after every Convex export/file change; never hand-edit `src/convex/_generated/*`.
  - Never export `query`/`mutation` from `'use node'` files (`accountDeletion.ts`, `wordExport.ts`, `wordExportGeneration.ts`, `templateSourceParser.ts`, `clerk.ts`).
