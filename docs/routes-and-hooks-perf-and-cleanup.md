# Routes, Hooks & Codebase-Wide Line-Level Fixes

Vetted list of line-level performance and code-simplification fixes from the `src/routes/`, `src/hooks.server.ts`, and `src/params/buyerCode.ts` audit, plus the follow-up pattern scan across `src/lib/` and `src/convex/`. All items below are non-architectural and exclude false positives, security-order regressions, and low-ROI churn.

---

## Part 1: Hooks & API Routes

### `src/hooks.server.ts`
- **`L44-L54`** — Move `hasAuthArtifacts` (`event.request.headers.has('authorization') || hasClerkAuthCookie(event.cookies.getAll())`) inside the `if` condition after the cheap route, method, and `sec-fetch-dest` checks so `event.cookies.getAll()` only runs for matching workspace/onboarding document GET requests (instead of `/api/*`, `/invitation`, POSTs, and data fetches).

### `src/routes/api/hubspot/callback/+server.ts`
- **`L12-L20`** — Move `await locals.auth?.().getToken({ template: 'convex' })` inside the `if (purpose && state && code && env.PUBLIC_CONVEX_URL && !url.searchParams.has('error'))` block so cancelled, invalid, or error OAuth callbacks skip an unnecessary async auth token fetch.

### `src/routes/api/buyer/activity/+server.ts`
- **`L51-L59`** — On early returns where `response.json()` is not read (non-`clauses` or non-OK responses), call `void response.body?.cancel()` so the underlying connection can be released immediately.

### `src/lib/server/buyer/discussions.ts`
- **`L37-L43`** — When `!mintCookie`, check `readBuyerCookie(cookies)` and return `409` before `await buyerCredential(...)` so requests missing the buyer cookie skip Clerk verification. *(Caveat: changes status precedence from `503` to `409` if a request has both a missing buyer cookie and an unverifiable Clerk session; verify no test asserts `503` without a buyer cookie.)*

---

## Part 2: Entry, Buyer & Workspace Routes

### `src/routes/(buyer)/+layout.server.ts`
- **`L30-L31`, `L70`, `L72`** — Remove dead `audience` and `templateVersionId` fields from `resolvedRouteTitle` (never read anywhere; already present on `resolvedRouteTitle.context`).
- **`L60`** — Pass `credential.kind === 'account' ? async () => credential.token : undefined` to `reads.query(...)` instead of allocating an async closure and awaiting it on anonymous buyer requests.

### `src/routes/(app)/(entry)/+layout.svelte`
- **`L9`, `L19-L22`** — Remove the `localReturn` import and `destination` `$derived`; `loginHref`/`createAccountHref` already call `localReturn` internally, so pass `page.url.searchParams.get('returnTo') ?? ''` directly.

### `src/routes/(app)/(entry)/invitation/+page.server.ts`
- **`L21-L27`** — Check `if (!env.PUBLIC_CONVEX_URL)` synchronously and return `{ token, preview: null, previewSkipped: false, error }` early instead of instantiating `ServerReadOwner` and streaming a failing promise.

### `src/routes/(app)/(entry)/invitation/+page.svelte`
- **`L114-L119`** — Replace the dead ternary on `<InvitationSkeleton entry={...} />` inside `{:else if previewPending}` with `<InvitationSkeleton />` (or fold `|| previewPending` into `L114`), since `preview` is always `undefined` while `previewPending` is true.
- **`L26`** — Pass `request` directly to `waitForRead(request, read.signal)` instead of redundant `Promise.resolve(request)`.
- **`L76`, `L86`, `L114`** — Hoist `const invitationParam = $derived(page.url.searchParams.get('invitation'))` instead of reading `searchParams.get('invitation')` 3×.

### `src/routes/(app)/(workspace)/contracts/[id]/settings/ContractSettings.svelte`
- **`L5`, `L20`** — Remove unused `useViewer` import and dead `const viewer = useViewer()` context lookup.
- **`L29-L33`, `L68`, `L160-L165`** — Replace `draftName` + `nameDirty` + `$effect` with `let draftName = $state<string | null>(null)` and `const nameValue = $derived(draftName ?? contract?.title ?? '')` (or writable `let draftName = $derived(contract?.title ?? '')` matching `SettingsTextFieldCard.svelte`), eliminating the post-mount update when `contract` is synchronously cached.
- **`L178-L181`** — Hoist `const trimmedName = $derived(nameValue.trim())` instead of calling `.trim()` 4× across `disabled` and `onclick`.
- **`L196-L204`** — Remove redundant `&& !connection.isLoading` checks inside `{#snippet footer()}` and change `L202` to `{:else}`. *(Caveat: keep `connection.data?.` or `{@const data = connection.data}` because TypeScript does not carry outer `{#if}` narrowing across `{#snippet}` boundaries.)*
- **`L26`, `L58-L60`** — Merge the two `onDestroy` registrations into one.

### `src/routes/(app)/(workspace)/contracts/[id]/settings/ContractSettingsLayout.svelte`
- **`L34-L36`** — Pass `card={contractSettingsFields.danger}` directly instead of cloning `{ ...contractSettingsFields.danger, actionLabel: 'Delete contract' }` (`SettingsCardPlaceholder` already defaults `actionLabel` to `card.title`).

### `src/routes/(app)/(workspace)/team/+page.svelte`
- **`L33-L38`** — Replace the unconditional `onMount` 60s `setInterval` with an `$effect` that returns early when `!canManage || !invitationRows.length` (`now` is only read inside `{#each invitationRows}` at `L311`).
- **`L57-L69`** — Remove always-true `!colleagueRows.length` (`L61`) and `!invitationRows.length` (`L68`) from `colleaguesLoading`/`invitationsLoading` (both arrays are already `[]` while `status === 'LoadingFirstPage'`).
- **`L436-L448`** — Wrap `<InviteColleaguesModal>` in `{#if canManage}` (passing `open={modalOpen}`) so non-managers never mount the modal shell or shortcut handler.
- **`L25-L29`** — Deduplicate the double `localReturn(returnTo)` call.
- **`L208-L216`** — Drop redundant `{#if canManage}` inside `{#snippet invite()}` (already guarded in `TeamLayout.svelte`).
- **`L243`, `L260`, `L323`, `L336`** — Drop always-false `!colleaguesCurrent`/`!invitationsCurrent` checks in `disabled` expressions (rows only render when current).
- **`L280-L292`, `L352-L364`** — Extract a local `{#snippet listError(list, label)}` for the two identical 13-line error/retry alert blocks.

### `src/routes/(app)/(workspace)/team/TeamRowLayout.svelte`
- **`L32`, `L35`, `L38`** — Extract the 3× repeated `<SkeletonBlock>` button class string into a constant.

### `src/routes/(app)/(workspace)/settings/+page.svelte`
- **`L15`, `L26`, `L67-L176`** — Bind `const current = $derived(viewer())` once instead of invoking `viewer()` 16× (keep `const membershipId = viewer().membership.id` read once at mount).

### `src/routes/(app)/(workspace)/settings/SettingsLayout.svelte`
- **`L41`** — Simplify `{#if notice}{@render notice()}{/if}` to `{@render notice?.()}`.

### Duplicated `workspaceLoading` `+page.ts` loaders (11 files)
All 11 files repeat the exact same `PageLoad` wrapper and spread `...(data ?? {})` even though none of them have a `+page.server.ts` (`data` is always `null`):
- `src/routes/(app)/(workspace)/contracts/(document)/[id]/+page.ts` (`L1-L9`)
- `src/routes/(app)/(workspace)/contracts/(document)/new/+page.ts` (`L1-L9`)
- `src/routes/(app)/(workspace)/contracts/[id]/settings/+page.ts` (`L1-L9`)
- `src/routes/(app)/(workspace)/guides/+page.ts` (`L1-L9`)
- `src/routes/(app)/(workspace)/guides/[slug]/+page.ts` (`L1-L9`)
- `src/routes/(app)/(workspace)/integrations/+page.ts` (`L1-L9`)
- `src/routes/(app)/(workspace)/integrations/[slug]/+page.ts` (`L1-L9`)
- `src/routes/(app)/(workspace)/settings/+page.ts` (`L1-L9`)
- `src/routes/(app)/(workspace)/team/+page.ts` (`L1-L9`)
- `src/routes/(app)/(workspace)/template/+page.ts` (`L1-L9`)
- `src/routes/(app)/(workspace)/template/setup/+page.ts` (`L1-L9`)

**Fix**: Replace with a shared helper (e.g. `export const load = workspaceLoadingLoad(Loading)` in `$lib/workspace/loading.ts`) or drop `data` and `...(data ?? {})` in each file.

---

## Part 3: Same Patterns Found Outside `src/routes/`

### Uncancelled `fetch` `response.body` on error / non-read paths (`src/convex/` & `src/lib/`)
Match `src/convex/accounts/lib/clerkRequest.ts` (`L28-L33`) by calling `await response.body?.cancel().catch(() => {})` before throwing or returning without reading the body:
- `src/convex/hubspot/uninstall.ts` (`L345-L359`) — `DELETE` never reads or cancels `response.body`.
- `src/convex/hubspot/oAuth.ts` (`L174-L179`) — throws on `!response.ok` without cancelling.
- `src/convex/hubspot/lib/api.ts` (`L31-L42`) — `tokenExchange` throws on `!response.ok` without cancelling.
- `src/convex/hubspot/sender.ts` (`L295-L296`) — skips `boundedBytes(...)` on `!response.ok` without cancelling.
- `src/convex/email/lib/loops.ts` (`L89-L108`) — throws on `!response.ok` without cancelling.
- `src/lib/buyer/state/download.svelte.ts` (`L49-L61`) — throws on `!response.ok` or missing filename without cancelling.

### Redundant `Promise.resolve(...)` on already-Promise values
- `src/lib/data/components/StartupDataProvider.svelte` (`L70`, `L128`) — `templateRequest` and `request` are already non-null `Promise`s inside those branches.

### Optional: `$effect` resetting single ephemeral `$state` values (writable `$derived` candidates)
Where a single local UI state is only reset via `$effect(() => { void dep; state = ...; })` (causing a post-render flush), Svelte 5 writable `$derived` resets synchronously:
- `src/lib/playbook/components/RepPlaybookPanel.svelte` (`L40`) — `open` reset on `itemId`.
- `src/lib/discussions/components/DiscussionMessage.svelte` (`L42`) — `menuOpen` reset on `session.policyVersion`.
- `src/lib/document/components/tools/StructuralBoundaryControls.svelte` (`L67`) — `open` reset on `options`/`interactive`/`navigationCapable`.
- `src/lib/contracts/components/RepWorkspace.svelte` (`L453`) — `interactedConcession` reset on `activeItemId`.
- `src/lib/settings/SettingsRoleCard.svelte` (`L24`) & `src/lib/settings/SettingsTextFieldCard.svelte` (`L67`) — `hideServerError` / `localErrorText` reset on `value`.

---

## Intentionally Excluded (Do Not Change)

- **`src/hooks.server.ts` (`L26`)**: Keep `readContentHintCookie` unconditional rather than coupling `hooks.server.ts` to a route allowlist of consumers.
- **`src/routes/api/hubspot/install/+server.ts` (`L9-L12`)**: Keep `401` auth check ahead of `503` env check so unauthenticated callers never see server configuration state.
- **`src/routes/api/buyer/activity/+server.ts` (`L21-L24`)**: Keep `400` payload validation ahead of `503` env check.
- **`src/routes/(app)/(workspace)/guides/[slug]/GuideArticleLayout.svelte` (`L27-L29`)**: Keep `onDestroy(() => toc.destroy())` to preserve `GuideTocController`'s lifecycle contract.
- **`src/routes/(app)/(workspace)/settings/+page.svelte` (`L77-L181`)**: Keep `<SettingsDangerCard>` inside `<fieldset class="contents">` and keep explicit card props rather than adding indirection.
- **`src/routes/(app)/(workspace)/team/TeamRowsSkeleton.svelte` (`L9`)**: Keep `Array.from({ length: ... })` (3–4 elements on a loading skeleton).
- **`src/convex/buyer/download.ts` (`L99-L102`)**: Keep `await blob.arrayBuffer()` because `L100` deletes the underlying temporary Convex storage object (`discardUpload`) before returning the `Response`.
