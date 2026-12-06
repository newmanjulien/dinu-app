# Workspace & Codebase-Wide Reactivity / Line-Level Fixes

Vetted list of line-level performance and code-shortening fixes from the `src/lib/workspace/` audit (46 files) and the follow-up pattern hunt across the rest of `src/`. All items below are non-architectural and preserve existing behavior and invariants.

---

## Part 1: `src/lib/workspace/`

### Reactive State (`src/lib/workspace/state/`)

#### `src/lib/workspace/state/context.svelte.ts`
- **`L59`, `L151`, `L174-L184`** — Replace `foregroundHolds = $state.raw<ReadonlySet<symbol>>(new Set())` (allocates a `Symbol` and clones a `Set` per acquire/release while only `.size` is read) with a numeric ref-count `private foregroundHolds = $state(0)` + an idempotent `let released = false` guard in the releaser (matching `acquireRead` at `L413`).
- **`L197-L206`** — In `selected()`, add `if (!path) return;` immediately after `const path = this.idle?.path;` to avoid scanning `homeDemand.cards` and concatenating `'/contracts/' + card._id` when `path` is `undefined`.
- **`L266-L292`** — In the `reconcile` `$effect`, compute `available`, `busy`, and `homeReady` once instead of re-evaluating `available()` 5×, `homeReady()` 3×, and `foregroundBusy()` 3× per busy/idle tick. *(Watch-out: keep unconditional reads of `this.homeDemand`, `this.enabled`, `this.busy`, `this.composing`, `this.conservative`, and `this.resources` so no reactive subscriptions are dropped; keep `this.homeReady()` in non-reactive callbacks like `canRunBackground()` and `requestIdleCallback` because it checks non-reactive `this.disposed` and `document.hidden`.)*
- **`L319-L376`** — In `reconcile()`:
  - Return early when `!available` right after `this.clear(); resources?.profiles.scheduler.wake();` (avoids clearing/pausing twice).
  - Move `urgent`, `downloads`, `limit`, and `fetchIds` computation below `if (!allowed) { ... return; }` (they are only used on `L368-L370`).
  - Short-circuit `explicit` to `id ? [id] : []` and collect at most `limit` unique IDs in one loop when `!explicit` instead of `.filter().map()` over all cards + multi-array spreads.
- **`L335-L336`, `L378`, `L380-L381`** — Extract a module-level `CONTRACT_PATH = /^\/contracts\/([^/]+)$/` + 1-line `savedContractId(path?: string)` helper, and drop the redundant `|| document.hidden` on `L378` (`this.available()` already checks `!document.hidden`).

#### `src/lib/workspace/state/lists.svelte.ts`
- **`L12-L28`** — Change `const available = () => ...` to `const available = $derived(session.workspaceAdmitted && !session.blocked && !session.closing && !viewer().company.deletion)` and read `available` in the 3 query arg thunks so unrelated `viewer()` updates don't re-evaluate it 3× or re-trigger `home` and `colleagues`.

#### `src/lib/workspace/state/ui-preferences.svelte.ts`
- **`L24-L32`** — Add `if (startupRetired) return;` at the top of the `$effect` so all 4 reactive subscriptions (`read.currentData`, `read.currentRejected`, `read.error`, `generation()`) are permanently dropped once startup data is retired.

#### `src/lib/workspace/state/company-setup/company-setup.svelte.ts`
- **`L37-L39`, `L132-L153`** — Memoize `const currentProgress = $derived(companySetupProgress(owner.workspace, startup(), owner));` and have `progress = () => (alive ? currentProgress : undefined)` instead of recomputing `companySetupProgress(...)` on every read of `.progress`, `.resolved`, `.loading`, or `.complete`.
- **`L64-L75`** — Split the bailout guard so `available(handle)` is evaluated once instead of twice:
  ```ts
  if (!handle || !available(handle) || !current || current.nextStep !== null) {
  	attempted = undefined;
  	return;
  }
  if (current.complete || complete) return;
  ```

#### `src/lib/workspace/state/chrome/workspace-feedback.svelte.ts`
- **`L17-L35`** — Drop the redundant `private live = $derived.by(...)` pass-through (define `notices = $derived.by(() => this.liveNotices())` directly), hoist `const ATTENTION_STATUSES = new Set<SaveNotice['status']>(['Save failed', 'Conflict', 'Paused'])`, and simplify `statusFor(id)` to `this.attention.find((n) => n.id === id)?.status`.

---

### Pure Utilities (`src/lib/workspace/`)

#### `src/lib/workspace/company-setup/setup-progress.ts`
- **`L31-L53`** — Only read `owner.transportGeneration` inside the `else` branch (avoids subscribing reactive callers to `transportGeneration` when `live` is defined) and compare `live.identity` fields directly against `snapshot`/`viewer` instead of allocating an intermediate `identity` object and cloning `{ ...identity, generation }`.

#### `src/lib/workspace/admission.ts`
- **`L23-L70`** — Add a small local `redirect(to, target = 'your workspace')` helper to eliminate the 4 repeated `{ kind: 'redirect', to, label, errorMessage }` blocks and redundant `to === '/template/setup'` / `to === '/template'` re-checks (~20 LOC saved).

#### `src/lib/workspace/navigation.ts`
- **`L49-L54`, `L64-L78`** — Extract `DUMMY_ORIGIN` + `isSetupEntry(destination)` to deduplicate the onboarding/invitation URL check between `createAccountDestination` and `workspaceDestination` (removing the per-call `[ONBOARDING_PATH, INVITATION_PATH]` allocation), and return `LOGIN_PATH` directly in `loginDestination` when `!recover && path !== ONBOARDING_PATH` instead of parsing `'/contracts'` through `loginHref`.

---

### Workspace & Chrome Components (`src/lib/workspace/components/`)

#### `src/lib/workspace/components/WorkspaceScope.svelte`
- **`L387-L412`** — Define `capabilities` once per `live` instance with per-property getters (`get navigate()`, `get manageAccount()`, `get createContract()`, `get manageTemplate()`) instead of `get capabilities()` returning a fresh 4-key object on every access (eliminates per-read allocations, cuts `interactive()` calls 3×, and narrows reactive subscriptions to only the capability read).
- **`L56-L71`, `L125-L131`, `L159-L175`, `L318-L339`, `L490-L501`** — Extract shared `$derived` values `workspaceOpen` (used 4×) and `hasPendingEdits` (used 3×), plus a local `ownsWorkspace(live)` helper for the 5-field `scopeOwner` check (used 2×) (~18–20 LOC saved).
- **`L437-L452`** — Guard `if (!live || owner.workspace !== live) return;` before reading `lists.home.*` and `setup.live.*` so inactive workspace instances don't subscribe to those queries.

#### `src/lib/workspace/components/WorkspaceShell.svelte`
- **`L119`, `L124-L137`, `L192`, `L208`** — Memoize `const supportCanStart = $derived(Boolean(supportIdentity && section) && presentation.canStart())` and reuse `preferencesNeeded` (or `supportActive`) on `L192` instead of repeating the expression across 5 sites (~6–8 LOC saved).
- **`L43-L60`** — Simplify the completion notice computation to eliminate the intermediate `{ audience, kind }` object and 3-level nested ternary (~9 LOC saved).

#### `src/lib/workspace/components/TemplateEditorHost.svelte`
- **`L60-L106`, `L176`, `L188`** — Extract `canManageTemplate` and `authoringActive` `$derived` booleans to deduplicate the 5-condition authoring guard across two `$effect`s and `warmAudience` and prevent idle `$effect` re-runs (~15 LOC saved).
- **`L123-L138`** — Guard the unmount branch with `else if (templateMounted && !admitted && ...)` (avoids reading `page.route.id` on every navigation while unmounted) and add `if (firstPagesSeen) return;` to the `firstPagesSeen` `$effect` to drop subscriptions once latched.
- **`L150-L169`** — Hoist `const ATTENTION_DOT = { tone: 'danger', srLabel: ' (needs attention)' } as const` instead of duplicating and re-allocating it across both options.

#### `src/lib/workspace/components/Workspace.svelte`
- **`L152-L158`** — Change `void complete.then(() => release?.(), () => release?.())` to `if (release) void complete.then(release, release);` (matching `L61`) to avoid attaching a `.then()` handler and two closures when `release` is `undefined`.

#### `src/lib/workspace/components/WorkspaceRedirect.svelte`
- **`L45-L61`** — Extract a local `{#snippet loading()}` for `<LoadingState {layout} ...>` so the `screen` vs `workspace` branches don't duplicate the error alert and retry button markup (~5 LOC saved).

#### `src/lib/workspace/components/chrome/AppHeader.svelte`
- **`L32`, `L62-L73`** — Lift `accountProfile` and `accountIdentity` (`JSON.stringify(live.identity)`) out of inline `<AccountMenu>` template prop expressions into `$derived` values in `<script>` (avoids 4 throwaway objects per render and repeated `JSON.stringify` on every child read, and removes redundant `viewer?.profile.email` traversal).

#### `src/lib/workspace/components/chrome/AccountMenu.svelte`
- **`L91`** — Hoist `const NAV_ITEMS = [{ label: 'Settings', href: '/settings' }, { label: 'Manage team', href: '/team' }] as const` out of the inline `{#each}`. *(Keep the `if (enabled)` guards on `L60-L68` and `L94`.)*

#### `src/lib/workspace/components/chrome/UtilityRail.svelte`
- **`L121-L140`, `L155-L174`** — Move the duplicated 19-line `search` `<RailTool>` block into the top of `commonTools` so both mobile and desktop `<nav>` render it once (~20 LOC saved).
- **`L72-L102`** — Use `{@const failed = ...}` and `{@const disabled = ...}` inside the `download`, `settings`, and `search` tool blocks to remove repeated property lookups and duplicated condition logic (~5–8 LOC saved).

#### `src/lib/workspace/components/chrome/WorkspaceRouteFrame.svelte`
- **`L11-L67`** — Derive forwarded `<WorkspaceChrome>` props via `Omit<ComponentProps<typeof WorkspaceChrome>, 'kind' | 'helpReady'>` and `...chromeProps` instead of manually re-typing, destructuring, and forwarding 9 props 1:1 (~22 LOC saved).

---

## Part 2: Same Patterns Across the Rest of `src/`

### 1. Effects Reading Reactive State Before Active / Owner Guards

Move the active/owner/enabled check *before* reading downstream reactive queries and signals so inactive components don't stay subscribed:

- **`src/lib/document/`**
  - `src/lib/document/components/viewer/DocumentViewer.svelte`: `L370-L389` & `L416-L428` (perf-milestone effects stay subscribed in production when `documentLoadingPerfEnabled()` is `false`), `L557-L572`, `L1146-L1166` / `L1343-L1374`, `L1314-L1342`, `L1458-L1483`, `L1514-L1561`.
  - `src/lib/document/components/tools/DocumentSearchTools.svelte`: `L75-L82` (reads `mountedDomRevision` and `documentStageElement` even when `!searchEnabled`).
- **`src/lib/contracts/` & `src/lib/templates/`**
  - `src/lib/contracts/components/ContractRoute.svelte`: `L113-L122` (reads viewer/preferences before `if (!opening)`), `L353-L370` (reads `editor.readable`, `documentInput`, `renderChoices` before `if (!current)` / early checks).
  - `src/lib/contracts/components/Contracts.svelte`: `L193-L213` (reads list state before `if (!current)`).
  - `src/lib/contracts/components/ContractsLive.svelte`: `L359-L367` (reads search/pending/nav state before `if (!current)`).
  - `src/lib/contracts/components/RepWorkspace.svelte`: `L356-L380` (reads HubSpot/persistence state before active/eligibility guard).
  - `src/lib/templates/components/TemplateSetup.svelte`: `L88-L99` (reads session/membership fields before `if (!currentIdentity)`).
- **`src/lib/discussions/` & `src/lib/buyer/`**
  - `src/lib/discussions/state/session.svelte.ts`: `L144-L167` (reads `authorized`/`readOnly`/`policyVersion` before `if (!active)`).
  - `src/lib/discussions/components/DiscussionPanels.svelte`: `L329-L340` (tracks 7 signals before `if (!active)`), `L425-L428` (reads `selected`/`replyingTo` before `if (!active || obscured)`).
  - `src/lib/buyer/components/BuyerDiscussionSession.svelte`: `L46-L50` (reads `active && prepare` before `if (!current)`).
- **`src/lib/auth/`, `src/lib/csm/`, `src/lib/guides/`**
  - `src/lib/guides/components/GuideToc.svelte`: `L81-L83` (reads scroll-driven `controller.visibleIds` before `if (!interactive || !listVisible || !containerElement)`).
  - `src/lib/auth/components/AuthBridge.svelte`: `L187-L200` (reads Clerk session/user before `if (!loaded)`).
  - `src/lib/auth/components/AccountGate.svelte`: `L80-L88` (reads `transportGeneration`/`viewer.data` before `if (authenticated)`).
  - `src/lib/auth/components/SessionScope.svelte`: `L148-L158` (reads Clerk session/`transportGeneration` before `if (!loaded)`).
  - `src/lib/auth/components/EmailCodeFlow.svelte`: `L58-L68` (reads `entryDestination` before `if (id === observedSession)`).
  - `src/lib/csm/state/setup-call.svelte.ts`: `L24-L27` (reads `transportGeneration` before `if (!target)`).

### 2. Getters Returning Fresh Multi-Key Objects on Every Read

Convert to `$derived` fields or per-property getter objects so callers don't allocate throwaway objects or over-subscribe when reading one field / checking truthiness:

- `src/lib/contracts/state/editors.svelte.ts`: `L304-L313` (`get readable()`), `L516-L533` (`get notice()`).
- `src/lib/contracts/state/review-controller.svelte.ts`: `L83-L90` (`get decisionError()`, runs `.find()` + allocates object; read multiple times per render in `RepWorkspace`).
- `src/lib/playbook/state/template-authoring-session.svelte.ts`: `L547-L562` (`get pendingPanel()`, `get selectionRequest()`).
- `src/lib/discussions/state/session.svelte.ts`: `L197-L200` (`get viewer()`, spreads `{ ...viewer, name }` even when callers only read `viewer?.key`).
- `src/lib/buyer/state/seller.svelte.ts`: `L48-L50` (`get discussionPolicy()`).

### 3. Inline Template Prop Allocations & Inline `{#each}` Filters / Literals

Lift to `$derived` or module-level constants (in Svelte 5, template prop expressions compile to getter thunks invoked on every child prop read):

- **`src/lib/document/`**
  - `src/lib/document/components/render/DocumentPage.svelte`: `L48-L54`, `L65` (`options(group)` allocates `.map()` per child read), `L80` (`use:mountSelectionPage={{ ... }}`), `L91` & `L97` (inline `groups.filter(...)` twice per placement inside `{#each page.placements}`).
  - `src/lib/document/components/tools/StructuralBoundaryControls.svelte`: `L94` (`use:register={saved.map(...)}`).
  - `src/lib/document/components/render/StructuralBoundaryAnchor.svelte`: `L61` (`use:register={[annotation.id]}`).
  - `src/lib/document/components/layout/DocumentWorkspaceLayout.svelte`: `L78` (`{#each Array(placeholderPages) as _}`).
- **`src/lib/contracts/`, `src/lib/templates/`, `src/lib/playbook/`**
  - `src/lib/contracts/components/CreationContractPreview.svelte`: `L59` (`selectedConcessions={{}}`).
  - `src/lib/contracts/components/SavedDocumentFrame.svelte`: `L272` (`reviewTags={... ? ... : []}`).
  - `src/lib/templates/components/TemplateWorkspace.svelte`: `L765-L771` (`selectedRanges={... ? ... : []}`, `selectedConcessions={{}}`, plus repeated `projectionMatches && authoringSession.entryMatchesSource` across 4 adjacent props).
  - `src/lib/contracts/components/RepWorkspace.svelte`: `L931-L935` (inline `action={{ ... }}` to `<NoticeBar>`).
  - `src/lib/playbook/components/RepPlaybookPanel.svelte`: `L52`, `L64-L65` (inline `.slice(1)`, `['preferred', 'rare']`, and `.filter(...)`).
  - `src/lib/playbook/components/PlaybookEditor.svelte`: `L215`, `L241` (inline `.slice(1)` and `.filter(...)`).
- **Other UI / routes**
  - `src/lib/buyer/components/BuyerUtilityRail.svelte`: `L13-L25` (nested spread object to `<UtilityRail states={{ ... }} />`).
  - `src/lib/csm/components/CsmSetupCallBar.svelte`: `L38-L41` (constant `action` object inline).
  - `src/lib/guides/components/GuideProse.svelte`: `L122-L127` (inline `video={{ ... }}`).
  - `src/routes/(workspace)/settings/+page.svelte`: `L148`, `L164` (`description={[card.description]}`).
  - `src/routes/(workspace)/settings/SettingsLayout.svelte`: `L45-L49` (inline `profile={{ ... }}`).
  - `src/routes/(workspace)/contracts/[id]/settings/ContractSettingsLayout.svelte`: `L34-L36` (inline `card={{ ... }}`).
  - Inline skeleton `{#each [0, 1, 2, 3]}` / `{#each [...grouped]}` in `CsmBooking.svelte` (`L621`, `L631`), `CsmBookingSkeleton.svelte` (`L22`), `HubSpotDealPicker.svelte` (`L216`), `ChooseCompanyStep.svelte` (`L82`), `JoinCompanyStep.svelte` (`L66`).

### 4. Latching `$effect`s Missing Short-Circuit Guards

Add `if (latched) return;` at the top so one-shot flags drop their subscriptions permanently:

- `src/lib/document/components/viewer/DocumentViewer.svelte`: `L312-L315` (`activationComplete`).
- `src/lib/contracts/components/SavedDocumentFrame.svelte`: `L125-L129` (`firstPagesSeen`).
- `src/lib/contracts/components/Contracts.svelte`: `L223-L234` (`recordedLocal && recordedLive`).
- `src/lib/auth/components/AccountGate.svelte`: `L37-L39` (`receivedViewer`).
- `src/lib/auth/components/EmailCodeFlow.svelte`: `L93-L105` (`ticketStarted` — check before reading `authTicket`).
- `src/routes/(workspace)/contracts/(document)/+layout.svelte`: `L9-L11` (`mounted`).

### 5. Unmemoized Plain Functions Used as Reactive Gates / Getters

Convert to `$derived` (and deduplicate repeated reactive gates):

- `src/lib/data/components/StartupDataProvider.svelte`: `L125-L201` (`current`, `currentSaved`, `currentTemplate` are plain functions passed to 6 context getters, re-running `owner.canUseStartup(...)` with a fresh 4-field browser-identity object on every read).
- `src/lib/contracts/components/ContractsLive.svelte`: `L59-L62` (`canAct` called across 7 reactive sites) and `L213-L223` (`canCreateSetupLink`).
- `src/lib/csm/components/CsmBooking.svelte`: `L124-L137` (`current()` / `interactive()` reading ~10 signals, called in `disabled={!interactive()}` inside `{#each daySlots}`).
- `src/lib/contracts/components/ContractCommentsView.svelte`: `L177`, `L183`, `L194-L196` (repeat `!paused && interactionAdmitted && !session.blocked` across 3 `$effect`s).
- `src/lib/onboarding/OnboardingFlow.svelte`: `L89-L180` (`pending || session.blocked` repeated 6×).
- `src/lib/integrations/components/IntegrationCatalogLayout.svelte`: `L69-L79` (`integration.status === 'comingSoon'` repeated 4× on the same element).

### 6. Inline Array `.includes()` in Loops / Filters & O(N²) Scans

Hoist constant arrays to module-level `Set`s and convert dynamic `.includes()` lookups inside loops/filters to `Set`s:

- `src/lib/document/runtime/resources.svelte.ts`: `L288`, `L531-L557` (multiple `.includes()`/`.indexOf()` calls inside `.filter()`, `for...of`, and `.sort()` in `candidates()`).
- `src/lib/document/pagination/profiler.ts`: `L205` (`[...measured.keys()].some((item) => !blocks.includes(item))`).
- `src/lib/document/source/validate-source.ts`: `L123`, `src/lib/document/source/content-validation.ts`: `L79`, `src/lib/document/roles.ts`: `L17` (inline literal arrays in `.includes()` inside loops).
- `src/lib/discussions/dom-anchor.ts`: `L59-L65`, `L108-L119` (inline `['number', 'separator', 'empty-hit-target'].includes(...)` inside DOM token loop).
- `src/lib/contracts/draft-values.ts`: `L41-L43`, `L54-L56` (inline key whitelist arrays in `Object.keys().every/some`).
- `src/lib/playbook/state/template-authoring-session.svelte.ts`: `L1303-L1305` (`this.memberIds.includes(id)` inside `.filter(...)`).
- `src/lib/auth/state/account-lifecycle.svelte.ts`: `L56`, `L74-L81`, `L95-L106`, `L159-L165` (inline phase array `.includes(this.phase)` inside `for (const editor of this.editors)`).
- `src/lib/integrations/components/HubSpotDealPicker.svelte`: `L104`, `L108`, `L124` (`.includes()`/`.some()` inside `.filter()`).
- `src/lib/guides/toc.svelte.ts`: `L90` (`previous.filter((id) => order.includes(id))`).

### 7. `ReadonlySet<symbol>` Cloning Used Solely for Ref-Counting

- `src/lib/document/runtime/resources.svelte.ts`: `L200`, `L379-L395` — `#constructionHolds = $state.raw<ReadonlyMap<string, ReadonlySet<symbol>>>(new Map())` clones both inner `Set` and outer `Map` per hold/release while readers only check `.has(id)`. Replace with `{ count: number }` + local `released` boolean (matching `beginOpen` directly below it at `L397-L423`).

---

## Explicitly Skipped (Do Not Change)

- **`src/lib/workspace/state/context.svelte.ts` (`L163`, `L257`)**: Do not replace `this.homeReady()` with the cached `$derived` `this.homeAllowed` in `canRunBackground()` or `requestIdleCallback` — `homeReady()` checks non-reactive `this.disposed` and `document.hidden`.
- **`src/lib/workspace/components/Workspace.svelte` (`L86-L103`)**: Keep `resources` as `$state.raw` — it is declared `undefined` before `backgroundPreparation = $derived(...)` and assigned on `L97`; changing to a plain `let` risks Svelte 5 `non_reactive_update` warnings.
- **`src/lib/workspace/components/chrome/AccountMenu.svelte` (`L60-L68`, `L94`)**: Keep the `if (enabled)` guards on button and menu item handlers (defends against synthetic `fireEvent.click` in tests and same-tick teardown races).
- **`src/lib/workspace/state/chrome/workspace-feedback.svelte.ts` (`L30-L35`)**: Do not add a derived `Map` for `statusFor(id)` — `attention` is typically 0–3 items, so `this.attention.find(...)` allocates less.

---

## Verification Note

When applying fixes to scheduling, caching, or saving (`context.svelte.ts`, `resources.svelte.ts`, `editors.svelte.ts`, `DocumentViewer.svelte`, etc.), run `npm run test:perf` (or `npm run verify` for perf + type checks + production build).
