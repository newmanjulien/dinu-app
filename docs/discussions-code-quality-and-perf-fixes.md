# Discussions & Cross-Codebase Code Quality and Performance Fixes

Actionable summary of line-level performance and simplification fixes identified during the audit of `src/lib/discussions/` (all 22 files), plus recurring instances of the same patterns found elsewhere in `src/lib/`.

Items explicitly excluded:
- **Do not remove** the wrapper `<div>` around `<MessageComposer>` in `src/lib/discussions/components/DiscussionPanels.svelte:L643` — `DocumentPanelBody` uses `flex flex-col gap-3`, so unwrapping `MessageComposer`'s top-level siblings would add an extra `12px` gap on top of their own margins.
- **Skip standalone churn** on click-rate / tiny-N micro-optimizations (`delete-confirmation.svelte.ts` in-place mutation, `visible-message.ts:L81-L82` double `performance.now()`, `anchors.ts:L279-L289` `Set` diff, `annotation-rail-layout.ts:L90` `.map()`, `DiscussionThread.svelte:L26` `.slice()`). Only fold these in if already editing those lines.

---

## Part 1: `src/lib/discussions/` — High Priority

### 1. Replace O(n²) `querySelector` loops in `DiscussionPanels` with a `cardNodes` `Map`
- **Category:** Performance
- **Locations:**
  - `src/lib/discussions/components/DiscussionPanels.svelte:L201-L206`
  - `src/lib/discussions/components/DiscussionPanels.svelte:L295-L297`
  - `src/lib/discussions/components/DiscussionPanels.svelte:L421`
  - `src/lib/discussions/components/DiscussionPanels.svelte:L439`
  - `src/lib/discussions/components/DiscussionPanels.svelte:L521-L526`
- **Problem:** Both the highlight sync `$effect` and the rAF `measure()` loop call `querySelector('[data-discussion-card="..."]')` inside a loop over all cards, even though `observeCard` already receives each card's `HTMLElement` on mount.
- **Fix:** Pass the card ID into `observeCard` (e.g., `use:observeCard={thread.id}` and `use:observeCard={'composer'}`), store nodes in `const cardNodes = new Map<string, HTMLElement>()` (updating on `update` and deleting on `destroy`), and replace the `querySelector` calls with `cardNodes.get(card.id)`.

### 2. Share a single `ResizeObserver` across all discussion cards
- **Category:** Performance
- **Location:** `src/lib/discussions/components/DiscussionPanels.svelte:L521-L526`
- **Problem:** `observeCard(node)` allocates a new `ResizeObserver(schedule)` per card.
- **Fix:** Create a single shared `ResizeObserver(schedule)` for the rail, call `cardObserver.observe(node)` in `observeCard`, `cardObserver.unobserve(node)` in `destroy`, and `cardObserver.disconnect()` in `onDestroy`.

### 3. Precompute card signatures outside the rAF `measure()` loop
- **Category:** Performance
- **Locations:**
  - `src/lib/discussions/components/DiscussionPanels.svelte:L119-L136`
  - `src/lib/discussions/components/DiscussionPanels.svelte:L264-L266`
  - `src/lib/discussions/components/DiscussionPanels.svelte:L285`
- **Problem:** Every rAF `measure()` call runs `JSON.stringify` over the entire `cards` list (`L264-L266`) and then runs `JSON.stringify` again per card (`L285`).
- **Fix:** Compute each card's `signature` inside the `cards` `$derived` (`L119-L136`) and derive `cardSignature` from those precomputed strings (`cards.map((c) => c.signature).join('\n')`), removing all `JSON.stringify` work from `measure()`.

### 4. Eliminate reactive over-invalidation and redundant `resolved` `Set` in `measure()`
- **Category:** Performance
- **Locations:**
  - `src/lib/discussions/components/DiscussionPanels.svelte:L68-L70`
  - `src/lib/discussions/components/DiscussionPanels.svelte:L257-L259`
  - `src/lib/discussions/components/DiscussionPanels.svelte:L323-L325`
  - `src/lib/discussions/components/DiscussionPanels.svelte:L596`
- **Problem:** Every `measure()` tick unconditionally allocates new `Set` instances for `resolved` and `positioned` and reassigns `positions`, invalidating every card even on no-op frames. `resolved` duplicates `ranges.keys()`.
- **Fix:**
  - Drop `resolved` and pass `orphaned={!ranges.has(thread.id)}` at `L596` (note: `ranges` updates synchronously in `$effect`, which also avoids a 1-frame orphaned flash before rAF).
  - Only reassign `positions` when keys or values actually differ from the previous `positions`.
  - **Invariant to preserve:** `positioned` intentionally lags `positions` by one frame (`positioned` is built from the *previous* `positions` keys before `positions = packed.placements`) so newly mounted cards snap to their initial `y` instead of animating from `0px`. Keep that 1-frame lag, and only reassign `positioned` when the previous `positions` key set differs from `positioned`.

### 5. Stop allocating a new `viewer` object on every read in `DiscussionSession`
- **Category:** Performance
- **Location:** `src/lib/discussions/state/session.svelte.ts:L197-L206`
- **Problem:** `get viewer()` runs `{ ...viewer, name: this.buyerName() || 'Buyer' }` on every access for buyers, and `get viewerKey()` reads `this.viewer?.key`, allocating a new object on every `viewerKey` read across every `DiscussionMessage`.
- **Fix:**
  - In `get viewerKey()`, read `(this.isSeller ? this.feed.viewer : this.viewerIdentity)?.key` directly (zero allocation).
  - Make `viewer` a `$derived` (or return `viewer` as-is when `viewer.name === (this.buyerName() || 'Buyer')`) so buyers receive a referentially stable object.

### 6. Skip offscreen text nodes and remove per-word array allocation in `observeVisibleMessage`
- **Category:** Performance
- **Location:** `src/lib/discussions/visible-message.ts:L47-L72`
- **Problem:** Walks every text node and runs `matchAll(/\S+/gu)` + `getClientRects()` + up to 3 `elementFromPoint()` calls per word even when the entire text node is clipped outside `[left, right] x [top, bottom]`. Also allocates a 3-element array and closure per visible word fragment at `L65-L67`.
- **Fix:**
  - Before `matchAll`, check `range.selectNodeContents(node)` and `const nodeRect = range.getBoundingClientRect()`; `continue` if `nodeRect.right <= left || nodeRect.left >= right || nodeRect.bottom <= top || nodeRect.top >= bottom`.
  - Replace `[...].some(...)` at `L65-L67` with a direct `||` chain.

### 7. Stop scanning remaining document tokens after passing `range` in `captureDiscussionAnchor`
- **Category:** Performance
- **Location:** `src/lib/discussions/dom-anchor.ts:L126-L151`
- **Problem:** Iterates through every entry in `entries` (all document tokens by default) even after passing the end of `range`.
- **Fix:** Because `entries` is in document order and a DOM `Range` is contiguous, break out of the loop as soon as `range` stops intersecting after `start` is found (`if (!range.intersectsNode(token)) { if (start) break; continue; }`), and also `break` after handling `token.contains(range.endContainer)` (before any `from >= to` `continue`, in case `endOffset === 0`).

---

## Part 2: `src/lib/discussions/` — Medium Priority

### 8. Reorder `orderedLayoutItems` in O(n) and avoid single-item group allocations
- **Category:** Performance / Simplification
- **Location:** `src/lib/discussions/annotation-rail-layout.ts:L26-L45`
- **Problem:**
  - `L26-L30` builds a tuple array + `Map`, copies `[...items]`, and runs O(n log n) `.sort()` with 2 Map lookups per comparison when `orderedIds` already matches `items`.
  - `L34-L45` allocates a `{ anchorTop, items: [item] }` group object for every line, uses `Math.abs` on an ascending-sorted array, then `flatMap`s and sorts size-1 groups.
- **Fix:**
  - Reorder in O(n) via a `Map<string, AnnotationRailLayoutItem>` (deleting matched entries to reject duplicate IDs).
  - Walk `sortedItems` with `groupStart`/`i` indices and only sort sub-ranges with length > 1.

### 9. Avoid forced synchronous layout read in `textarea-autosize` `ResizeObserver`
- **Category:** Performance
- **Location:** `src/lib/discussions/textarea-autosize.ts:L13`, `L28-L33`
- **Problem:** The `ResizeObserver` callback ignores `entries` and reads `element.offsetWidth` on every height-only keystroke resize, triggering a forced reflow just to find width didn't change.
- **Fix:** Read width from `entries[0]` (`entry?.borderBoxSize?.[0]?.inlineSize ?? entry?.contentRect.width ?? element.offsetWidth`).
- **Invariant to preserve:** `element.offsetWidth` is a rounded integer while `borderBoxSize`/`contentRect` are subpixel floats. Initialize `observedWidth` as `number | undefined` (or using the same unit) so the first observer callback doesn't trigger a spurious mismatch resize.

### 10. Deduplicate `blockKeys` and `partBlockOrdinal` calls in `extractFootprint`
- **Category:** Performance / Simplification
- **Location:** `src/lib/discussions/anchors.ts:L199-L216`, `L255`
- **Problem:** Maintains both `blockKeys: string[]` and `seenBlocks: Set<string>` (even though `Set` preserves insertion order), and calls `partBlockOrdinal` on every part even though it only depends on `part.blockKey`.
- **Fix:** Remove `blockKeys` (return `[...seenBlocks]` at `L255`) and move `partBlockOrdinal` + `blockSpanStart`/`blockSpanEnd` updates inside `if (!seenBlocks.has(part.blockKey))`.

### 11. Hoist clipping overflow set and add early exit in `visible-message.ts`
- **Category:** Performance
- **Location:** `src/lib/discussions/visible-message.ts:L28-L42`
- **Problem:** Runs two regex tests per ancestor every 100ms and continues walking ancestors even after the clipped rect becomes empty.
- **Fix:** Hoist `const CLIPPING_OVERFLOW = new Set(['auto', 'scroll', 'hidden', 'clip'])` to module scope and add `if (right <= left || bottom <= top) return false;` inside the ancestor loop.

### 12. Hoist constants and avoid `NodeList` spread in `dom-anchor.ts`
- **Category:** Performance / Simplification
- **Location:** `src/lib/discussions/dom-anchor.ts:L61-L62`, `L107`, `L111-L116`
- **Problem:** Allocates `['number', 'separator', 'empty-hit-target']` per token/text node, duplicates `'[aria-hidden="true"],del,[data-revision="removed"]'`, and spreads `scope.querySelectorAll('table')` into a temporary array.
- **Fix:** Hoist `IGNORED_GENERATED = new Set(...)` and `HIDDEN_SELECTOR` to module scope, and replace `[...scope.querySelectorAll('table')].some(...)` with a `for (const table of scope.querySelectorAll('table'))` loop.

### 13. Return a shared `EMPTY_THREADS` constant in `DiscussionReadState.threads`
- **Category:** Performance
- **Location:** `src/lib/discussions/state/read-state.svelte.ts:L34-L36`
- **Problem:** Allocates a fresh `[]` on every read when unauthorized or unloaded, breaking referential equality for downstream `$derived`s.
- **Fix:** Hoist `const EMPTY_THREADS: DiscussionList['threads'] = [];` and return it.

### 14. Clean up key generation and batch lookup in `DiscussionReads`
- **Category:** Performance / Simplification
- **Location:** `src/lib/discussions/state/reads.svelte.ts:L38`, `L57-L68`
- **Problem:** Uses `JSON.stringify(message)` for a two-field key, repeats `epoch === this.epoch` per item, and runs `eligible.some(...)` inside the resolution loop.
- **Fix:** Use `` `${message.messageId}:${message.revision}` `` at `L38`, compute `const sameEpoch = epoch === this.epoch` once before/after `await send(...)`, and store eligible items in a `Set` for O(1) lookup at `L67`.
- **Invariant to preserve:** Do **not** `return` early when `epoch !== this.epoch` — `item.resolve(false)` must still execute for every pending item so callers awaiting `seen()` never hang.

### 15. Remove unused `$derived` subscription to `activeComposer` in `DiscussionRootCard`
- **Category:** Performance
- **Location:** `src/lib/discussions/components/DiscussionRootCard.svelte:L26`, `L44`
- **Problem:** `const composer = $derived(session.replyComposer(thread.id))` subscribes every card in the document to `session.activeComposer`, even though `composer` is only read inside the `activateReply` click handler.
- **Fix:** Remove `L26` and read `session.replyComposer(thread.id)?.busy` directly inside `activateReply`.

### 16. Remove unnecessary array/Map allocations in `DiscussionPanels` `ranges` `$effect` and `selectionChanged`
- **Category:** Performance / Simplification
- **Locations:**
  - `src/lib/discussions/components/DiscussionPanels.svelte:L175-L185`
  - `src/lib/discussions/components/DiscussionPanels.svelte:L371-L377`
  - `src/lib/discussions/components/DiscussionPanels.svelte:L388-L391`
- **Problem:**
  - `L177-L183` uses `items.flatMap(...)` (allocating a wrapper array per card and calling `index()!` per iteration) and allocates a fresh `new Map()` even when `ranges` is already empty.
  - `L371-L377` allocates `[...range.getClientRects()].filter(...)` just to check existence (`first` and `last` are unused).
  - `L389-L390` allocates two arrays just to grab the last non-empty rect.
- **Fix:**
  - Build `next` with a `for` loop and hoisted `const domIndex = index()`, and skip reassigning `new Map()` when `ranges.size === 0`.
  - Check existence with a `for` loop + `break` at `L371-L377`.
  - Iterate `range.getClientRects()` backwards from `length - 1` to `0` at `L388-L391`.

### 17. Merge duplicate `$effect`s on `current(pending)` in `DiscussionLayer`
- **Category:** Performance / Simplification
- **Location:** `src/lib/discussions/components/DiscussionLayer.svelte:L63-L65`, `L97-L105`
- **Problem:** Two separate `$effect`s both track `pending` and call `current(pending)` (which linearly scans `session.threads`).
- **Fix:** Combine into a single `$effect` that clears `pending` when `!current(request)` and activates `panels` when mounted.

### 18. Deduplicate submit lifecycle, teardown, and lock guards in `DiscussionSession`
- **Category:** Simplification
- **Locations:**
  - `src/lib/discussions/state/session.svelte.ts:L231-L245`
  - `src/lib/discussions/state/session.svelte.ts:L268-L297`
  - `src/lib/discussions/state/session.svelte.ts:L321-L433`
  - `src/lib/discussions/state/session.svelte.ts:L590-L661`
- **Fix:**
  - Extract a private `runComposerSubmit(...)` helper shared by `submit`, `submitReply`, and `submitEdit`.
  - Extract a private `clearSessionState()` helper shared by `setActive(false)` and `resetAfterDeauthorize()`.
  - Add `private get composerLocked()` for `Boolean(this.activeComposer?.busy || this.activeComposer?.awaitingConfirmation)` (currently repeated 9 times).
  - Collapse `L238-L242` into `(composer.kind === 'create' ? id !== 'composer' : composer.threadId !== id)`.

### 19. Remove dead `writeBlocked` prop from `MessageComposer` and `ReplyComposer`
- **Category:** Simplification
- **Locations:**
  - `src/lib/discussions/components/MessageComposer.svelte:L17`, `L37`, `L48`, `L79`
  - `src/lib/discussions/components/ReplyComposer.svelte:L9`, `L19`, `L33`
- **Problem:** No caller anywhere in `src/` or `tests/` passes `writeBlocked`.
- **Fix:** Delete the prop and its checks from both components.

### 20. Drop redundant `card.key` alias and `cards.find(...)` in `DiscussionPanels`
- **Category:** Simplification / Performance
- **Location:** `src/lib/discussions/components/DiscussionPanels.svelte:L121-L122`, `L129-L130`, `L289-L306`
- **Problem:** `card.key` is always identical to `card.id`, and `L305` runs `cards.find((card) => card.id === session.selected)?.key` just to get `session.selected` back.
- **Fix:** Remove `card.key` and use `card.id` / `session.selected` directly.

---

## Part 3: `src/lib/discussions/` — Low Priority Cleanups

- **`src/lib/discussions/dom-anchor.ts:L32, L63, L76-L86, L152`**: Pass `token.textContent` into `tokenRun` instead of reading it twice; only call `map.set(key, list)` when inserting a new array; replace `quote.trim() && quote.length <= 20_000` with `validDiscussionText(quote)` from `./limits`.
- **`src/lib/discussions/anchors.ts:L17-L35`**: Hoist `validPoint` to module scope and reuse `validDiscussionText(anchor.quote)`.
- **`src/lib/discussions/focus-composer.ts:L55-L57, L83, L94`**: Remove the trivial `click()` wrapper and pass `finishPointerActivation` directly to `addEventListener`/`removeEventListener`.
- **`src/lib/discussions/state/read-state.svelte.ts:L55-L58, L81-L147`**: Extract a `clearTimers()` helper for the duplicated 4-line cleanup, remove dead `clearTimeout` at `L118-L119`, and factor `!this.active || generation !== this.generation` into a local `isCurrent()` closure in `start()`.
- **`src/lib/discussions/state/session.svelte.ts:L3, L31-L62, L401-L422, L460-L480, L663-L692`**: Share a base composer state type; deduplicate `begin()`'s `selectedThread`/`loadViewer` lines; throw `DiscussionRequestError` directly in `buyerRequest()` instead of throw-catch-rewrap; use imported `DiscussionMessage` instead of `Infer<typeof import(...)>` in `deleteMessage` and remove its unused `threadId` parameter (updating the single caller in `DiscussionMessage.svelte:L138`); simplify `L686-L690` to `composer.kind !== 'create'`.
- **`src/lib/discussions/components/DiscussionMessage.svelte:L65-L66, L176, L256-L286`**: Remove redundant `session.active && session.authorized` (already checked inside `actorCurrent()`); use `session.viewerKey` at `L176`; use `querySelectorAll<HTMLButtonElement>('button:not(:disabled)')` and simplify the 4 Tab-trap branches into 2; remove the redundant wrapper `<div>` at `L282-L286`.
- **`src/lib/discussions/components/DiscussionPanels.svelte:L91, L241, L338, L592-L614, L622-L623`**: Use `session.readOnly` at `L91`; pass `schedule` directly at `L241`; remove redundant `if (!active) toolbar = null;` at `L338`; extract a shared `handleActivate` function instead of two inline closures per thread; remove redundant `{#key thread.id}` inside the keyed `#each` at `L600`; simplify `canRead={active && !obscured}` to `canRead` at `L604`; drop `{@const composer = visibleComposerCard}` at `L623`.
- **`src/lib/discussions/components/DiscussionLayer.svelte:L37, L108-L116, L138-L144`**: Use `$state.raw<DiscussionPanels>()` for `panels`, and extract a small `selectionInDocument()` helper for the duplicated `window.getSelection()` + `documentRoot.contains(...)` check.
- **`src/lib/discussions/components/MessageComposer.svelte:L27, L48`**: Replace inline `import('../state/session.svelte').DiscussionAuthor` with a top-level `import type`, and change `let canSubmit` to `const`.

---

## Part 4: Same Patterns Found Outside `src/lib/discussions/`

### 1. Getters allocating fresh arrays/Sets on every read
- **`src/lib/data/state/read-paginated-query.svelte.ts:L419-L421`**: `get results()` returns a fresh `[]` on every read when loading/rejected. Hoist a shared `EMPTY_RESULTS` constant (same fix as `DiscussionReadState.threads`).
- **`src/lib/document/runtime/renderer.svelte.ts:L261-L263`**: `get retainedPageCount()` spreads both arrays and allocates a `new Set(...)` on every read. Count unique pages without intermediate spread arrays (or derive/cache it).

### 2. `ResizeObserver` ignoring `entries` and forcing layout reads
- **`src/lib/guides/components/GuideToc.svelte:L95-L106`**: Calls `container.getBoundingClientRect()` twice back-to-back on mount (`L95-L96`) and again inside the `ResizeObserver` callback (`L98`) instead of reading dimensions from `entries[0]`.

### 3. Per-token/loop array allocations and unhoisted `Intl.Segmenter` in document geometry
- **`src/lib/document/pagination/profile-dom.ts:L178-L180`**: Allocates `[...range.getClientRects()].filter(...)` inside a per-token loop.
- **`src/lib/document/highlights/geometry.ts:L205, L212-L218`**:
  - `L205`: `Array.from(caret.getClientRects()).some(insideBand)` allocates an array on caret checks; use a plain `for (const rect of caret.getClientRects())` loop.
  - `L212`: `new Intl.Segmenter(undefined, { granularity: 'grapheme' })` is instantiated inside the function instead of hoisted to module scope.
  - `L216-L218`: `container.texts.slice(i + 1).find(...)` and `container.texts.slice(0, i)...` allocate two sub-arrays per presentation entry inside the loop over `container.texts`; scan with index loops instead.

### 4. Hot-path `JSON.stringify` keys and deep-equality checks
Replace `JSON.stringify` on fixed scalar/ID tuples and hot paths with template-string keys or direct structural comparisons where delimiter collisions aren't a concern:
- **Hot document composition / search / overlay keys:** `src/lib/document/compose/compose.ts:L232-L979`, `src/lib/document/search/document-search.ts:L97-L190`, `src/lib/document/annotations/annotation-projection.ts:L192`, `src/lib/playbook/document-overlay.ts:L33, L63`.
- **Deep equality via double `JSON.stringify`:** `src/lib/document/runtime/types.ts:L68`, `src/lib/data/content-manifest.ts:L168`.
- **Reactive dirty-checking `$derived`/`$effect` keys** (audit whether structural/reference checks or lighter keys suffice): `src/lib/buyer/components/BuyerDocument.svelte:L95-L102`, `src/lib/contracts/components/ContractCommentsView.svelte:L76, L111`, `src/lib/document/components/render/ReviewTags.svelte:L56`, `src/lib/integrations/components/HubSpotDealPicker.svelte:L67, L99`, `src/lib/integrations/state/hubspot-deals.svelte.ts:L63-L197`.
