# Code Quality & Performance Cleanup (Line-Level)

Concrete, non-architectural improvements across the codebase to eliminate avoidable allocations, O(n²) scans, redundant DOM/layout queries, repeated instantiations, and verbose/dead code.

Items with correctness/invariant traps or low ROI (where a rewrite would add verbosity for negligible gain) are explicitly excluded and documented under [Guardrails & Exclusions](#guardrails--exclusions).

---

## Phase 1 — Interactive DOM & Selection/Highlight Hot Paths

Highest user-facing snappiness impact (pointer move, hover, drag, scroll, keystroke, rAF paint).

### `src/lib/document/selection/`
- **`surface.ts:L109-L181`** — Replace O(T²)/O(C²) per-token/per-cell/per-break `querySelector` loops with one-time `Map` indexing per page (`[data-selection-break-owner]`) and per block (`[data-selection-token-index]`, `[data-source-row][data-source-cell]`). Reuse the per-block token map in the presentation pass (`L160-L181`).
- **`surface.ts:L202-L210`** — In `breakAt`, check `measureSelectionBreak` bounds against `y` before calling `this.live(this.breakPosition(entry))`.
- **`surface.ts:L265-L276`** — In `live()`, check `this.#pageLive(bindings[0].page, entry)` once instead of per binding, and fast-path `bindings.length === 1` without `.map(...).join('')`.
- **`surface.ts:L327-L346`** — Merge the duplicate forward/backward scan loops in `endpoint()` into one loop over `[[step, end], [-step, !end]]`.
- **`surface.ts:L424-L425`** — Check `element.dataset.selectionBreakOwner === undefined` before `Number(...)`.
- **`document-selection.ts:L75-L86`** — Replace the duplicated 7-line reset body in `onNativeStart` with `this.clear(false, false)`.
- **`document-selection.ts:L185-L212`** — Cache the winning page's `DOMRect` in `#hit` instead of calling `page.getBoundingClientRect()` a second time at `L206`.
- **`dom-selection.ts:L233-L248`** — Filter eligible spans *before* sorting in `sourcePointBounds`, drop the redundant `sourceStartKey` check, and precompute `sourceOccurrence` rank once per span instead of calling `closest()` inside `.sort()`.
- **`gesture.ts:L218-L238`** — Check whether `event.key` is `Escape`, a keyboard selection shortcut, or in `NAVIGATION_KEYS` *before* running `isDocumentControl` and `document.querySelector('dialog:modal')`.
- **`model.ts:L308-L350`** — Resolve `target.range.start`/`end` once up front in `legacyTextNavigationGroups`, and resolve each collapsed range once per iteration instead of up to 4×.

### `src/lib/document/highlights/`
- **`controller.ts:L680-L701`** — Rewrite `hitTest` to iterate `page.groups` → `ranges` → `intervals` directly, filter by `(x, y)` bounds and `accept(owner)` first, and track a single `best` element (zero intermediate arrays, no sort).
- **`controller.ts:L1066-L1077`** — In `#schedule`, check `!this.#selectionDirty && !this.#paintDirty.size` and `this.#geometryDirty.size === 0` before calling `#measurementTargets()`, and avoid `[...this.#measurementTargets()].some(...)`.
- **`controller.ts:L1120-L1131`** — Build `intervals` and boundary `rects` with direct `for...of` loops in the rAF paint pass instead of ~6 intermediate spread/`.flatMap`/`.filter` arrays.
- **`controller.ts:L703-L714`** — Replace `[...page.groups.keys()]` in `setHoveredAnnotationId` with `for (const name of page.groups.keys())` + `break`.
- **`controller.ts:L273-L283`** — Check `sameRange(range, record)` *before* `groupRangePages(...)` in `setGroup`.
- **`controller.ts:L848, L858`** — Pass `invalidated` directly to `#refreshPageRanges(invalidated)` instead of constructing `new Set(pages)` twice.
- **`controller.ts:L951-L954`** — Call the existing `samePages(eager, this.#eagerPages)` helper in `#updateEagerPages`.
- **`controller.ts:L774-L777, L1085-L1091`** — Remove the redundant `#stage.contains(...)` re-filtering of native selection ranges between `#schedule`, `#measureSelection`, and `setGroup`.
- **`geometry.ts:L121-L145`** — Track `minTop`/`maxBottom` during the first `getBoundingClientRect()` loop in `selectionTextHit` (1× instead of 3× per region) and lazily `find`/`findLast` on `page.textIndex` only when `clientY` is out of bounds.
- **`geometry.ts:L212, L240`** — Hoist `new Intl.Segmenter(undefined, { granularity: 'grapheme' })` to module scope and reuse a single `Range` across grapheme offsets.
- **`geometry.ts:L370-L428, L586`** — Cache `table -> borderCollapse === 'collapse'` per page, reuse one `Range` per page in `buildLineMaps` (and lazily in `measureRanges`), and extract a small local `pushRects(range)` helper to deduplicate `L397-L408` and `L415-L426`.
- **`geometry.ts:L710-L722`** — Replace `.flatMap()` + 4-way clone/filter in `subtractGroup` with a `next` loop pushing only non-empty sub-pieces.
- **`geometry.ts:L755-L759`** — Compute `left`/`right` in `selectedLineBounds` with one `for` loop instead of `.filter()` + two `.map()`s.
- **`interactions.ts:L130-L149, L224-L232`** — In `#up`, bail on `gesture.dragged || event.button !== 0` before hit-testing. Resolve `this.#stageElementAt(x, y)` once and pass it into `#hit(x, y, element)`, preserving the `.playbook-trigger` fallback even when `!this.#annotationsEnabled()`.

### `src/lib/ui/` & `src/lib/contracts/`
- **`src/lib/ui/interactions.ts:L76-L96, L108-L134`** — Compute `sorted()` once per `trackInteraction()` call instead of per entry (fixes O(n² log n)); guard `this.modalOpen()` (`querySelector('dialog:modal')`) behind `this.entries.size` / `this.shortcuts.size`; replace `[...this.boundaries].filter().map()`, `[...interactions].reverse()`, and 3 consecutive `entries.find(...)` scans with direct loops.
- **`src/lib/ui/floating.ts:L46-L54, L89-L96`** — Iterate `record.removedNodes` directly without `Array.from(...)` inside `watches × records`; add `break` once `disabled = true` on a disabled `<fieldset>`.
- **`src/lib/contracts/state/visible-contracts.svelte.ts:L146-L152, L187`** — Check the cheap `activation` guard *before* `event.target.closest(...)` on `scroll`/`keydown`; replace `![...cards].some(...)` with a `for...of` loop.
- **`src/lib/contracts/snapshot-cache.ts:L744-L751`** — Replace the 3 consecutive `Map`/`Set` spreads (`[...this.flights.values()]`, `[...this.queued]`, `[...this.displaced]`) with direct `for...of` loops.

### Phase 1 Verification
- Re-read every edited diff in Phase 1 to verify: no behavioral drift in `interactions.ts` (`!this.#annotationsEnabled()` fallback & `hoverChecks` counter), `surface.ts` live checks, and `controller.ts` priority tie-breaking.
- Run `npm run check` (or `tsc`) and `npm run test:perf` (since `snapshot-cache.ts` and highlight/overlay perf counters are touched).

---

## Phase 2 — Document Pagination, Composition, Numbering & Ranges

Core document engine hot paths (layout measurement, pagination, diffing, range math).

### `src/lib/document/pagination/`
- **`reconcile.ts:L54-L78`** — Guard the placement comparison loop with `if (same && candidate !== prior)` and `break` on first mismatch; drop dummy `[]` and `.entries()`.
- **`tokenize.ts:L50-L76`** — Hoist `discussion`, `generatedOffset`, and `textSource` out of the token loop; detect line breaks via `charCodeAt(0)` (`10 | 13`) instead of `/[\r\n]/u.test(value)`; assign optional properties directly instead of 4 conditional object spreads per token.
- **`profile-dom.ts:L87-L126`** — Check `!child.matches('span, ins, del')` *before* calling `getComputedStyle(child)`; cache the 8 parent `CSSStyleDeclaration` strings once before the loop; compute `parseFloat(style.lineHeight)` once; replace `[...].every(...)` with direct `!== 0` checks.
- **`profile-dom.ts:L178-L197`** — Iterate `range.getClientRects()` directly in one `for` loop instead of spread + `.filter()` + two `.every()` passes per token; reuse local `token`.
- **`profile-cache.ts:L29-L36, L64-L76`** — Replace `[...profiles].map(...)` and double LRU lookups in `retain()` and `setBatch()` with single-pass `for...of` loops.
- **`profiler.ts:L126-L239`** — Hoist `end` above the lookahead loop and call `this.#batchBudget.limit(lookahead.deadline)` once per iteration (not twice), skipping `new Set([key])` when `cost >= limit`; extract local `ensureCurrent()` for the 5× repeated stale-epoch guard; replace `[...measured.keys()].some(...)` and `blocks.map(...)` tuple array in `retain()`.
- **`prepare.ts:L65-L68, L83-L90, L118-L137`** — Inline `iterateInlineTokens(block.content)` (dropping per-block closure/generator); pass `gapBefore` and `keepWithNext` directly into the initial `fragment` literal instead of cloning it immediately after; accumulate `content` in a loop instead of `.filter().map().join('')`.
- **`paginate.ts:L86-L105, L135-L144, L229`** — Replace 4 `{ ...profile, lines: profile.lines }` narrowing clones with `const exact = profile as ParagraphLayoutProfile;` and merge the duplicate `keepWithNext` / `!exact.lines.length` branches; avoid allocating `[]` + `{}` spread in `accept()`.
- **`incremental.ts:L51-L111`** — Remove 8 redundant `previous` null-checks, optional chains, and `!` assertions after the early `if (!previous) return;` at `L40`.

### `src/lib/document/compose/`, `numbering/`, `ranges.ts`
- **`ranges.ts:L59-L200`** — Extract a private `resolvedRange(index, range)` helper so `validateRange`, `isEmptyRange`, `rangesOverlap`, `containsPoint`, `containsRange`, `localContainer`, `rangeContainers`, `unitsInRange`, and `target*` wrappers resolve each range once instead of 3×–6×; replace `.slice().some()` + `.map()` in `rangeContainers` (`L138-L143`) with a single index loop.
- **`composition-artifacts.ts:L40, L71-L79`** — Replace `JSON.stringify([family, key])` with `` `${family}:${key}` ``; return immediately on `#current.get(key)` hit in `#find` without also querying `#optional`.
- **`compose.ts:L192-L212`** — Short-circuit when `activeConcessions[item.itemId]` is undefined; index `concession-effect` annotations into a `Map` once instead of O(C × A) `.find()`.
- **`compose.ts:L307-L344`** — Iterate `overlay.annotations` and `overlay.boundaries.values()` directly without flattening/mapping arrays.
- **`compose.ts:L391-L410`** — Replace `triggers[selection.kind].find(...)` with an O(1) `prioritized.get(triggerAnnotationId(annotation.origin.itemId))` lookup (after confirming `triggers[selection.kind]` applies no extra filter beyond `target.kind === selection.kind`).
- **`compose.ts:L474-L495`** — In `sourceSlice`, `break` once `unit.position >= end`; collect `cuts` into `[from, to]`, only sort when `cuts.length > 2`, and skip `a === b` instead of `new Set` + `.flatMap()` + `.filter()`.
- **`compose.ts:L530-L540`** — Collapse redundant fields on top of `...base` to `{ ...base, text: before, revision: 'removed' }`.
- **`compose.ts:L661-L682`** — Replace `.slice()` + `.map()` in `renderReadableRedline` with index loops.
- **`compose.ts:L702-L735`** — Pass already-sorted `localChanges` into `resolveContainer` instead of fetching and sorting `patches.get(key)` twice.
- **`compose.ts:L753-L779`** — Deduplicate the identical `change.replacement.some(...)` check.
- **`compose.ts:L793-L837`** — Fast-path `trimAfterNumber` to return `runs` directly when the first run after the number doesn't start with whitespace.
- **`redline-diff.ts:L31-L42, L163-L172, L241-L300`** — Single-pass code-point count in `strongAnchor` without re-running `characters(word)` twice per word; hoist `aKey`, `row`, `nextRow` out of the inner DP loop; avoid `.slice()`/`.filter()` before cheap short-circuits in `wordSubstitution` and guard `retained` behind `if (!nonlexical)`.
- **`structural-changes.ts:L151-L158, L186-L190, L288-L299`** — Hoist loop-invariant `role`; replace `[...body].reverse().find(...)` with `body.findLast(...)`; guard `plan.generated.get(block.blockKey)` instead of allocating `[]` + `.map()` for every block.
- **`numbering.ts:L89-L91, L107-L117, L148-L162`** — Replace `Math.max(...item.labelPattern.map(...))` with a loop; compute `adapt(item.referencePattern)` once instead of 3×; remove temporary tuple arrays and duplicate `validateNumberPattern` in `referenceText`.

### Phase 2 Verification
- Double-check `compose.ts:L391-L410` (`triggers[selection.kind]` invariant), `sourceSlice` sorted-`units` invariant, and `profiler.ts` deadline-check placement.
- Run `npm run verify` (`test:perf` + type checks + production build).

---

## Phase 3 — Document Runtime, Annotations, Search, Discussions & Viewer

### `src/lib/document/runtime/`, `annotations/`, `search/`, `components/viewer/`
- **`runtime/resources.svelte.ts:L267-L279, L304-L307, L553-L557, L644-L650`** — Replace duplicate `candidates.some(...)` with `nextId !== undefined`; replace `.filter().map().find()` with a single loop; precompute rank `Map` instead of `ids.includes()` + `ids.indexOf()` / `#rank.indexOf()` inside `.sort()`.
- **`runtime/source.svelte.ts:L150-L176`** — Remove redundant `blocks.error` / `blocks.data` / `itemsFailed` checks after the early return at `L150`.
- **`annotations/annotation-projection.ts:L408, L417-L419, L454-L455, L521-L522`** — Use a `Set` for `oldRevision.pages`; check `token.dataset.generated` *before* `token.closest('[data-annotation-layer]')`; push into existing `this.tokens` array instead of spreading on every page; reuse already-parsed `Token.visual` instead of re-running `JSON.parse(token.dataset.visualSource)`.
- **`annotations/annotation-anchor.ts:L115-L140, L267`** — Reuse one `Range` across candidate tokens (and short-circuit when `clientX === undefined || clientY === undefined`); hoist `pageNumber(owner)` out of `for (const segment of segments)`.
- **`annotations/review-anchors.ts:L155, L311`** — Reuse the already-measured page rect from `L164` instead of calling `cached.element.getBoundingClientRect()` inside nested loops; avoid `Array.from(...).map(...)` double allocation.
- **`annotations/readable-annotations.ts:L48-L62`** — Compute `pointPosition` and `identity(target)` once per generated text token instead of twice; skip `generatedRanges` when `start === end`; use `else if (token.source)` instead of `if (!token.visualSource && token.source)`.
- **`search/search-session.svelte.ts:L86-L90, L199, L247-L248`** — Cache `getDocumentHighlights(target)` in a local variable; collect `allMatchRanges` during the `L193-L194` loop instead of spreading/filtering/mapping `this.#ranges`; iterate `DOMRectList` directly instead of `Array.from(...).find(...)`.
- **`search/document-search.ts:L147`** — Iterate `this.#entries.values()` directly instead of `[...this.#entries.values()].flatMap(...)`.
- **`components/viewer/DocumentViewer.svelte:L291-L302, L401, L635-L639, L1082-L1096`** — Pick top-priority boundary owner in one pass without `.filter().sort()[0]`; avoid spreading `NodeList` / `Set`s; only compute `fallbackTrigger` when `annotationId == null` and use `.values().next().value` instead of `[...set][0]`.

### `src/lib/discussions/`
- **`dom-anchor.ts:L60-L65, L107, L115`** — Hoist `['number', 'separator', 'empty-hit-target']` to a module-level `Set`; check cheap `dataset.generated` / `!textContent` guards *before* `token.closest(...)`; iterate `querySelectorAll('table')` directly without spreading.
- **`components/DiscussionPanels.svelte:L201-L206, L264-L301, L371-L390`** — Check `if (!range) continue;` *before* `querySelector`; index mounted card nodes once in `measure()` instead of `querySelector` per card; avoid serializing every card's 20k-char `anchor` twice in `measure()`; iterate `getClientRects()` directly instead of `[...range.getClientRects()].filter(...)`.

### Phase 3 Verification
- Review every diff in Phase 3 for subtle Svelte 5 reactivity dependencies (ensure no `$derived`/`$effect` read tracking is accidentally dropped when hoisting or short-circuiting).
- Run `npm run check` and `npm run test:perf`.

---

## Phase 4 — Document Source Validation, Playbook, Data, CSM, Utils, DOCX Import & Convex

### `src/lib/document/source/`
- **`content-validation.ts:L79, L126-L154`** — Replace `['level', 'case', 'minimumDigits'].includes(key)` with `===` checks; fold pre-switch `numbering`/`role`/`anchor` checks into the `paragraph`/`table` cases.
- **`content-wire.ts:L18-L44`** — Hoist `IDENTITY_KEYS` and `new TextEncoder()` to module scope.
- **`source-index.ts:L144-L159`** — Loop `before = blocks[i], after = blocks[i + 1]` instead of `blocks[i - 1]` + `if (!before) continue;`.
- **`validate-source.ts:L101-L142`** — Compute `patternKey` once and only `sequences.set(...)` when `!sequence`; collapse the 3 separate `block.kind` checks and replace `['title', 'heading', 'body'].includes(block.role)` with `!==` checks.
- **`validation-codec.ts:L16-L18, L138-L142`** — Pass precomputed `references` from `certifyValidationFacts` into `encodeValidationFacts` instead of computing `referenceFacts(index)` twice.
- **`validation-source.ts:L33-L92`** — Populate the `Map` directly in `referenceFacts` without spreading/mapping tuples; remove the 4 short-lived array allocations per call in `validateReferenceFacts`.

### `src/lib/playbook/`, `data/`, `buyer/`, `csm/`, `auth/`, `utils/`
- **`playbook/state/template-authoring-session.svelte.ts:L736-L740, L981-L986, L1015, L1191-L1193, L1303-L1305, L1377, L1492`** — Reuse `head.renderKey` instead of calling `.find()` again 4 lines later; precompute rank `Map` instead of 4× `this.ranking.indexOf(...)` inside `.sort()`; index items in a `Map` for retained details instead of O(details × items) `.find()`; eliminate `Set` spread/filter churn; hoist `new TextEncoder()`.
- **`playbook/geometry-index.ts:L213, L269, L314`** — Iterate `Set` directly instead of `[...set].some(...)`; avoid double `JSON.stringify` on `playbookGeometryKey(facts)`.
- **`playbook/selection-conflicts.ts:L44-L47`** — Build `changes` and `groups` in one pass and populate the result `Set` directly.
- **`playbook/replacement-reference-highlights.ts:L16`** — Flatten ranges directly instead of `new Highlight(...[...entries.values()].flatMap(...))`.
- **`playbook/components/ReplacementEditor.svelte:L74, L82-L84, L109, L162, L176`** — Iterate `childNodes` directly without `Array.from(...)`; use `findLast` / reverse index loop instead of `[...snapshot.segments].reverse()` per reference.
- **`playbook/state/template-source.svelte.ts:L618`** & **`contracts/state/editors.svelte.ts:L107`** — Remove redundant `{ ...x, field: x.field }` narrowing/re-specification spreads.
- **`playbook/validation.ts:L114`**, **`data/content-hint-browser.ts:L116`**, **`data/content-hint-codec.ts:L29, L74, L104`** — Hoist `new TextEncoder()` to module scope; remove redundant `[...row.records].filter(...)` spread.
- **`buyer/components/BuyerShell.svelte:L195`** — Avoid double `JSON.stringify` on already-JSON `seller.accountIdentity` / `seller.identity`.
- **`csm/time.ts:L15-L209`** & **`csm/components/CsmBooking.svelte:L113-L122, L631`** — Cache `Intl.DateTimeFormat` instances by key/timeZone (small `Map`), avoid `['year', 'month', 'day'].map(...find...)` per `date()` call, and iterate `grouped` directly in Svelte `{#each grouped ...}` without `[...grouped]`.
- **`auth/state/account-lifecycle.svelte.ts:L95-L103`** — Hoist loop-invariant `this.phase` check out of `for (const editor of this.editors)`.
- **`utils/json-bytes.ts:L8, L41-L49`** — Replace `[8, 9, 10, 12, 13].includes(c)` with direct `===` comparisons; replace `Object.entries(value).filter().reduce()` with a single loop.

### `src/lib/server/docx/import/`
- **`analysis.ts:L87, L161`** — Find max of `bodySizes` in one pass instead of `[...bodySizes].sort(...)[0]`; iterate `value.sizes` directly instead of `[...value.sizes].some(...)`.
- **`format.ts:L48-L52, L76-L88, L129-L232`** — Hoist the 6-element tuple array and inline `.includes()` arrays to module constants; cache `child(...)` and `Number(indent)`/`Number(hanging)` locals; replace `.map(...).findLast(...)` and `[...styles.values()].find(...)` with direct loops; index `tblStylePr` children once per style in `table()`.
- **`document.ts:L112, L140-L145, L311-L320, L373-L414`** — Hoist inline tag arrays and `new Set([...])`s out of recursive `walk()` and table/row/cell loops; replace `.map(...).findLast(...)` with a reverse loop.
- **`docx.ts:L173, L195-L199, L249`** — Hoist `new TextEncoder()` and inline tag arrays out of recursive `walk()`.
- **`numbering.ts:L50-L60, L100, L285, L438-L446`** — Hoist the style `Map` to module scope; call `val(child(definition, 'numFmt'))` once; use a reverse loop instead of `[...group].reverse()`; replace `Math.max(...group.map(...))` and `new Map([...groups].map(...))` with direct loops.
- **`canonical-numbering.ts:L48, L67-L69, L84, L126-L139`** — Hoist inline `.includes()` arrays and build `Map`s directly.
- **`references.ts:L78-L79, L266-L272, L314`** — Hoist `new RegExp(...)` outside `for (const extra of ['', prefix])`; eliminate double `Map.has()`/`get()` and duplicate `key.toLowerCase()` in `lookup()`; check `label` and `endLabel` directly without allocating `[label, ...(endLabel ? [endLabel] : [])]`.

### `src/convex/`
- **Hoist `new TextEncoder()` to module scope** across the 15 sites (`templates/lib/sourceStorage.ts:L13`, `templates/lib/versionWrites.ts:L83,321`, `platform/operator.ts:L191,314`, `platform/operationReceipts.ts:L33`, `platform/lib/contentOmission.ts:L44`, `discussions/lib/service.ts:L12`, `buyer/links.ts:L92`, `buyer/activity.ts:L37`, `hubspot/lib/api.ts:L266`, `hubspot/lib/records.ts:L71`, `hubspot/recipients.ts:L157`, `hubspot/oAuth.ts:L28`, `accounts/invitationLinks.ts:L7`, `email/lib/loops.ts:L86`).
- **Use `bytesToHex` from `@noble/hashes/utils.js`** instead of hand-rolled `[...bytes].map(...).join('')` in `platform/lib/contentOmission.ts:L44-L46`, `platform/operationReceipts.ts:L32-L35`, `templates/lib/sourceStorage.ts:L22`, `templates/setup.ts:L297-L300,394`, `hubspot/sender.ts:L299-L302`.
- **Drop redundant `validateOperationId(opId)`** immediately before `actionKey()` / `scopedKey()` (which already validates it) across the 12+ call sites (`discussions/lib/commands.ts`, `contracts/contracts.ts`, `contracts/lib/saving.ts`, `contracts/approvals.ts`, `exports/contracts.ts`, `hubspot/quotes.ts`, `hubspot/deals.ts`, `buyer/links.ts`).
- **`contracts/lib/saving.ts:L92-L164`** — Resolve selected concession options once into a `Map` (eliminating 2nd/3rd linear `.find()` scans and the redundant `!isRepItem(item)` checks at `L112, L163`).
- **`templates/lib/versionWrites.ts:L181, L192`** — Reuse `hasRepInstructions` instead of recomputing `captured.items.some(...)`.
- **`accounts/clerk.ts:L90-L93`** — Group `records` by `clerkId` once instead of scanning all `records` per batch.
- **`accounts/lib/auth.ts:L10, L54`** & **`buyer/links.ts:L68`** — Drop `{ ...x, field: x.field }` TS-narrowing clones.
- **`hubspot/lib/api.ts:L318`** — Hoist the 4-element category array to a module-level `Set` outside the nested association loop.

### Phase 4 Verification
- Verify Convex changes follow `src/convex/_generated/ai/guidelines.md` (no validator or behavior regressions).
- Run `npm run verify` (full perf suite + type checks + production build).

---

## Guardrails & Exclusions

Do **not** apply the following changes from the initial audit:

1. **`src/lib/document/source/immutable-source.ts:L47-L49`** — Never replace `Object.fromEntries(entries)` with `copy[key] = child` on `{}`: if `key === '__proto__'`, assignment invokes the prototype setter instead of creating an own data property.
2. **`src/lib/document/source/immutable-content.ts:L86-L97`** — Keep reading `descriptor.value` rather than destructuring `content` directly; it provides TOCTOU safety against `Proxy` getters.
3. **`src/lib/document/source/immutable-content.ts:L164-L187` (`trim()`)** — Skip rewriting `trim()`: it roughly doubles the method's length for a small-map cache eviction off the hot path.
4. **`src/lib/document/pagination/profiler.ts:L175-L182`** — Do not hoist `this.#batchBudget.limit(lookahead.deadline)` *outside* the loop (it reads `performance.now()`); calling it once per iteration instead of twice is safe.
5. **`src/lib/document/source/storage-limits.ts:L13-L15`**, **`src/lib/document/numbering/number-pattern.ts:L44-L61`**, **`src/lib/document/source/content-wire.ts:L41-L44` (hex loop)**, and **`.entries()` → index loops** — Low ROI; skip to avoid adding verbosity for negligible gain.
