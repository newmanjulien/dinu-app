# CSM, Guides, and Help: Code Quality & Performance Fixes

Line-level audit of all 39 files across `src/lib/csm/` (18), `src/lib/guides/` (18), and `src/lib/help/` (3), plus matching patterns found elsewhere in `src/`.

Every item below has been vetted against its call sites and runtime behavior. Items that would introduce bugs or unnecessary duplication are listed in [Explicitly Excluded](#explicitly-excluded).

---

## High Priority

### 1. Cache `Intl.DateTimeFormat` instances and remove `formatToParts` scans
- **Files:** `src/lib/csm/time.ts` (L14–L27, L38–L42, L60–L77, L109–L111, L126–L135, L184–L190, L204–L209); `src/lib/csm/components/CsmBooking.svelte` (L634)
- **Problem:** `dateInZone`, `dateLabel` (when passed `options`), `slotLabels`, `timeLabel`, `formatSetupCallSchedule`, and `formatMeetingCountdown` allocate new `Intl.DateTimeFormat` instances on every call. `dateInZone` also allocates an array and runs 3 `.find()` scans over `formatToParts(...)` per timestamp (called for every slot in `groupSlots` and ~27× per binary search in `nextLocalDayStart`). `nextMeetingCountdownUpdateAt` creates two separate `dateInZone` formatters for the same `timeZone`.
- **Fix:**
  - Cache `Intl.DateTimeFormat` instances in module-level `Map`s keyed by `timeZone` (and named presets for fixed option shapes such as the short day header format used in `CsmBooking.svelte` L634, rather than serializing arbitrary `options` objects).
  - Keep `formatToParts` on the cached `dateInZone` formatter for locale/ICU safety, but extract `year`, `month`, and `day` in a single `for` loop instead of `['year', 'month', 'day'].map((type) => parts.find(...)!.value).join('-')`.
  - Reuse the cached `dateInZone` helper across `nextMeetingCountdownUpdateAt` and `nextLocalDayStart`.

### 2. Stop full `slots` → `grouped` → `labels` recomputation on slot clicks and minute ticks
- **File:** `src/lib/csm/components/CsmBooking.svelte` (L109–L122, L393–L402, L423–L426)
- **Problem:** `chooseSlot` unconditionally sets `now = Date.now()`, and the countdown timer mutates `now` every minute when the nearest slot is `< 59 min` away. Because `slots` uses `.filter(...)`, every `now` update returns a new array reference, cascading through `grouped` and `labels` (re-grouping and reformatting all slots) even when no slot entered or left the booking window.
- **Fix:**
  - In `chooseSlot`, check `withinBookingWindow(start, currentNow)` using a local `const currentNow = Date.now()`. Only write `now = currentNow` if the clicked slot actually expired (`!withinBookingWindow(start, currentNow)`) so expired slots still drop out of the UI immediately.
  - Derive the valid `[startIdx, endIdx)` slice bounds as primitives (or compare the first/last valid slot) so `slots`, `grouped`, and `labels` only recompute when the visible slot slice actually changes.

### 3. Derive primitive `scopeKey` in `useSetupCallRefresh` to stop redundant effect teardowns
- **File:** `src/lib/csm/state/setup-call.svelte.ts` (L11–L27)
- **Problem:** `scope` calls `viewer()` 4 times and returns a fresh `{ identity, membershipId }` object literal whenever any dependency notifies. Because Svelte 5 compares `$derived` values with `Object.is`, any unrelated `viewer()` update tears down and re-subscribes `subscribeToConnectionState`, re-attaches `visibilitychange`/`focus` listeners, resets `lastRevisit = 0`, and fires a redundant `reconcileSetupBooking` action.
- **Fix:** Derive `scopeKey` as a primitive string (reading `viewer()` once inside `$derived.by`), and read `membershipId` inside `untrack(() => ...)` in the `$effect` so the effect only re-runs when the identity string actually changes.

### 4. Gate hidden TOC drawer list behind `{#if open}` and use `Set` lookup
- **File:** `src/lib/guides/components/GuideTocDrawer.svelte` (L84–L141, specifically L116–L138)
- **Problem:** The `<dialog>` always mounts the full TOC `<ul>` and evaluates `controller.activeId === item.id` and `controller.visibleIds.includes(item.id)` ($O(N \cdot M)$) on every scroll update even when `open === false` (including `xl+` desktop viewports).
- **Fix:** Keep `<dialog>` and `<h2 id={titleId}>` mounted for `modalBehavior` and `aria-labelledby`, wrap `<nav>` in `{#if open}`, and derive `const visibleIdSet = $derived(open ? new Set(controller.visibleIds) : null)` for $O(1)$ membership checks.

### 5. Move early-return guard above `controller.visibleIds` read in `GuideToc.svelte`
- **File:** `src/lib/guides/components/GuideToc.svelte` (L81–L88)
- **Problem:** `const visibleIds = controller.visibleIds;` (L82) runs before `if (!interactive || !listVisible || !containerElement) return;` (L83), keeping the `$effect` subscribed to every scroll update even when the sidebar is hidden (`< xl`) or offscreen.
- **Fix:** Check `if (!interactive || !listVisible || !containerElement) return;` before reading `controller.visibleIds`.

### 6. Skip `IntersectionObserver` recreation on `resize` when `topLine` is unchanged
- **File:** `src/lib/guides/toc.svelte.ts` (L173–L200)
- **Problem:** `window.addEventListener('resize', attachObserver, { passive: true })` queries `[data-app-header]`, calls `getBoundingClientRect()`, disconnects the observer, creates a new `IntersectionObserver`, and re-observes every heading on every resize event even when `topLine` hasn't changed.
- **Fix:** Track `let observedTopLine: number | null = null;` and return early when `observer && topLine === observedTopLine`.

### 7. Collapse `parseGuideMarkdown` into a single pass without `isBlockStarter`
- **File:** `src/lib/guides/markdown.ts` (L186–L194, L215–L267)
- **Problem:** `isBlockStarter` trims `lines[i]`, runs heading/divider regexes, and calls `parseStandaloneFigure` and `parseVideoDirective` (allocating and discarding a `GuideBlock`), only for the outer loop to trim and re-parse the exact same line on the next iteration.
- **Fix:** Accumulate `paragraphLines` in a single `for` loop with a `flushParagraph()` helper called before blank lines, dividers, headings, figures, videos, and once after the loop. Remove `isBlockStarter`.

---

## Medium Priority

### 8. Parse slot timestamps once and build `labels` Map directly
- **Files:** `src/lib/csm/time.ts` (L60–L77); `src/lib/csm/components/CsmBooking.svelte` (L113–L122)
- **Problem:** `slotLabels` parses `new Date(start)` twice per slot and creates an intermediate `Map` + `.map()` array; `CsmBooking.svelte` wraps that in `new Map([...grouped.values()].flatMap((day) => [...slotLabels(day.map(...))]))`.
- **Fix:** Parse each `start` once, reuse cached `Intl.DateTimeFormat`s for `timeZone`, and accumulate directly into a single `Map`.

### 9. Merge duplicated `setup`/`support` boot `$effect`s and extract repeated derived booleans
- **File:** `src/lib/csm/components/CsmBooking.svelte` (L85, L98–L99, L104, L135–L137, L252–L331, L339, L352, L571, L578)
- **Problem:** Lines 252–299 (`setup`) and 300–331 (`support`) duplicate the entire `$effect` lifecycle wrapper (~25 lines) and register a permanently idle effect for the inactive mode. Three compound boolean conditions (`bootError || (sharedError && !ownPending)`, `mode !== 'setup' || (sharedLoaded && !sharedError && shared?.state === 'ready')`, and `receipt?.status === 'scheduled' && receipt.mode === mode`) are repeated 2–3× each.
- **Fix:** Merge into one `$effect` branching on `mode === 'setup'`, and extract `hasBootError`, `setupReady`, and `isScheduled` as `$derived` booleans.

### 10. Remove redundant state and deriveds in `CsmWidget.svelte` and `CsmSetupCallBar.svelte`
- **Files:**
  - `src/lib/csm/components/CsmWidget.svelte` (L47–L51, L70–L73, L106–L118, L188–L206, L261–L263)
  - `src/lib/csm/components/CsmSetupCallBar.svelte` (L10–L34)
- **Problem:**
  - In `CsmWidget.svelte`: `saveFailed` is always in lockstep with `failedPreference !== undefined`; `expanded` is only ever used as `expanded && desktop.current`; `untrack(() => membershipId)` is called twice instead of reusing `savedMembershipId`; `open={modalOpen}` is always `true` inside `{#if currentDialog && modalOpen}`.
  - In `CsmSetupCallBar.svelte`: `call` is unpacked into 3 separate `$derived`s (`callState`, `callStart`, `callEnd`) and guarded twice.
- **Fix:**
  - In `CsmWidget.svelte`: remove `saveFailed` and guard on `failedPreference !== undefined`, replace `expanded` with `showExpanded = $derived(!collapsed && desktop.current)`, reuse `savedMembershipId` at L51, and pass `open` at L263.
  - In `CsmSetupCallBar.svelte`: normalize `validCall` once (with `endMs: Date.parse(call.end)`) and return `validCall` directly from `notice`.

### 11. Cache dynamic `import()` Promise in `GuideHeroVisual.svelte`
- **File:** `src/lib/guides/components/GuideHeroVisual.svelte` (L14–L18)
- **Problem:** Calling `import('./GuideHeroFallback.svelte').then(...)` inside `$derived` creates a new Promise whenever `guide` changes reference, causing `{#await}` to re-enter pending state and unmount/remount `<Fallback>`.
- **Fix:** Cache the Promise at module scope (`fallbackPromise ??= import(...).then((m) => m.default)`), clearing `fallbackPromise = null` in `.catch(...)` so transient chunk-load failures can retry.

### 12. Optimize `measurePill`, `ResizeObserver` init, and `visibleIds` lookup in `GuideToc.svelte`
- **File:** `src/lib/guides/components/GuideToc.svelte` (L47–L64, L95–L106, L129–L131)
- **Problem:**
  - `measurePill` reads `firstLi`/`lastLi` rects before checking `containerRect.height === 0`, and reads `lastLi.getBoundingClientRect()` even when `firstLi === lastLi`.
  - `ResizeObserver` init calls `container.getBoundingClientRect()` twice (L95–L96).
  - Template L131 calls `controller.visibleIds.includes(item.id)` per item ($O(N \cdot M)$).
- **Fix:**
  - In `measurePill`: return `null` on `containerRect.height === 0` before reading child rects, and reuse `firstRect` when `lastLi === firstLi`.
  - Read `width` and `height` from a single `getBoundingClientRect()` call on `ResizeObserver` init (keep box model consistent — do not mix `getBoundingClientRect()` with `entry.contentRect`).
  - Derive `const visibleIdSet = $derived(new Set(controller.visibleIds))` and check `visibleIdSet.has(item.id)`.

### 13. Cache `matchMedia` per spring instance and eliminate per-substep object allocations
- **File:** `src/lib/guides/spring.ts` (L34–L36, L50–L63, L85–L88)
- **Problem:** `prefersReducedMotion()` calls `window.matchMedia(...)` on every `setTarget()` scroll update; the RAF substep loop allocates a new `{ top, height }` object 4–8× per frame.
- **Fix:** Create the `MediaQueryList` once **inside `createBoxSpring()`** (not at module scope, to preserve test isolation) and read `.matches`. Integrate scalar `top` and `height` inside the substep loop (hoisting `dt / config.mass`) and assign `current = { top, height }` once after the loop.

### 14. Remove extra array allocations, $O(n \times m)$ scans, and duplicate DOM queries in `toc.svelte.ts`
- **File:** `src/lib/guides/toc.svelte.ts` (L23–L25, L63–L68, L84–L92, L140, L213, L246)
- **Problem:** `resolveActiveId` allocates `order.filter(...)` just to read `.at(-1)`; `resolveVisibleIds` runs `order.includes(id)` inside `.filter()`; `activate()` calls `getHeadingScrollTop(id)` twice (directly at L213 and again via `scrollToHeading` at L246).
- **Fix:** Use a reverse `for` loop in `resolveActiveId`, build `const orderSet = new Set(order)` once in `observe()` for $O(1)$ checks, and extract `scrollToTop(top, { delayMs })` so `activate()` passes `targetTop` directly.

### 15. Replace recursive component self-import with recursive `{#snippet}`
- **File:** `src/lib/guides/components/GuideInlineNodes.svelte` (L3, L8–L25)
- **Problem:** Self-imports `GuideInlineNodes` and mounts a new Svelte component instance per nested `emphasis`/`strike`/`link` node.
- **Fix:** Replace with a recursive `{#snippet renderNodes(items: readonly GuideInline[])}` inside the component.

### 16. Replace 9-branch icon `{#if}` chain with a typed map
- **File:** `src/lib/guides/components/GuideHeroFallback.svelte` (L53–L71)
- **Problem:** Repeats `<Icon class="size-[42%] text-white/90" weight="light" />` nine times across `{#if}`/`{:else if}`.
- **Fix:** Define `const ICONS = { ... } satisfies Record<GuideIconName, typeof FileTextIcon>` and render `{@const Icon = ICONS[name] ?? FileTextIcon}<Icon class="size-[42%] text-white/90" weight="light" />`.

---

## Low Priority

17. **`src/lib/csm/availability.ts` (L13–L14, L63–L71):** Use `${selection.mode}\0${selection.timeZone}` instead of `JSON.stringify([selection.mode, selection.timeZone])`; capture `const now = Date.now()` once and flatten the duplicated `else this.entries.delete(key)` branch.
18. **`src/lib/csm/time.ts` (L92, L98, L107):** Replace raw `60_000` literals with the existing `MINUTE_MS` constant (L1).
19. **`src/lib/csm/components/CsmBooking.svelte` (L30, L631):** Import `type Availability` from `../availability` instead of re-declaring it; iterate `{#each grouped as [date, daySlots] (date)}` directly without `[...grouped]`.
20. **`src/lib/csm/state/onboarding-preview.svelte.ts` (L28–L34, L54–L61):** Extract a small `private activeEntry(scope, timeZone)` helper shared by `start` and `read`.
21. **`src/lib/csm/state/clock.svelte.ts` (L34–L43):** Wrap the sync-key `$effect` in `if (getSyncKey) { ... }` so no idle effect is registered when omitted.
22. **`src/lib/help/session.svelte.ts` (L23):** Change `private handled = $state(false)` to `private handled = false` (only read imperatively; avoids unnecessary reactive tracking if `considerAutomatic()` is called inside an `$effect`).
23. **`src/lib/help/HelpModal.svelte` (L36, L59):** Simplify `'highlight' in step ? step.highlight : undefined` → `step.highlight` and `isAdmin && 'adminNote' in step` → `isAdmin && step.adminNote`.
24. **`src/lib/guides/components/GuideProse.svelte` (L99–L103, L117–L121), `GuideHeroFallback.svelte` (L25–L43), `GuideHeroVisual.svelte` (L23–L25, L41–L43):** Extract shared `WIDE_FIGURE_CLASS`, use Svelte 5 array `class={[base, ...]}`, and map `accent` gradients via a `Record<GuideAccent, string>`.
25. **`src/lib/guides/markdown.ts` (L29–L41, L148, L190, L224), `frontmatter.ts` (L62–L73), `toc.svelte.ts` (L139–L146):** Hoist duplicated regex literals and reuse `isExternalHref` in `isSafeHref`; trim once in `optionalString` and delegate from `requireString`; collapse the duplicated initial `activeId`/`visibleIds` `if/else` in `observe()`.

---

## Cross-Codebase Follow-Ups (Same Patterns Outside `csm`/`guides`/`help`)

26. **Replace `JSON.stringify([...])` keys in hot loops with delimiter-joined strings**
    - `src/lib/document/search/document-search.ts` (L97–L110, L190)
    - `src/lib/playbook/document-overlay.ts` (L33, L63)
    - `src/lib/playbook/geometry-index.ts` (L314)
    - `src/lib/document/runtime/source.svelte.ts` (L161–L165)
27. **Replace repeated `.includes()` / inline array allocations inside loops and comparators with `Set` / `Map`**
    - `src/lib/document/runtime/resources.svelte.ts` (L531–L558) — build a `Set` for `reserved`/`ranked` and a `Map<string, number>` for `ids` rank indices (eliminating double linear scans `ids.includes(a.id) ? ids.indexOf(a.id) : ids.length` inside `.sort()`).
    - `src/lib/document/pagination/profiler.ts` (L205) — build a `Set(blocks)` (or iterate `measured.keys()` directly without `[...measured.keys()]` + `blocks.includes`).
    - `src/lib/discussions/dom-anchor.ts` (L62, L115) — hoist `new Set(['number', 'separator', 'empty-hit-target'])` to module scope instead of allocating a fresh array on every `[data-document-token]`.
28. **Cache `matchMedia` per session instance in document search**
    - `src/lib/document/search/search-session.svelte.ts` (L252) — avoid calling `window.matchMedia('(prefers-reduced-motion: reduce)')` on every `#scrollToActiveResult()`.

---

## Explicitly Excluded

- **`GuideTocDrawer.svelte` (L19, L42–L48, L62–L65) — keep `pendingScrollId` + `$effect`:** `modalBehavior`'s `$effect` runs before this effect, guaranteeing `element.close()` and `unlockBodyScroll()` finish before `controller.activate()` measures `getHeadingScrollTop(id)` and attaches scroll/touch listeners.
- **`CsmBooking.svelte` (L124–L137) — keep `interactive()` as a function:** `current()` reads non-reactive state (`!root.signal.aborted`, `owner.availability.current()`), so converting it to `$derived` would not invalidate on non-reactive flips and would duplicate logic alongside imperative guards.
- **`markdown.ts` `parseInline` (L76–L144) & `time.ts` `timeZones()` (L85–L90):** `parseGuideMarkdown` runs once at module load on 6 static `.md` files, and `timeZones()` runs once per booking mount (~0.2ms). Negligible runtime impact; skip unless already refactoring those functions.
