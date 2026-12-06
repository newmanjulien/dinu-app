# Playbook & Codebase Line-Level Fixes

Actionable summary of line-level performance and code-shortening fixes from:
1. A full 40-file audit of `src/lib/playbook/`.
2. A codebase-wide scan for the same recurring anti-patterns outside `src/lib/playbook/`.

All items below are implementation-level changes (no architectural redesigns or module restructuring). Items with poor readability/value trade-offs are excluded and listed in [Intentionally Skipped](#intentionally-skipped).

---

## Part 1: `src/lib/playbook/`

### 1A. Model, Structure, Content & Validation

- **`src/lib/playbook/structure-codec.ts:70-77`** (`perf`) — Replace `equalItemStructure`'s 2× binary `encodeStructure` serialization with direct field comparisons (`a === b` fast-path + `sameSourceTarget`), eliminating buffer/slice/`TextEncoder` allocations and exiting on first mismatch.
- **`src/lib/playbook/validation.ts:62-68`** (`perf`) — In `validateTriggers`, replace `triggers.entries()` and `triggers.slice(0, i)` (O(n²) array copying) with plain indexed `for (let i = 0; ...)` / `for (let j = 0; j < i; j++)` loops.
- **`src/lib/playbook/validation.ts:79-87`** (`perf + shorten`) — In `validateChangeGeometry`, hoist `change.target.kind !== 'boundary'` before `targetContainers(index, change.target).some(...)` so boundary targets skip container computation and allocation.
- **`src/lib/playbook/validation.ts:114`** (`perf`) — Hoist `const textEncoder = new TextEncoder()` to module scope instead of instantiating per `validateTemplateItemContent` call.
- **`src/lib/playbook/validation.ts:118-131`** (`perf + shorten`) — In `validateTemplateItemContent`, extract a zero-allocation `validateTargetOffsets(target)` helper to avoid the 4+ intermediate arrays (`[...target, ...flatMap(...map(...))]`, `[start, end]`), and replace `unique(new Set(), item.trigger.id, 'Trigger ID')` with `if (!isValidPlaybookId(item.trigger.id)) throw ...`.
  - *Watch out:* Keep the offset check before line 131 (do not merge it into the later concession loop on lines 140–148) so `PlaybookValidationError` precedence stays identical.
- **`src/lib/playbook/validation.ts:39-51`** (`perf`) — In `validateConcessionUpdate`, early-return when `!saved.concessions.length || !proposed.concessions.length`, and populate the `Map` with a `for` loop instead of `saved.concessions.map(...)`.
- **`src/lib/playbook/structure.ts:28-37`** (`perf`) — In `changeStructure`, merge `replacement.filter(...).length` and `hasMeaningfulReplacement(replacement)` into a single zero-allocation `for` loop.
- **`src/lib/playbook/model.ts:35-41`** (`perf + shorten`) — In `sameSelection`, add `if (a === b) return true;` and iterate `Object.keys(a)` directly instead of also allocating `Object.entries(a)`.
- **`src/lib/playbook/content.ts:70-86`** (`perf + shorten`) — In `equalConcession`, use `sameReplacementAtoms` (from `../document/compose/replacement-content`) instead of manually comparing atoms.
- **`src/lib/playbook/item-content-predicates.ts:12-14`** (`perf + shorten`) — In `isValidPlaybookId`, change `value.trim().length > 0 && value === value.trim()` to `value.length > 0 && value.trim() === value`.
- **`src/lib/playbook/content-validation.ts:28-87`** (`perf + shorten`) — Add local `nonBlank` and `playbookId` predicates, drop the redundant `object(value.trigger.target)` check on line 48 (already verified by `validSourceTarget`), and pass `value` directly to `hasRepItemContent` instead of allocating a wrapper object.

### 1B. Geometry, Conflicts, Overlays & References

- **`src/lib/playbook/reference-recognition.ts:18-19, 115-156`** (`perf + shorten`)
  - Replace the eager `Map<number, Match[]>` + `.sort()` precomputation across every offset with a lazy `longestMatchAt(text, start)` helper (~12 lines saved, skips interior offsets of matched references).
  - Replace per-character `nextCharacter` + `appendText` on unmatched chars with a `textStart` cursor that flushes `text.slice(textStart, cursor)` once per plain-text span.
  - Replace `text.slice(first.end).match(rangeSeparator)` with a sticky `/uy` regex (`rangeSeparator.lastIndex = first.end`), and replace `text.slice(0, start)` in the `referenceIntroducer` check with a bounded backward whitespace scan + slice.
  - *Watch out:* Derive the lookback window from the introducer word list (or use a generous constant like `16`) rather than hardcoding `9`.
- **`src/lib/playbook/geometry.ts:37-48, 68-95`** (`perf`) — In `triggersIntersect` and `changeTriggerOwner`, validate each text range once, resolve `pointPosition` once, and compare numeric positions directly (and replace `triggers.filter(...)` in `changeTriggerOwner` with a single loop tracking `owner`/`ambiguous`).
  - *Watch out:* Preserve empty-range boundary semantics (insertions at range start/end) and `trigger-boundary` vs `ambiguous-owner` error precedence.
- **`src/lib/playbook/geometry-index.ts:172-188, 213-226, 245-248, 268-272`** (`perf + shorten`)
  - Replace `[...(this.triggerIds.get(trigger.id) ?? [])].some(...)` at both sites with a zero-allocation `hasOtherTriggerId` helper.
  - Add a `collectCandidates(buckets, range, out, exclude)` helper to avoid 2–4 chained `Set`/`flatMap`/`filter` allocations per validation call, and short-circuit on the first intersecting trigger in `validateTriggersReplacing` instead of building the full array and taking `[0]`.
- **`src/lib/playbook/conflicts.ts:17-28, 37-47, 88-95, 118`** (`perf + shorten`)
  - In `changeFootprint`, compute `pointPosition(...) * 2` directly after `targetContainers` validates text targets (eliminates 2 redundant `validateTarget`/`validateRange` calls).
  - Collapse `footprintsConflict` from 11 lines to 3 (the `xInsertion && yInsertion` branch is subsumed by the `xInsertion` branch).
  - In `sortFootprints`, guard `left < middle` / `right < end` before reading `source[left]` / `source[right]` (avoids out-of-bounds reads / V8 deopt), and replace `changes.entries()` on line 118 with an indexed `for` loop.
- **`src/lib/playbook/selection-conflicts.ts:7-17, 38-49`** (`perf`) — Replace `flatMap`s in `selectedItems` and `activeConflicts` with plain `for` loops, early-return `[]` when `active.length < 2`, and populate `itemIds` without `[...conflicts].map(...)`.
- **`src/lib/playbook/overlay-impact.ts:41-47, 64, 78-85, 104-106`** (`perf`) — Skip `.find()` when `selection[item.itemId]` is `undefined`; move `replacementParagraphs(change.replacement)` inside `if (change.target.kind === 'text')`; guard `targetContainers` in `textRangeOverlapsImpact` with `if (impact.removedBlocks.size)`.
- **`src/lib/playbook/source-picking.ts:80-141, 160-164, 190-196`** (`perf + shorten`) — In `hasBreakItems`, collect shared `afterBlockKey`s into a `Set` once outside the loop instead of calling `shareBoundaryBreak` per boundary; in `evaluateSecondarySelection`, run the cheap local `triggersIntersect` check before the geometry-index / `hasBreakItems` scans; extract `deny(issue)` and `sameBreak(context, a, b)` helpers (~15–20 lines saved).
- **`src/lib/playbook/document-overlay.ts:57-73`** (`perf + shorten`) — Replace nested `flatMap`s in `documentAnnotations` with a plain `for` loop starting at `i = 1`.
- **`src/lib/playbook/replacement-reference-highlights.ts:8-18`** (`perf + shorten`) — Build `new Highlight()` via `highlight.add(range)` in a loop instead of `new Highlight(...[...entries.values()].flatMap(...))`, and remove the redundant `supported()` guard in `publish()`.

### 1C. Reactive State & Persistence

- **`src/lib/playbook/state/template-authoring-session.svelte.ts`**
  - *ID-indexed structure lookup* (`lines 571, 591, 651, 698, 736-740, 911, 1012, 1191-1208, 1304, 1433-1462, 1685, 2004`, `perf + shorten`): Maintain `private structureItems = new Map<string, ...>()` via a single setter/helper whenever `this.structure` is assigned, and build a local `baseItems` Map in `readDetails`. Eliminates O(D × N) scans in `acquireStructure`, O(S² × N) scans in `readDetails`, duplicate `.find()` in `select`, and `memberIds` bookkeeping (~15 lines saved).
  - *`trimRetained` fast-path & `rankingIndex` Map* (`lines 978-997, 1018`, `perf + shorten`): Early-return when optional item count `<= PRELOAD_ITEMS` and bytes `<= PRELOAD_BYTES` without copying or sorting; maintain `private rankingIndex = new Map<string, number>()` via a single helper when `this.ranking` updates, removing 4× `this.ranking.indexOf(...)` per sort comparison.
  - *Zero-allocation `isPinned(id)`* (`lines 493, 957-975, 1006, 1175, 1356, 1501, 1595, 2143`, `perf`): Replace `this.pinnedIds().has(id)` inside loops with a scalar `isPinned(id)` check, and let `releaseDetail` accept `pinned = this.isPinned(id)` for callers that already checked `!pins.has(id)`.
  - *Hoist `TextEncoder`* (`lines 1377, 1492`, `perf`): Use a module-level `const textEncoder = new TextEncoder()`.
  - *Eliminate redundant `syncSubscriptions()` in `send()`* (`lines 839-840, 872`, `perf`): Move line 872 into the `else` branch so saved/deleted settlements don't run `syncSubscriptions()` 2–3 times.
  - *Deduplicate `scheduleDetail` guards* (`lines 1607-1656`, `perf + shorten`): Define `valid()` first and reuse it in the initial guard (~12 lines saved).
    - *Watch out:* Confirm `select()` (line 751) and `acceptSavedDetail()` (line 1382) never rely on scheduling a write before `observed` becomes `true`.
  - *Deduplicate repeated checks* (`shorten`):
    - Extract `private matchesDetail(id, snapshot, base = this.structure)` for the 7 copy-pasted 4-line checks (`lines 495-498, 672-675, 1481-1485, 1618-1621, 1637-1640, 1956-1959, 2021-2024`; ~20–25 lines saved — confirm the 2 sites omitting `audience` don't expect cross-audience data).
    - Extract `private settleMember(member, outcome)` for the 7 repeated `outcome = ...; clearTimeout(...); timer = undefined` blocks (`lines 1973-2121`; ~18 lines saved) and merge the two loops in `retireReadRetry`.
    - Reuse `this.readScopeCurrent` in `acquireStructure`, `retryReads`, and `ownsReadRetry`, and drop redundant checks in `canPreload` (`lines 629-635, 1076-1080, 1779-1783, 1865-1869`; ~14 lines saved).
- **`src/lib/playbook/state/authoring-context.svelte.ts:137-222`** (`perf`)
  - Cache `normalizedRep` (from `this.content`) and `savedRep` (from `this.confirmed`) in `$derived`s so `persistedDirty` and `payload` stop double-normalizing on every keystroke and stop re-normalizing immutable `confirmed`.
  - Short-circuit `composerReferencesReason` (line 221) when `this.concessionDraft` is `null`.
  - Optionally drop `immutable(...)` on private `proposedConcessionPayload` (line 200) if you don't need the runtime freeze guard on a private temp object.
- **`src/lib/playbook/state/authoring-controller.svelte.ts`** (`perf + shorten`)
  - `concessionIncompleteReason` (`lines 266-273`): Evaluate `this.primaryIncompleteReason` once instead of twice.
  - `selectionEligibility` (`lines 524-557`): Bind `const source = this.source()` once, merge the duplicated `assess()` ternary, and remove unreachable dead code on line 556 (~10 lines saved).
  - `restore` (`line 721`): Delete redundant `context.adoptContent(recovery.item)` (already run by `begin()`; keep lines 722–723 since the constructor prefers `confirmed` over `draft` for `trigger`/`concessions`).
- **`src/lib/playbook/state/template-source.svelte.ts:112-454`** (`shorten`) — Extract `private get scopeCurrent()` for the 3-part scope liveness check duplicated 7 times (~18 lines saved).
- **`src/lib/playbook/save-transport.ts:44-56`** (`shorten`) — Narrow `error instanceof ConvexError` and `error.data` once (~6 lines saved).

### 1D. Svelte Components

- **`src/lib/playbook/components/ReplacementEditor.svelte:264-294`** (`perf`) — In `$effect`, check `matchesLocalValue` and `catalogChanged` first and short-circuit `if (matchesLocalValue && !catalogChanged) return;` before calling `atomText(value)` or `snapshot()`. Reuse `current` in `decorate(current)` on line 291 instead of calling `snapshot()` a second time.
- **`src/lib/playbook/components/PlaybookEditor.svelte:131-132, 215, 240-241, 291-298`** (`perf + shorten`) — Hoist `const detailFields = instructionsFields.slice(1);`, derive `concessionsByTier` from `repDraft?.concessions` instead of re-filtering twice per keystroke inside `{#each}`, and collapse the 2 redundant single-child wrapper `<div>` pairs.
- **`src/lib/playbook/components/RepPlaybookPanel.svelte:30-39, 52-66`** (`perf + shorten`) — Hoist `detailFields = instructionsFields.slice(1)` and derive `instructionSections`, `approvalGuidance`, and `concessionGroups` once instead of repeating `.slice(1)`, `.trim()`, and `.filter()` in both `$derived` and template (~8 lines saved).
- **`src/lib/playbook/components/PlaybookReadBody.svelte:10-32`** (`shorten`) — Extract a local `{#snippet section(title: string, text: string)}` for the 3× copy-pasted `<section>`/`<h3>`/`<PlaybookText>` block and bind `{@const text = item.instructions[field.key]}` (~10 lines saved).

---

## Part 2: Same-Pattern Fixes Outside `src/lib/playbook/`

### 2A. Hoist `new TextEncoder()` and `new Intl.Segmenter()` to Module Scope
- **Hot paths:**
  - `src/lib/document/binary.ts:64` — `BinaryWriter.string()` instantiates `new TextEncoder()` inside its encoding loop.
  - `src/lib/document/highlights/geometry.ts:212` — instantiates `new Intl.Segmenter(undefined, { granularity: 'grapheme' })` on every caret-band miss.
- **Other `new TextEncoder()` call sites** (follow the existing `const encoder = new TextEncoder()` pattern in `immutable-source.ts`, `immutable-content.ts`, and `csm/lib/cal.ts`):
  - `src/lib/data/content-hint-browser.ts:116`, `src/lib/data/content-hint-codec.ts:29, 74`
  - `src/lib/document/source/content-wire.ts:42`
  - `src/lib/server/docx/import/docx.ts:173`
  - `src/convex/platform/operator.ts:191, 314`, `src/convex/platform/operationReceipts.ts:33`, `src/convex/platform/lib/contentOmission.ts:44`
  - `src/convex/templates/lib/sourceStorage.ts:13`, `src/convex/templates/lib/versionWrites.ts:83, 321`
  - `src/convex/hubspot/oAuth.ts:28`, `src/convex/hubspot/recipients.ts:157`, `src/convex/hubspot/deals.ts:427`, `src/convex/hubspot/lib/api.ts:254, 359`, `src/convex/hubspot/lib/records.ts:71`
  - `src/convex/buyer/links.ts:92`, `src/convex/buyer/activity.ts:37`
  - `src/convex/discussions/lib/service.ts:12`, `src/convex/accounts/invitationLinks.ts:7`, `src/convex/email/lib/loops.ts:86`

### 2B. Replace `JSON.stringify` Structural Equality Checks
- `src/lib/document/runtime/types.ts:68` — Replace `JSON.stringify(change.replacement) === JSON.stringify(b[i].replacement)` in `samePreviewChanges` with `sameReplacementAtoms(change.replacement, b[i].replacement)`.
- `src/lib/data/content-manifest.ts:168` — Replace `JSON.stringify(records) === JSON.stringify(known)` with direct record comparison.
- `src/lib/discussions/state/session.svelte.ts:404` & `src/lib/discussions/components/DiscussionPanels.svelte:366` — Replace `JSON.stringify(anchor)` comparisons with a small `sameAnchor` helper.

### 2C. Remove `.includes()` / `.indexOf()` Inside `.sort()` and Loops
- `src/lib/document/runtime/resources.svelte.ts:548, 553-557` — Build a `Map<string, number>` of `ids` once instead of calling `ids.includes(...)` + `ids.indexOf(...)` 4 times per sort comparison (and `ids.includes(...)` in the eviction loop).
- `src/lib/document/components/layout/LayoutProfileSurface.svelte:179` — Pass the loop index instead of calling `blocks.indexOf(block)` inside the loop.

### 2D. Remove `.slice(0, i)` / `.slice(i + 1)` Inside Loops
- `src/lib/document/highlights/geometry.ts:213-220` — Replace `container.texts.slice(i + 1).find(...)` and `container.texts.slice(0, i).findLast(...)` with direct index scans, and only scan backwards for `previous` if `next` is not found.

### 2E. Remove `[...set/map].some/every/find/flatMap` Spreads & `[...arr].reverse().find()`
- `src/lib/document/highlights/controller.ts:125, 276, 387, 683, 706, 953, 1073, 1124-1128` — Build `new Highlight()` with `.add(range)` loops instead of spreading `[...page.groups.values()].flatMap(...)`, and iterate `Set`/`Map` directly with `for...of` instead of `[...set].every(...)` / `[...map.keys()].some(...)`.
- `src/lib/document/pagination/profiler.ts:205` — Replace `[...measured.keys()].some((item) => !blocks.includes(item))` with a `Set` of `blocks` + `for (const item of measured.keys())` (eliminates O(N × M) scan + array copy).
- `src/lib/document/compose/structural-changes.ts:188` — Replace `[...body].reverse().find(...)` with `body.findLast(...)`.
- `src/lib/document/source/immutable-content.ts:162, 182` — Iterate `entry.versions` / `this.versions` directly with `for...of`.
- `src/lib/document/components/viewer/DocumentViewer.svelte:291, 401, 637` — Iterate `Set`/`Map` directly without spreading.
- `src/lib/contracts/snapshot-cache.ts:747-748` & `src/lib/contracts/state/visible-contracts.svelte.ts:187` — Replace `[...this.queued].some(...)`, `[...this.displaced].find(...)`, and `[...cards].some(...)` with `for...of` loops.
- `src/lib/discussions/dom-anchor.ts:107` — Iterate `scope.querySelectorAll('table')` directly with `for...of`.
- `src/lib/server/docx/import/format.ts:48` & `src/lib/server/docx/import/analysis.ts:161` — Iterate `Map`s directly with `for...of`.

### 2F. Tighten Verbose `ConvexError` Narrowing
- `src/lib/integrations/hubspot-refusals.ts:6-15` & `src/convex/http.ts:143-150` — Narrow `error instanceof ConvexError` and `error.data` once per catch block.

---

## Intentionally Skipped

These were considered during the `src/lib/playbook/` audit and deliberately left out:

1. **Writable `$derived((void entry, null))` resets** (`PlaybookEditor.svelte:111-117`, `RepPlaybookPanel.svelte:27-43`) — Obscure comma-operator idiom for negligible gain on a non-hot-path reset.
2. **Inlining 5 trivial `$derived` aliases** (`PlaybookEditor.svelte:37-110`) — Negligible cost; named aliases keep the template readable.
3. **Extracting a `disabledHintTooltip` snippet** (`PlaybookEditor.svelte:259-328`) — Needs a `use:` ref-setter action to bind different trigger refs, adding indirection for ~12–15 net lines.
4. **Rewriting `Array.from(childNodes)` & `textPoint()` loops** (`ReplacementEditor.svelte:74-182`) — Node lists in a clause replacement editor are tiny; the `$effect` short-circuit already eliminates the per-keystroke DOM walk.
