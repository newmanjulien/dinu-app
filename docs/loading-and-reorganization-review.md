# Loading and reorganization implementation review

Started: November 30, 2026.
Status: Phases 1–6 complete for implementation and code-verification closeout. All 27 recommended findings are implemented; final applicable runtime, build, loading-boundary and source checks passed. The remediation plan consolidates per-step evidence and acceptance limits. Native/browser behavior, exact startup race coverage and measured-speed acceptance remain pending. All 29 findings retain their 14 Schedule / 13 Include / two Defer classifications; the six withdrawals remain withdrawn.

## Scope

The original review collected 24 findings across four rounds. Reassessment retained eighteen and withdrew six weak recommendations. Subsequent rounds added L13–L15 and R13–R20, leaving ten loading findings and nineteen reorganization findings to evaluate. The latest investigation returned fewer loading findings than requested because further candidates were duplicates, unsupported suspicions, or unproven tradeoffs. The implementation recommendations below supersede the earlier blanket description of these findings as an "actionable list." IDs stay unchanged so earlier references remain traceable.

The user authorized updates to this review Markdown during investigation and subsequently requested a new consolidated [remediation plan](loading-and-reorganization-remediation-plan.md). That plan covers the 27 recommended findings and the deeper/adjacent extensions, with implementation order and acceptance requirements. Review, reassessment, and planning did not change application code or run application checks. The user subsequently authorized Phases 1–5 by implementation/next-phase instructions and Phase 6 evidence/documentation closeout by the next-phase instruction. All six phases are complete for code implementation/verification; user acceptance remains separate and pending.

- Loading: [combined plan](archive/work/contract-loading-combined-plan.md), originally requested at `docs/work/contract-loading-combined-plan.md`.
- Reorganization: `/Users/juliennewman/.gemini/antigravity-cli/brain/eb984538-ecd4-41a0-9277-31a565255ec6/reorganization-plan.md`.

## Fresh review of the consolidated plan

**Revision status:** the user subsequently requested changes for weaknesses 1 and 2. The remediation plan now has independently reviewable steps, explicit prerequisites, and a selected conditional startup design in Step 3C. Its observations retain current backend validation dependencies while returning compact responses on possible disk hits; known misses preserve early useful body acquisition. The assessment below describes the original plan version, where startup was Phase 3B. Phase 6 now records retrospective per-step evidence and a user acceptance checklist; weakness 3's detailed pre-pass named-assertion and exact failure-injection/reproduction mapping remains a separate refinement. That assessment preceded implementation; current Phase 1–6 status is recorded above and in the journal.

**Verdict:** the [remediation plan](loading-and-reorganization-remediation-plan.md) has the right outcomes and justified scope. Phase 1 is concrete enough to start. The larger passes need clearer reviewable boundaries, and Phase 3B needs a documented acquisition decision before its behavior changes. The plan's current "ready for implementation" status should not be read as meaning every consequential design choice is settled. These observations refine execution; they do not add finding IDs or reinstate rejected work.

### Strengths

1. **It addresses shared causes and aims at a coherent final state.** Phase 2 connects source/version admission, expiry, retained inventory, and hint publication instead of just updating one source's LRU timestamp. It pairs accepted-receipt reuse with the real validation owner. Backend helpers move before startup query changes, and domain layers follow responsibility splits. This makes the organization work more useful than another move list.
2. **It preserves the guarantees that make the optimizations safe.** The plan distinguishes immutable verification from current owner access, identity, provenance, and cancellation; treats hints as optional assistance; keeps deliberate cancellation separate from genuine timeout failure; and retains the existing lazy-loading boundaries. It explicitly excludes speculative storage/accounting changes and the six withdrawn recommendations. These constraints are concrete safeguards against repeating the weaker review advice.
3. **It distinguishes implementation evidence from product acceptance.** Phase acceptance describes behavior, rather than merely files moved. The verification section respects existing-test restrictions, requires the performance suite for affected work, and separates source/automated receipts from user-run native behavior and measured speed. It does not claim that passing bundle checks proves faster loading.

### Weaknesses and how to improve them

#### 1. The work sequence turns related ownership into unnecessary serial dependencies

Phase 2 includes ten findings and several separable changes. Moving server request transport, extracting HubSpot refusal predicates, coordinating native admission, and reusing disk receipts do not all require one another. The blanket instruction that Phase 2 establishes the boundaries used by Phase 3 can hold unrelated cleanup ahead of startup work. Likewise, warming backoff in Phase 3C does not require compact startup witnesses in Phase 3B.

The problem is the unit of execution and review, not the amount of authorized work. Keep the clean final tree and all recommended findings, but identify independently reviewable steps with their actual prerequisites: coordinated retention/expiry and the affected template adapter; receipt/validation ownership; manifest/source callback cleanup; supporting transport/error moves; backend helper separation; startup acquisition; and background timeout classification. Complete each changed boundary and its consumers together. Allow independent steps to finish without waiting for an unrelated design decision.

#### 2. The largest behavioral change is still an investigation, with a cold-load tradeoff left implicit

Phase 3B says to reuse live facts if equivalent or introduce compact queries otherwise. It correctly lists authorization and invalidation requirements, but does not yet select the observations or establish their equivalence. "Preserve current behavior" is the target, not the completed design. A metadata observation must identify exactly which current endpoint rejection and source/version changes it can witness.

There is also a performance tradeoff beyond reducing warm body transfer. `src/lib/data/startup/route-reads.ts` currently registers full queries before route demand. Template acquisition later calls the same `authoringSource` endpoint with the same arguments in `src/lib/playbook/state/template-source.svelte.ts`; that work can be shared on a miss. Saved acquisition can also reuse the unhinted query when its arguments match, though hinted requests differ. Replacing those startup reads with separate compact endpoints can remove an early useful body request, create an additional subscription, or move acquisition behind disk lookup/route demand. This is a possible regression to evaluate, not a newly established defect.

Before changing Phase 3B, record a small decision table for saved and template routes: the exact observation and facts it establishes; which owner receives rejection/change; its lifetime; and when the full-content request begins for no disk hint, a valid hit, a stale or timed-out lookup, and already streamed content. Explicitly prevent an unnecessary metadata-result-then-body waterfall on a known miss, while preserving bounded disk opportunity on a possible hit. Compare the resulting subscription/argument traces and retain the existing user-run cold/warm protocol. Choose the endpoint/handoff design from those facts rather than assuming compact startup is sufficient by itself.

#### 3. Acceptance criteria are useful, but the verification route is not concrete enough

The plan says to "revisit" L1/L11's native pressure scenarios and to run relevant existing cases "as needed." It does not map those obligations to named cases or reproducible manual procedures. Reading `tests/client/caching.test.ts` shows memory reopening, mutable-state revalidation, background lifetime handoffs, and seeded content; `tests/client/scheduling.test.ts` checks dispatch priority and queued cancellation. Those are useful guarantees, but are not direct demonstrations of the source/dependent-version pressure scenario, original-write expiry ordering, or pending-toolbar pointer Retry. This inspection did not exhaustively assess coverage elsewhere, and no tests were run.

Add a verification map before each behavioral pass: obligation, named existing assertion when applicable, source argument, remaining gap, and the user's exact reproduction steps and expected observation. Specify the source/version inventory and timestamps for pressure/expiry acceptance, and the failure injection and pointer/focus sequence for pending recovery. Prepare these procedures when the implementation is reviewable; do not add tests or browser automation without the required authorization. Keep "implemented and existing checks passed" separate from "the reported failure was reproduced and confirmed fixed." The plan already acknowledges the distinction, but should make the evidence actionable rather than leaving only a general pending label.

### Recommended planning adjustment

Keep the outcomes, exclusions, and Phase 1 priority. Divide the broad passes into clear reviewable steps without reducing their scope; make the startup witness/acquisition decision explicit before changing it; and attach existing-check/reproduction mapping to behavioral acceptance. These changes would make the plan substantially more dependable to execute without turning modest organization findings into new projects. No application implementation or plan rewrite was performed during this review.

## Implementation recommendations — latest reassessment

The reviews did not improve steadily with each round. Round two was the most consistent; round three contained several weak recommendations. Round four recovered useful findings, especially selection Retry ownership (L10) and the mixed Convex endpoint/helper boundary (R10), but its proposed storage redesign (L12) was not justified. Asking for three more each time encouraged treating an interesting observation as a problem worth solving.

**Recommendation: schedule eight loading fixes and six organization fixes. Include the other thirteen useful cleanups in the related work, rather than treating every file placement as a separate project. Defer L13 and R6.** The six previously withdrawn findings should not be implemented.

"Schedule" means the evidence justifies initiating the work. "Include" means the change supports a clean final owner or lifecycle and belongs in the corresponding implementation pass; it is not an urgent defect. "Defer" means keep the observation for reference without scheduling its proposed remedy. This grouping is about clear outcomes, not minimizing churn: finish the relevant responsibility boundary when working on it.

### Loading decisions

| Finding | Decision | Why / intended outcome |
| --- | --- | --- |
| L1 | **Schedule — cache pass** | A just-written version can lose its required source even when both fit. Make admission dependency-aware; preserve budgets and coherent hints. |
| L4 | **Schedule — cache pass** | Both disk consumers demonstrably repeat metadata materialization/verification. Reuse the accepted receipt while retaining access, identity, provenance, and cancellation checks. |
| L5 | **Schedule — cache pass** | Twenty-six manifest reads/parses can be replaced by one validated snapshot. This removes proven duplicate work without a new storage design. |
| L6 | **Include — cache/lifecycle pass** | Cancel superseded deferred source callbacks at invalidation. This finishes bounded ownership; it does not establish an observed memory incident or justify a separate queue redesign. |
| L9 | **Schedule — selection/control recovery** | Wire the loader's existing Reload recommendation into failed deferred controls. Repeated Retry alone cannot recover every failed import. |
| L10 | **Schedule first — selection/control recovery** | The capture-phase event path clears the selection before Retry can preserve it. Bind pending feedback to the same toolbar owner as the loaded surface. |
| L11 | **Schedule — cache pass** | Expired buyer rows can evict usable rows; the deeper review confirmed the same mechanism in template source/detail stores. Apply original-write expiry before LRU across these callers, preserving expiry rather than renewing it on access. |
| L13 | **Defer** | Shared prose is charged multiple times, but the preview limit is an explicitly conservative estimate. The review has not established that realistic multi-version use loses enough useful previews to warrant another source/reference accounting ledger. Reconsider if a supported workload demonstrates that loss; this is not an undercount or an unbounded-memory bug. |
| L14 | **Schedule — acquisition/startup pass** | Startup can transfer full prose that the disk-backed route does not need and then ignore it. Include template startup's fingerprint-only use of its full source response. Reconcile subscriptions with content owners while preserving live access-denial and source-change witnesses. |
| L15 | **Schedule — acquisition/startup pass** | Existing backoff excludes timeouts as though they were deliberate cancellation. Use the existing outcome classification; preserve immediate foreground retry. |

### Reorganization decisions

| Finding | Decision | Why / intended outcome |
| --- | --- | --- |
| R1 | **Schedule — documentation closeout** | Living instructions point to nonexistent files. Repair them and audit abbreviated paths after the final moves. |
| R2 | **Schedule — owner cleanup** | Library contract components import policy from the route tree. Restore a clear domain owner and route-to-library dependency direction. |
| R3 | **Include — owner cleanup** | Finish consistent component/state layers in the large domains after responsibilities are settled. This implements the intended tree, rather than fixing runtime behavior. |
| R4 | **Schedule — test-support cleanup** | Shared support depends on a fixture classified as private to one suite. Place the genuinely shared fixture with shared support, preserving runtime groups and assertions. |
| R5 | **Schedule — owner cleanup** | Document destination loading and account preloading have different owners. Complete the split rather than moving the mixed module wholesale. |
| R6 | **Defer the proposed diagnostics extraction** | The import direction is awkward, but the existing counter intentionally feeds document performance diagnostics and has no demonstrated runtime impact. Creating a shared diagnostics owner solely for this counter is not yet justified. Revisit with a broader instrumentation cleanup that gives those shared diagnostics a concrete purpose. |
| R7 | **Include — data ownership pass** | One-shot Convex acquisition is stateful read plumbing, not a pure utility. Move it with its existing data dependencies, without a new wrapper. |
| R8 | **Include — route co-location pass** | Move contract-settings copy with the two route-owned components that consume it. Useful completion, low individual payoff. |
| R10 | **Schedule — backend helper split** | Shared helpers live in callable modules and a direct import cycle remains. Separate implementation libraries from endpoints; retain endpoint identities and behavior. |
| R11 | **Include — route co-location pass** | The guide article layout belongs with its page and loading presentation. Keep reusable guide components in the library. |
| R12 | **Include — shared helper ownership** | Concrete non-document consumers use these generic pure helpers. Put them in utilities as part of the owner pass, preserving behavior. |
| R13 | **Include — data ownership pass** | Buyer and workspace use the same server transport. Give it shared server-data ownership while leaving credential/admission policy in the workspace adapter. |
| R14 | **Schedule — validation/owner cleanup** | Template acceptance serves several domains but is mixed with saved-contract validation. Establish its real owner and preserve the exact object/company memo and raw-input checks. Coordinate with L4 instead of splitting validation twice. |
| R15 | **Include — route co-location pass** | Team invitation UI has a concrete team-route owner. Move it with that state and its actions; this is not a broken settings feature. |
| R16 | **Include — shared UI ownership** | Template intake actually uses the auth-named controls, and the controls contain no auth policy. Move or consolidate their shared presentation while preserving labels, focus, validation, and styling. |
| R17 | **Include — data/integration ownership pass** | Generic Convex error decoding and HubSpot refusals should leave the saved-contract model together. Preserve refusal semantics rather than broadening error handling. |
| R18 | **Include — data ownership pass** | The template native adapter belongs with persistence implementations, while workspace keeps its lifetime and membership configuration. A useful destination correction, not a new cache bug. |
| R19 | **Include — feature owner cleanup** | The replacement editor is the parser's sole production consumer. Co-locate its supporting logic with playbook authoring. |
| R20 | **Include — backend helper split** | The quote identity helper serves only the HubSpot backend flow. Move that policy to its existing helper directory while leaving shared document export types in place. |

### Suggested implementation sequence

1. **Restore selection/control recovery:** L10 and L9. This addresses the clearest user failure and completes the existing recovery contract.
2. **Complete cache admission and acceptance:** L1, L11, L4, and L5, including L6. Coordinate R14's validation boundary and the related data moves R7, R13, R17, and R18 so verified receipts and their owners have one clear home. Do not add L13's accounting redesign to this work without stronger evidence.
3. **Reconcile optional acquisition:** L14 and L15. Keep startup access withdrawal, identity fencing, and intentional cancellation distinct from transfer optimization and timeout recovery.
4. **Finish organization in a coherent pass:** prioritize R2, R5, R10, and R4; include the remaining component, route, utility, and integration placements above. Apply R3's internal layering after the owners are correct, then close out R1's living-doc audit. R20 can travel with R10's backend pass. This should produce a consistent final tree, not nineteen independent organization tickets.

The latest findings did not become stronger merely because they were found later. R18–R20 are supported co-location improvements with modest payoff. R16–R17 identify shared presentation and transport responsibilities, which makes them useful during owner cleanup. L13 and R6 were previously presented too positively as work to do: the observations stand, but the proposed remedies need a stronger reason. There is no reason to re-admit the six withdrawn recommendations.

R3, R7, R13, and R18 expose inconsistencies between the plan's general rules and its detailed destinations. They are useful end-state corrections, but should not be represented as an agent refusing to perform the specified moves. L15 is an inherited timeout/backoff flaw overlooked by the warming work; L13 is accounting left behind when prose sharing was introduced. R18–R20 are modest responsibility/co-location improvements, rather than higher-priority runtime defects.

## Deeper issues and adjacent scope — latest review

**Three broader problems deserve attention: retention policy lacks the complete reusable-content unit; content verification and acquisition have overlapping owners; and several responsibility boundaries survived a move-only reorganization.** They explain clusters of existing findings and give the implementation passes clearer outcomes. Two adjacent manifestations below extend L11 and L14. They are not additional independent tickets or a reason to reinstate withdrawn recommendations.

### 1. Retention policy needs to understand usable content

A reusable frozen version requires both its definition and its matching source. `src/lib/data/immutable-source-storage.ts:198` submits separate writes, while `src/lib/data/storage-maintenance.ts:34` ranks individual rows and protects only one preferred key. L1 is a consequence of that missing relationship. Original-write expiry is another part of usability, but the same trimming helper does not inspect it; L11 established the buyer consequence. Improving only a duplicate-source LRU touch would leave the broader retention contract incomplete.

**Adjacent extension of L11:** template persistence has the same expiry mismatch. `src/lib/workspace/read-storage.ts:712` defines a seven-day age limit; source and detail reads reject expired records through `freshTemplate` at line 734. Writes at line 499 and maintenance at line 406 use the age-blind shared trimmer. Template stores retain at most four sources and eight details. At the eight-detail limit, an expired record touched shortly before expiry can rank above a still-valid record with an older last use; admitting the next detail then evicts usable content while retaining the expired record. Those timestamps can arise from ordinary writes and successful reads. This is a source-derived scenario, not an executed native fixture.

**Implementation outcome:** admission, expiry, eviction, and hint publication should agree on which content remains reusable. Preserve the newly admitted source/definition dependency and discard expired rows before applying LRU in every age-limited caller. Keep the existing byte/count budgets and original-write age. This requires policy information at the retention boundary; it does not establish a need for L12's metadata-store redesign or L13's preview ledger.

### 2. Verification and acquisition need clear handoffs

The implementation already has useful immutable receipts and bounded read owners. The remaining gaps are at their handoffs. `src/lib/data/immutable-source-storage.ts:139` verifies and returns materialized content; saved and buyer consumers at `src/lib/contracts/snapshot-cache.ts:433` and `src/lib/buyer/state/contract.svelte.ts:558` feed the wire back through materialization. That repeats metadata verification inside the optional lookup budget (L4). Separately, startup registers a full frozen-content subscription whose success is ignored, even when the route can obtain content from disk (L14). A transport deadline is then treated as deliberate cancellation by background backoff (L15).

**Adjacent extension of L14:** `/template` startup registers `authoringSource` at `src/lib/data/startup/route-reads.ts:108`. The endpoint at `src/convex/templates/sources.ts:141` always returns source blocks. Its startup callback ultimately reaches `src/lib/auth/account-context.svelte.ts:117`, which correctly projects the response to a fingerprint-only witness. If `TemplateSource` obtains matching prose from disk, its primary acquisition at `src/lib/playbook/state/template-source.svelte.ts:494` can settle without calling `readLive`, while startup still acquires the full source for that witness. On a disk miss, both subscribers use the same endpoint and arguments, so SDK sharing can avoid a second network query; this review does not claim an unconditional duplicate transfer. Access rejection and source-change witnessing remain necessary.

**Implementation outcome:** each saved, buyer, or template content acquisition should have a clear owner for its optional lookup, accepted content, live witness, and recovery outcome. Startup should hand useful content or a compact sufficient witness to that owner. Privately verified disk receipts should preserve their verification through the handoff; each consumer must still enforce its current identity, access, provenance, and cancellation conditions. Preserve distinct workspace/buyer authorization policy and explicit refresh requirements. Complete the existing owners rather than introducing a new application-wide read framework.

### 3. The reorganization needs responsibility splits to finish its goal

The original reorganization plan expressly limited implementation to moves, renames, import/config updates, and documentation. That restriction explains why moving mixed modules preserved mixed responsibilities. Examples are account preloading bundled with document destination loading (R5), shared template validation buried in saved-contract validation (R14), and callable Convex modules containing mutually imported helpers (R10). Library contract components also still depend on policy in the route tree (R2). The deeper problem is deciding what each module owns, rather than another round of filename changes.

**Implementation outcome:** establish the domain owner of each exported responsibility, then split mixed modules while preserving their behavior. Routes consume library policy; reusable template acceptance lives with its actual source/template responsibility; document loading has its own owner; callable backend endpoints consume helper libraries. Move the resulting modules into the consistent tree afterward. The plan's contradictory detailed destinations also need reconciliation with its general rules. These are inherited boundary omissions and plan limitations, not proof that the agent introduced the runtime behavior.

The final plan audit established behavior preservation and import-target resolution. The emitted verifier at `scripts/verify/verify-loading-bundles.mjs:40` checks designated heavy-module exclusions for named loading roots; it does not evaluate domain ownership or the library-to-route direction. Those are different acceptance questions. The next owner pass should explicitly review its actual consumers and dependency direction as well as preserving existing automated guarantees. This review does not authorize adding tests or new checking infrastructure.

### Related recovery boundary and remaining product question

L9 and L10 show a related interaction boundary: the pending/error surface needs the same selection ownership and usable recovery actions as the loaded surface. The selection owner processes pointer/focus events in capture phase (`src/lib/document/selection/document-selection.ts:105`), so a target-phase Retry handler cannot repair missing toolbar ownership. Keep L10/L9 first in the implementation sequence; this contained correction does not need to wait for the broader cache or organization work.

**Actual speed acceptance remains open.** `docs/rendering-snappiness.md:623` records artifact costs and a user-run comparison protocol; line 647 explicitly says measured speed acceptance is pending. Static closures increased from the recorded baselines, but the rows overlap, exclude dynamic descendants and other resources, and include intervening changes. They establish neither a speed gain nor a speed regression. After the supported correctness/duplicate-work fixes, use the existing protocol to assess first usable pages, intended-action readiness, input continuity, and transfer before choosing further scheduling, speculation, or storage redesigns. Respect the user's ownership of browser checks. This is an acknowledged evidence gap, not a new implementation defect.

## Removed findings and why they were weak

These entries are explanations of withdrawn recommendations, not work to schedule.

| Removed ID | Why it failed the review standard |
| --- | --- |
| L2 — pace final selection preparation like page appends | Different scheduling was established, but incorrect scheduling was not. Selection preparation already yields in short slices and gates the completed actionable snapshot. Applying append pacing could delay readiness; the original review did not justify that tradeoff. |
| L3 — guard buyer retry against eviction-helper exceptions | The caller lacks defensive handling, but no ordinary supported scenario causing the relevant exception was established. Installed transition registration is a counter increment and map insertion. The helper's declared rejection path alone did not justify presenting this as a product recovery defect. |
| L7 — revalidate unread duplicates to repair corrupt rows | The scenario assumes a current-format row has become malformed without establishing how normal writes produce it. Reads already reject invalid content and arrange repair. Adding verification to duplicate writes could repeat work the plan deliberately suppresses; the review did not establish a need for that cost. |
| L8 — reduce card measurements on keyboard events | The geometry pass is real, but search and focus changes can affect card eligibility. No expensive layout or typing regression was established, and the proposed filtering did not establish which notifications could safely be removed. This needs a concrete redundant path or profiling before becoming a fix. |
| L12 — redesign eviction to avoid obtaining document bodies | A value cursor obtains complete records, but that observation does not establish a significant native bottleneck. A separate metadata store or index design adds storage and consistency responsibilities. The review proposed that complexity without measured cost or evidence that the alternative improves it. |
| R9 — remove redundant filename prefixes | This was a naming-only preference with little demonstrated navigation payoff. The detailed move lists also retained some of those names. It did not deserve equal standing with misplaced responsibilities or broken documentation. |

## Guidance for future reviews

- **Use no quota.** Return fewer findings when the evidence is thin. A request for more should lead to more investigation, not a lower admission standard.
- **Separate the observation, the problem, and the remedy.** Show a concrete user failure, wasted work, retained ownership, or navigation cost. Explain why the proposed change addresses it without a worse tradeoff.
- **Trace reachable conditions.** A possible exception or imagined corrupt record is not automatically an implementation mistake. Identify a supported path that produces it, or keep it as an investigation question outside the actionable list.
- **Match performance claims to evidence.** Source can prove duplicated parsing or verification without a benchmark. Choosing between scheduling priorities or redesigning native storage requires stronger evidence about the cost and tradeoff. Do not require profiling to recognize a direct correctness bug.
- **Preserve validation and recovery guarantees.** Do not recommend extra verification indiscriminately, or remove checks to make a path look faster. Reuse established acceptance facts while retaining owner-specific identity, access, and cancellation checks.
- **Judge organization by responsibility and consumers.** Real dependency direction and co-location matter. A generic-looking signature, filename preference, or invented bundle-size claim is insufficient on its own. Prefer clear owners over introducing an observer or abstraction just to hide an import.
- **Attribute problems accurately.** Check the original snapshot, current source, and plan exceptions. Distinguish newly introduced mistakes, missed end-state cleanup, and contradictory plan instructions. Following an explicitly listed destination is not itself an execution error.
- **Label priorities honestly.** A useful organizational nit can remain, but should not be presented as equally urgent as losing the user's selection or defeating cache reuse.

## Retained findings

Previously reported and repaired defects are excluded. Each retained entry below preserves current-source evidence and its scoped recommendation for traceability. The implementation decisions above govern scheduling: L13 and R6 remain documented observations, not recommended work items. This assessment does not authorize application changes.

## Contract loading — ten retained findings

### L1 — A new cached version can evict its own reusable source

**Implementation status — Phase 2:** 2A now admits and protects source/definition members in one transaction and removes orphan definitions during retention. See the implementation journal for verification and native/browser gaps.

**Mistake:** P38 split sources from version definitions without making admission and eviction preserve the just-admitted pair.

`src/lib/data/immutable-source-storage.ts:198` queues source and version as separate writes. `ImmutableStorage.put()` returns early for an existing source without touching its LRU timestamp (`src/lib/data/immutable-storage.ts:399`). The subsequent version write trims with only the version ID preferred (`:418`); `trimStorageStore()` orders the remaining records by their old `usedAt` (`src/lib/data/storage-maintenance.ts:34`). A new version reusing an old source can therefore evict that source while retaining the just-written definition, even when the pair fits the budget.

For example, within the actual 32 MiB saved/buyer budget, let old source A and four newer sources occupy 6 MiB each, with five definitions occupying 0.25 MiB each: 31.25 MiB total. Adding a 1 MiB definition C that reuses A exceeds the budget by 0.25 MiB. A's duplicate write leaves its old LRU position; trimming C protects C, then deletes A as the oldest record. The new A+C pair would have fit at 7 MiB. Each source/definition pair also fits the backend's 8,000,000-byte snapshot limit (`src/convex/templates/lib/capacity.ts:2`). These figures describe complete-record accounting to illustrate the source path, not an executed native fixture.

**Consequence:** the successful write leaves C unusable on a later disk read: `readVersion()` rejects it when A is missing (`immutable-source-storage.ts:132`). A later opening must recover content over the network. In-memory source reuse can take this path without a disk read refreshing A first; deferred disk touches also do not guarantee protection during admission.

**Better implementation:** admit the source and definition in one coordinated transaction and protect both during trimming, with explicit handling of definitions whose sources are evicted. The pair-size precheck alone is insufficient. This is a cache performance issue; authorization and content validation still apply.

### L4 — Disk hits repeat immutable metadata verification

**Implementation status — Phase 2:** 2B now admits adapter-issued, scope/version-checked receipts using their materialized content; both disk branches bypass raw materialization. See the implementation journal for verification and native/browser gaps.

**Mistake:** the native adapter verifies a version and returns its materialized content, but both consumers discard that result and verify its wire again.

`ImmutableSourceStorage.readVersion()` calls `materializeContent()`, applies the supplied validator, and returns `{ content, wire }` (`src/lib/data/immutable-source-storage.ts:139`, `:145`). Saved loading uses `receipt.wire` through `acceptFrozenContent()` (`src/lib/contracts/snapshot-cache.ts:431`, `:433`), which calls `materializeContent()` again (`:363`). Buyer loading does the same (`src/lib/buyer/state/contract.svelte.ts:555`, `:558`, `:271`).

Each materialization traverses immutable metadata and recomputes its canonical JSON and SHA-256 definition digest (`src/lib/document/source/content-wire.ts:38`, `:62`, `:64`). Source digests have a WeakMap memo, but definition digests do not. The saved path also repeats its template validator. This work sits inside the optional 250 ms disk opportunity introduced by P34, despite P31's acceptance-reuse goal.

**Better implementation:** pass a privately verified disk receipt into owner admission, reusing its validated content and digest facts while retaining owner-specific identity, access, cancellation, and provenance checks. Raw query/stream/native inputs must still be verified. This is duplicate foreground work; no measured timeout or speed improvement is claimed.

### L5 — Building request hints repeatedly reads and parses the same manifest

**Implementation status — Phase 2:** 2C now reads and validates one manifest snapshot, filtering negative addresses directly. See the implementation journal for verification and native/browser gaps.

**Mistake:** P37/P38's hint preparation repeatedly reads localStorage while constructing one request snapshot.

`ContentManifest.requestHints()` reads the manifest, calls `any()` (another read), then calls `has()` for every retained record (another read per record) (`src/lib/data/content-manifest.ts:69`, `:87`, `:99`). With 24 usable records, this is **26 synchronous reads and parses for one request**. Every read repeats UTF-8 size checking, JSON parsing, and record validation in `src/lib/data/content-hint-codec.ts:65`. Both saved and buyer content queries use these hints.

**Better implementation:** capture and validate one manifest, check the owner's withdrawn/failed/aborted state once, and filter that snapshot against the negative-address sets. This is a small duplicate-work cleanup; the 26-call count follows from source, not an executed timing benchmark.

### L6 — Deferred source writes retain obsolete prose until the queue drains

**Implementation status — Phase 2:** 2D now retains/cancels source persistence handles at publication/owner invalidation and coalesces one current source callback. See the implementation journal for verification and native/browser gaps.

**Mistake:** source publication discards the cancellation handle provided by its deferred-write queue, leaving stale callbacks holding complete source bodies.

`publishAccepted()` captures the accepted prose object and queues a callback under `source:<fingerprint>` (`src/lib/playbook/state/template-source.svelte.ts:404`, `:423`). `scheduleStorage()` returns a cancellation function, but this caller does not retain it (`:653`). Source replacement advances the publication epoch (`:226`) without removing older queued source entries. Their validity checks run only when the callbacks eventually execute.

The queue has no count/byte bound (`:73`); it waits for presentation and the input cooldown (`:661`, `:668`), and is cleared on destruction (`:691`). Successive distinct source deliveries while that work is deferred can retain multiple obsolete prose objects outside the bounded immutable owner. By comparison, detail scheduling retains cancellation handles in `src/lib/playbook/state/template-authoring-session.svelte.ts:1628`, `:1644`.

**Better implementation:** retain and cancel the pending source-write handle when its source/epoch/availability is superseded, and coalesce pending source persistence around the current accepted source. Invalid callbacks should release their captures when invalidated, rather than waiting for drain. This is a retained-memory/lifecycle nit against P32/P33's bounded ownership and coalescing goals; no observed heap growth or incorrect publication is claimed.

### L9 — Deferred controls discard the code loader's Reload fallback

Implementation status — November 30, 2026: resolved in Phase 1. All three shared pending consumers forward the loader's Reload recommendation; selection and menus offer the existing explicit page-reload action after a failed retry. Build/source checks passed; failed-import browser acceptance remains pending. The original evidence below is retained for reference.

**Mistake:** P23 connected Retry UI to the new deferred menus and selection tools but omitted the shared loader's existing escalation after a retry also fails.

`loadModule()` sets `reloadRecommended` after a failed retry and exposes it through `loadComponent()` (`src/lib/data/component-loader.svelte.ts:62`, `:113`). Existing account-entry recovery uses that signal to offer **Reload page** (`src/lib/auth/AccountSession.svelte:107`). But `DeferredMenu` passes only failure, retrying, and Retry into its pending UI (`src/lib/ui/DeferredMenu.svelte:36`); `SelectionToolbar` does the same (`src/lib/document/components/tools/SelectionToolbar.svelte:28`). `PendingInteraction` offers only Retry and has no reload input/action (`src/lib/ui/PendingInteraction.svelte:71`).

**Consequence:** after repeated failure of the same dynamic import, these controls keep offering the same retry even when the loader recommends refreshing the page. For a stale deployment chunk or a rejection cached by the browser's module loader, repeating that import may not recover the control; the existing app recovery option was lost at these new boundaries. Transient import failures can still recover through Retry.

**Better implementation:** pass the reload recommendation through the pending-control boundary and expose the app's existing user-triggered Reload recovery after a failed retry. This is a small error-recovery integration omission. No failed-chunk browser scenario was executed.

### L10 — The selection toolbar's Retry clears the selection it should preserve

Implementation status — November 30, 2026: resolved in Phase 1. Pending and loaded surfaces bind the same document-toolbar element, with a stable pending root during Retry and existing owner/candidate guards. Build/source checks passed; physical pointer/focus recovery remains pending. The original evidence below is retained for reference.

**Mistake:** P23's pending selection feedback is registered with the app's interaction controller, but is never registered as an owned toolbar with the document's selection controller.

`SelectionToolbar.svelte` passes `preserveSelection` to `PendingInteraction`, but binds its public `element` only to the successfully loaded surface (`src/lib/document/components/tools/SelectionToolbar.svelte:28`, `:39`). `SourceSelectionToolbar` uses that element to call `selection.bindToolbar()` (`src/lib/document/components/tools/SourceSelectionToolbar.svelte:103`). The pending failure feedback therefore has no corresponding document-toolbar binding.

The document listens to pointerdown and focusin in the capture phase (`src/lib/document/selection/document-selection.ts:105`). Its outside-control handler clears any selection unless the target belongs to the bound toolbar (`:129`, `:136`), and clearing emits a cancellation notice (`:403`). `SourceSelectionToolbar` handles that notice by invalidating its committed candidate and anchor (`SourceSelectionToolbar.svelte:30`, `:62`). Retry's target-phase `preventDefault()` (`src/lib/ui/PendingInteraction.svelte:75`) comes after that cancellation and cannot prevent it.

**Consequence:** when loading the selection surface fails, clicking Retry or focusing it with the keyboard discards the retained selection instead of recovering the same action. The user must select the text again. This is distinct from L9's missing Reload escalation: even the existing Retry loses its target. The event ordering is established by source inspection; no browser reproduction was run.

**Better implementation:** expose and bind the pending feedback element through the same document-toolbar ownership boundary, with cleanup when it is replaced or dismissed. Preserve the existing candidate/snapshot checks rather than adding a broad exemption for arbitrary Retry buttons.

### L11 — Expired buyer rows can evict still-usable cached content

**Implementation status — Phase 2:** 2A applies original-write expiry before LRU in buyer and template admission/maintenance, without renewing fresh duplicates. See the implementation journal for verification and native/browser gaps.

**Mistake:** P36 gives buyer records a seven-day original-write expiry, but eviction never considers that expiry.

The buyer adapter supplies `maxAge` (`src/lib/buyer/content-storage.ts:15`, `:88`), and the storage reader rejects rows whose `savedAt` is too old (`src/lib/data/immutable-storage.ts:79`, `:110`). However, `trimStorageStore()` receives no age policy: it checks format, byte count and `usedAt`, then ranks rows by recency (`src/lib/data/storage-maintenance.ts:5`, `:20`, `:34`). Both admission and touch-triggered trimming omit `maxAge` (`immutable-storage.ts:354`, `:418`).

For example, at the 24-source group limit, source A was written eight days ago and touched just before its seven-day expiry. Source B was written and last touched six days ago. A is unusable now but ranks ahead of B. If the other sources are more recent than B, adding source C evicts B while keeping expired A. The source/version adapter enforces those separate 24-entry groups (`src/lib/data/immutable-source-storage.ts:30`). Expired hints bypass optional lookup, so read-triggered invalid-row cleanup does not guarantee removal of A before this admission.

**Consequence:** expired bytes consume the bounded cache and can force authorized network recovery for content that could have stayed reusable. Expired content is still rejected on reads; this is a cache-efficiency omission, separate from L1's admission of a source/version pair.

**Better implementation:** pass the original-write age policy and one captured current time into trimming, reclaim expired or invalid-age rows before applying LRU and group budgets, and keep the existing transactional hint repair. Do not renew original-write expiry merely because a row was accessed. This sequence is source-derived, not an executed native fixture.

### L13 — Preview accounting charges shared prose again for every frozen version

**Latest decision: defer.** Conservative over-accounting is established; a practical need for the proposed accounting redesign is not. See the latest implementation recommendations before scheduling this entry.

**Missed update:** P32 introduced canonical prose shared across frozen versions, but the saved-preview budget still counts each version's entire snapshot independently.

`remember()` obtains the shared immutable version lease (`src/lib/contracts/snapshot-cache.ts:516`), estimates the full snapshot with `JSON.stringify(snapshot).length * 2` (`:522`), and adds that estimate once per distinct version ID (`:531`). This correctly avoids charging the same version once per contract. It does not avoid charging the same prose once per different version. The immutable owner interns sources by complete prose identity (`src/lib/document/source/immutable-content.ts:46`) and publishes each version with the same canonical `blocks` array (`:115`). Playbook-only versions can therefore share the retained prose while each being charged for all of it.

**Consequence:** the 32 MiB preview estimate reaches its eviction threshold sooner than an estimate of the shared retained content would. Keeping several versions of the same prose can unnecessarily discard reusable previews. This is a bounded-cache capacity nit, not evidence of excessive physical heap use or a measured slowdown. The full-snapshot estimate predates P32; the omission was leaving it unchanged after introducing cross-version prose sharing.

**Better implementation:** count the source's UTF-16 JSON estimate once while any preview references it, each version's immutable metadata once, and each contract's mutable metadata separately. Use the existing scoped source/version identities and release accounting with their references. Preserve the distinction between this estimate and UTF-8 payload/disk bytes, plus active leases; no global content registry is needed.

### L14 — Startup still requests full frozen prose when the route can reuse disk content

Implementation status — November 30, 2026: Implemented in Phase 3. Startup selects compact responses for matching complete cache/accepted-content opportunities and retains useful full body work on cold/unknown paths. Final owners adopt the exact flight/arguments, use one bounded primary lookup, and retain rejection witnessing across handoff. Compact responses and hinted live frozen responses still validate full server source content. Source traces and applicable existing checks passed; exact new query/lease races, native behavior, and measured transfer/latency remain unverified. The original evidence below is retained for reference.

**Missed integration:** P38 added hinted content omission to the saved-content loader, but the independently registered startup frozen-content subscription still sends no hints and ignores successful content.

On a saved-contract startup with a matching bootstrap, `SessionScope` supplies the known version ID to startup registration (`src/lib/auth/SessionScope.svelte:33`, `:75`). Registration subscribes to `frozenContent` with only `{ versionId }` and an `ignore` success callback (`src/lib/data/startup/route-reads.ts:85`). The backend authorizes membership/version access and reads prose unless omission succeeds (`src/convex/templates/templates.ts:473`, `:485`, `:492`); omission explicitly returns false without hints (`src/convex/platform/lib/contentOmission.ts:38`).

Meanwhile, the route loader can accept the exact version from disk and avoid its own content query (`src/lib/contracts/snapshot-cache.ts:427`, `:441`). If the startup subscription settles before its retirement, that same cached opening still downloads full prose through startup and discards the result. When the route instead makes a hinted request, the startup subscription also has different query arguments, preventing those two requests from sharing one subscription. Startup retirement happens 1.5 seconds after workspace admission (`SessionScope.svelte:61`); this finding concerns responses delivered while that subscription is active, not a claim that every opening always transfers twice.

**Better implementation:** reconcile startup registration with the authorized content owner so a cached opening retains a live access/error witness without requesting an unused full body. Carry bounded omission hints through the witness or provide an authorized metadata-only witness, and keep any omitted-body recovery within the existing content owner. Preserve startup's immediate delivered-denial withdrawal (`route-reads.ts:87`) and identity fences. The earlier plan explicitly preserved preregistration; the missed step was adapting it to P38, rather than simply deleting its authorization role. No transfer timings were measured.

### L15 — Background timeouts bypass the failure backoff

Implementation status — November 30, 2026: Implemented in Phase 3. Background failure backoff includes the attempt's classified timeout and excludes deliberate cancellation/replacement/retirement; success resets it and foreground demand stays immediate. The 38-case performance suite passed after the change. Exact repeated-timeout/backoff ordering is source-reviewed, without new coverage or a browser run. The original evidence below is retained for reference.

**Inherited omission:** the warming work retained a failure filter that treats acquisition timeouts like intentional cancellation.

A background fetch has a 15-second `ReadAttempt` (`src/lib/contracts/snapshot-cache.ts:591`). The deadline records a `timeout` outcome and aborts its signal (`src/lib/data/attempt.ts:14`, `:47`). But the fetch failure handler increments its existing 2-to-60-second backoff only when `background && !signal.aborted` (`snapshot-cache.ts:648`). Deadline failures consequently never increment that backoff.

**Consequence:** after a stalled read times out, a later ordinary Home eligibility reconciliation can immediately admit the same missing contract again: `canWarm()` has no timeout backoff to reject it (`snapshot-cache.ts:125`), candidate admission checks that predicate (`:265`), and the coordinator refreshes candidates before resuming background work (`src/lib/workspace/context.svelte.ts:368`). Repeated deadline failures do not build the increasing delay that other background failures receive. Each attempt is still bounded by its deadline; this is not a claim of an unbounded or continuously self-triggering retry loop.

**Better implementation:** use the attempt's existing `abortOutcome` classification (`src/lib/data/attempt.ts:30`) to apply background failure backoff to timeouts while excluding canceled, replaced, and retired work. Keep explicit foreground retry independent of optional warming backoff. The same `!signal.aborted` filter exists in the pre-implementation cache: this is a small inherited failure-classification flaw overlooked during P41/P42's warming audit, not a newly introduced regression.

## Reorganization — nineteen retained findings

### R1 — Living documentation still names moved files

Implementation status — November 30, 2026: Implemented in Phase 5. Living account-route instructions now name workspace route/admission and onboarding owners and the final component/state/UI/demand/preload boundaries. The living-doc audit passed 113 local links; four inline removed-tool references remain intentional history. Six archives received only current-file link updates. Browser/native/speed acceptance remains pending. The original review evidence below is retained for reference.

**Mistake:** the documentation pass missed abbreviated inline paths in `docs/account-routes.md:75`, `:77`, and `:91`.

| Still documented | Actual current location |
| --- | --- |
| `auth/routes.ts` | `src/lib/workspace/routes.ts` |
| `auth/workspace-admission.ts` | `src/lib/workspace/admission.ts` |
| `auth/onboarding/OnboardingFlow.svelte` | `src/lib/onboarding/OnboardingFlow.svelte` |

These passages describe the current architecture. They are not historical references. They direct a reader to files that no longer exist, despite the reorganization's completed documentation/link audit.

**Better implementation:** include abbreviated inline source paths in the documentation audit, alongside full paths and Markdown links. This is a documentation nit.

### R2 — Contracts policy was moved into a route folder despite library consumers

Implementation status — November 30, 2026: Implemented in Phase 4. Contracts Home policy now lives in `src/lib/contracts/home-page.ts`; both library consumers import it directly. Policy and component markup are preserved. Existing Home cases, the build, and loading-boundary checks passed. The original review evidence below is retained for reference.

**Mistake:** `src/routes/(workspace)/home-page.ts` contains preview admission, live/startup precedence, and local contract filtering, but its consumers are `src/lib/contracts/components/Contracts.svelte:22` and `ContractsFrame.svelte:14`. They import back into `src/routes/` using a relative path.

The move map confirms the agent moved it from `src/lib/components/workspace/home-page.ts` into the route tree. The plan calls for domain co-location and moving single-route UI beside routes; this helper is contracts policy used by library components, rather than route-owned UI.

**Better implementation:** put the helper at `src/lib/contracts/home-page.ts` with its domain consumers and keep the dependency direction from routes into the library. This is a placement/ownership nit; no runtime behavior change is claimed.

### R3 — The large-domain layering rule was applied inconsistently

Implementation status — November 30, 2026: Implemented in Phase 5. Auth, workspace and data now consistently use components/state layers; chrome, company setup and startup concerns remain grouped, and pure helpers retain their owners. All direct/dynamic/type imports and existing mocks/harnesses are updated without forwarding modules or new barrels. Final source audit, existing runtime groups and unchanged loading exclusions passed; no loading-speed improvement is claimed. The original review evidence below is retained for reference.

**End-state omission:** the plan's general rule 2 requires `components/` and `state/` in large domains (roughly 15+ files), but the phase 7 split left these domains mixed at their roots:

| Domain | Total files | Root Svelte components | Root rune modules | `state/` exists |
| --- | ---: | ---: | ---: | --- |
| `auth` | 35 | 13 | 4 | No |
| `workspace` | 45 | 12 | 8 | No |
| `data` | 23 | 1 | 4 | No |

For a concrete example, auth already has `components/`, yet `AccountGate.svelte`, `AccountSession.svelte`, and `AuthenticatedAccount.svelte` sit at the root alongside `account-context.svelte.ts`, `account-lifecycle.svelte.ts`, and `entry-presentation.svelte.ts`. Phase 7 is DONE and records no exception to the large-domain rule. Its detailed moves nevertheless describe flat destinations, so the inconsistency spans the plan and final tree; this is not a failure to carry out an explicitly listed move.

**Better implementation:** finish the repeated layering for these domains, preserving their useful concern folders such as `startup/`, `chrome/`, and `company-setup/`. This is an organization nit: domain separation was accomplished, but the intended internal consistency was left incomplete.

### R4 — A supposedly single-domain fixture is still shared across suites

Implementation status — November 30, 2026: Implemented in Phase 4. HubSpot credentials now live in `tests/support/hubspot-credentials.ts`; shared linked-contract support and HubSpot consumers use that shared owner. Fixture behavior, assertions and backend runtime groups are preserved. All 77 existing HubSpot/export cases passed; component harnesses remain suite-local. The original review evidence below is retained for reference.

**Mistake:** phase 16 classified `hubspot-credentials.ts` as a single-domain helper and moved it into `tests/backend/hubspot/fixtures/`, but its dependency use crosses suite boundaries.

`tests/support/linked-contract.ts:1` imports that suite-local fixture and always calls `insertTestConnection()` when building a linked contract (`:80`). The shared helper is used by HubSpot tests and the export suite, including `tests/backend/exports/exports.test.ts:19`, `buyer-download.test.ts:12`, and `word-actions.test.ts:14`. Shared support now depends on another suite's private fixture directory.

**Better implementation:** audit transitive consumers before classifying support helpers as single-domain. Keep the credential helper in shared support while both suites require it, or split the shared integration fixture responsibilities so suite-local helpers are actually local. This is an ownership nit, not a test failure.

### R5 — Document destination loading was left under auth after the workspace split

Implementation status — November 30, 2026: Implemented in Phase 4. Workspace now owns document import sharing/warming at `src/lib/workspace/destination-code.ts`; auth retains account/route preloading at `src/lib/auth/account-preload.ts`. All eight original coordinator declarations and admission callers are preserved. Existing component/SSR checks and 35-root loading exclusions passed; exact import sharing/rejection timing is source-reviewed, not newly instrumented. The original review evidence below is retained for reference.

**Mistake:** phase 7 moved workspace routing and document hosts out of auth but left their code-loading coordinator at `src/lib/auth/destination-code.ts`.

Its exports load the document host, document workspace, template workspace, contract creation, and saved editor (`:15`), and `warmDocumentDestination()` coordinates those imports (`:30`). Workspace and contracts consumers import these functions back from auth: `src/lib/workspace/Workspace.svelte:9`, `TemplateEditorHost.svelte:19`, and `src/lib/contracts/components/{NewContract,ContractRoute}.svelte:11`, `:23`.

`preloadDestination()` also loads account components (`destination-code.ts:43`), so the file mixes two owners. That account-specific portion is a reason to separate responsibilities, rather than leaving all destination loading in auth.

**Better implementation:** put the document destination loaders/warming coordinator with workspace routing and hosts, and keep account-specific preload behavior with auth. This is a missed ownership split under the plan's domain co-location rule; no runtime regression is claimed.

### R6 — Generic floating UI still depends on document-specific telemetry

**Latest decision: defer the proposed diagnostics extraction.** The dependency direction is real, but this counter alone does not justify a new shared diagnostics owner. See the latest implementation recommendations before scheduling this entry.

**Mistake:** phase 4 moved floating primitives into shared UI without moving their shared instrumentation responsibility out of the document runtime.

`src/lib/ui/floating.ts:13` imports `countOverlayWork()` from `$lib/document/runtime/render-perf` and calls it for floating updates (`:183`). That telemetry module also owns document opening/render measurements and imports workspace destination routing (`src/lib/document/runtime/render-perf.ts:3`). A generic UI positioning helper therefore depends on document-owned infrastructure.

**Better implementation:** give the shared UI counter and its backing state a shared diagnostics owner, preserving the existing counter guarantee and leaving document-specific measurements with the document runtime. This completes supporting-logic ownership without adding a callback abstraction merely to hide the dependency. This is a dependency/ownership nit; source inspection does not establish a bundle-size or runtime impact.

### R7 — Convex subscription ownership was filed as a generic pure utility

**Implementation status — Phase 2:** 2E moves acquisition and its client contract to data/query-once.ts with all consumers updated directly. See the implementation journal for verification and native/browser gaps.

**Plan inconsistency:** phase 7 explicitly placed `query-once.ts` in `utils/`, despite the plan's stated boundary: generic pure helpers in `utils/`, Convex read plumbing in `data/`.

`src/lib/utils/query-once.ts:2` imports cached-error detection and eviction from `$lib/data/convex-read-retry`. Its implementation owns an SDK subscription, first settlement, abort listeners, unsubscribe cleanup, cached-value delivery, and retry eviction (`:25`, `:58`, `:83`). This is stateful, Convex-specific acquisition plumbing. Its consumers include the saved snapshot cache, buyer owner, and template source/authoring owners; even `src/lib/data/read-query.svelte.ts:9` reaches into utilities for its SDK client type.

The move map confirms `src/lib/query-once.ts` was moved to `src/lib/utils/query-once.ts`. The phase explicitly lists that destination, so the agent carried out the specified move. The useful correction is to the planned end state; blaming the agent for disobeying the move instructions would be inaccurate.

**Better implementation:** co-locate the one-shot subscription owner and its client contract under `src/lib/data/`, beside the other read owners and eviction helper. This is an ownership nit; no runtime regression or actual circular dependency is claimed.

### R8 — Contract-settings copy was left behind when its owners moved

Implementation status — November 30, 2026: Implemented in Phase 5. Contract-settings copy lives beside both route consumers in `src/routes/(workspace)/contracts/[id]/settings/contract-settings-fields.ts`. Its data and consumer implementations are preserved; shared settings controls retain their library owner. Build/component checks passed; physical route presentation remains user acceptance. The original review evidence below is retained for reference.

**Mistake:** phase 8 moved both contract-settings components beside their route but left their supporting field definitions in the general settings domain.

`src/lib/settings/contract-settings-fields.ts:1` contains only contract-name and contract-deletion copy. Its only production importers are the co-located route components `src/routes/(workspace)/contracts/[id]/settings/ContractSettingsLayout.svelte:6` and `src/routes/(workspace)/contracts/[id]/settings/ContractSettings.svelte:16`. The move map records the definitions moving from `src/lib/features/settings/contract-settings-fields.ts` to the current general-settings location during consolidation.

**Better implementation:** move these contract-specific definitions beside the owning route components, or into the contracts domain if they gain broader contract consumers. Shared settings-card primitives can keep their existing owner. This is a supporting-logic co-location omission, distinct from R2's library policy placed inside routes; no behavior change is claimed.

### R10 — Shared validation helpers still live in callable Convex modules

Implementation status — November 30, 2026: Implemented in Phase 3. Template pointer, version policy/reads/writes, validation certificate/facts, and release helpers now live in `templates/lib/`; all affected direct helper consumers import those owners. `templates.ts` and `authoringValidation.ts` retain callable exports, including the unchanged `certify` handler. The direct helper cycle is removed. Normal Convex generation/types, behavior-preservation audits, and existing relevant checks passed. The original evidence below is retained for reference.

**Mistake:** Phase 14 moved whole mixed modules into the templates domain without completing the plan's endpoint/helper separation.

`src/convex/templates/authoringValidation.ts` contains the callable `certify` mutation (`:164`) alongside shared certificate reads/writes, fact decoding, and the pure `validationCertified()` predicate (`:19`, `:32`, `:94`, `:124`). The templates endpoint module imports those helpers (`src/convex/templates/templates.ts:46`), while `authoringValidation` imports pointer/capacity helpers back from that endpoint module (`authoringValidation.ts:14`). Playbook endpoints also import the validation helpers directly from the callable module (`src/convex/playbook/items.ts:22`).

**Consequence:** the endpoint roots still double as shared implementation libraries, and the direct templates/authoringValidation import cycle remains. The original snapshot already had that cycle; this is a missed organization cleanup, not a claim that relocation created a runtime failure. Merely checking whether each root file exports an endpoint misses the mixed-module boundary.

**Better implementation:** put shared validation operations and pointer/capacity helpers in `src/convex/templates/lib/`, and have the endpoint modules and other domains import them there. Keep `certify` and the callable template functions at the domain root, preserving their endpoint identities. This follows core rule 7 and Phase 14's explicit instruction to separate endpoints from `lib/`.

### R11 — The guide article's route-only layout was moved into the library

Implementation status — November 30, 2026: Implemented in Phase 5. `GuideArticleLayout.svelte` lives beside its article page and loading component. Reusable hero/prose/TOC components stay in guides. Implementation/markup and route import identities are preserved; build and loading exclusions passed. Physical reading/TOC presentation remains user acceptance. The original review evidence below is retained for reference.

**Mistake:** the agent moved `GuideArticleLayout.svelte` from the old shared component folder into `src/lib/guides/components/` without checking its route ownership.

Its only production importers are the guide article's page and its loading presentation (`src/routes/(workspace)/guides/[slug]/+page.svelte:7`, `src/routes/(workspace)/guides/[slug]/Loading.svelte:4`). The component supplies that route's entire main/title/hero/reading layout (`src/lib/guides/components/GuideArticleLayout.svelte:32`). The loading component was already beside the route before the reorganization; the recorded move placed its shared article layout in the library instead of beside both owners.

**Better implementation:** move `GuideArticleLayout.svelte` beside the article route's `+page.svelte` and `Loading.svelte`. Keep reusable guide prose, hero, TOC, and drawer components in the guides domain. This is a small co-location omission against core rule 5 and Phase 8, distinct from R8's contract-settings copy ownership; no runtime regression is claimed.

### R12 — Generic pure helpers were left inside the document domain

Implementation status — November 30, 2026: Implemented in Phase 4. Canonical JSON and generator completion now live in `src/lib/utils/`, with every production/backend/test/support consumer updated directly. Pure helper bodies are unchanged; performance, backend types, selection components, build and loading checks passed. The original review evidence below is retained for reference.

**Mistake:** the generic-helper pass covered loose library-root files but missed domain files whose implementations and callers are already generic.

`src/lib/document/canonical-json.ts:2` is a standalone recursive JSON object-key sorter; its API and implementation have no document types or dependencies. It is used by buyer startup identity (`src/lib/buyer/startup.ts:4`) and comparison of contract-directory metadata (`src/convex/contracts/lib/directory.ts:2`, `:40`) as well as document content. The metadata comparison is a concrete non-document-wire use, which supports utility ownership beyond the generic-looking signature. `src/lib/document/iteration.ts:2` likewise just drains a generic generator to its return value, and playbook selection logic imports it (`src/lib/playbook/selection-conflicts.ts:5`). Both files existed at those paths before the reorganization and were omitted from the move map.

**Consequence:** unrelated domains still reach into the document folder for basic pure utilities, leaving ownership inconsistent with the stated domain/utilities boundary. This is the reverse of R7's stateful Convex helper filed as a utility, and concerns different files and consumers.

**Better implementation:** place these helpers in `src/lib/utils/` and update direct imports, preserving their behavior and names. Keep document-specific codecs and rendering operations in the document domain. The omission is a small organization nit against core rule 1; it does not require adding a barrel or changing application behavior.

### R13 — Shared server request reads were filed under workspace

**Implementation status — Phase 2:** 2F moves the unchanged transport to server/data/request-reads.ts; workspace credential/admission policy remains in workspace. See the implementation journal for verification and native/browser gaps.

**End-state correction:** Phase 11 explicitly moved `request-reads.ts` into the workspace server domain, but the reader serves both workspace and buyer routes and contains no workspace admission policy.

`ServerReadOwner` owns request deadlines, cancellation, Convex transport, optional credentials, and streamed assistance (`src/lib/server/workspace/request-reads.ts:8`, `:22`, `:54`, `:64`). Its consumers are the workspace request adapter (`src/lib/server/workspace/request.ts:5`, `:58`) and the buyer layout (`src/routes/(buyer)/+layout.server.ts:4`, `:37`). Buyer startup now imports a workspace-owned implementation for shared request transport. The original shared file and recorded move confirm this is a destination choice, not newly discovered workspace coupling in the reader's behavior.

**Better implementation:** put shared request reads in `src/lib/server/data/request-reads.ts`, leaving workspace credential/admission policy in its workspace adapter and buyer startup in its buyer route. This makes the common transport responsibility discoverable without creating another wrapper. The agent followed the detailed destination; it missed reconciling that destination with the plan's domain-ownership rule and both actual consumers. No runtime regression is claimed.

### R14 — Shared template validation remains buried in saved-contract validation

**Implementation status — Phase 2:** 2B splits browser-safe acceptance between templates, document/source, playbook, and saved contracts, preserving the exact-object/company WeakMap. See the implementation journal for verification and native/browser gaps.

**Missed responsibility split:** Phase 10 moved the whole old contract validation module into `contracts/`, leaving template/source validation mixed with saved-contract metadata and state validation.

`src/lib/contracts/persisted-values.ts` contains `validContractState()` (`:139`), `validContractMetadata()` (`:166`), and `validSnapshot()` (`:367`), but also the shared `validTemplate()` validator and its object/company acceptance memo (`:344`, `:345`). Buyer content storage and state import it (`src/lib/buyer/content-storage.ts:4`, `src/lib/buyer/state/contract.svelte.ts:21`), as do workspace storage, generic immutable storage, and playbook source state (`src/lib/workspace/read-storage.ts:5`, `src/lib/data/immutable-source-storage.ts:10`, `src/lib/playbook/state/template-source.svelte.ts:13`). These consumers validate template prose or playbook data independently of saved contracts; immutable storage even constructs an empty-items template solely to validate source blocks (`immutable-source-storage.ts:72`).

**Consequence:** finding or maintaining the common template-content acceptance rules requires entering the saved-contract domain, and unrelated domains depend on a module that mixes both responsibilities. This boundary predates the moves; the reorganization missed separating it. It is distinct from R10's Convex callable/helper boundary and does not establish a runtime cycle or duplicate validation defect.

**Better implementation:** place browser-safe template-content validation with the template domain, keeping source and playbook predicates with their respective owners. Leave contract state, metadata, and snapshot validation in `contracts/`, calling the shared template validator where needed. Preserve exact object/company memoization and full validation of raw deliveries; moving the implementation must not introduce imports of Convex endpoint runtime or a feature barrel.

### R15 — The team invitation modal is still filed under settings

Implementation status — November 30, 2026: Implemented in Phase 5. Team owns `InviteColleaguesModal.svelte` beside its route; reusable modal/settings primitives stay in UI/settings. Props, callbacks and markup are preserved. Build/component checks passed; physical invitation behavior remains user acceptance. The original review evidence below is retained for reference.

**Missed owner check:** the settings-folder consolidation moved `InviteColleaguesModal.svelte` wholesale into general settings even though its responsibility and sole production consumer are the team route.

The only production importer and rendered use are in `src/routes/(workspace)/team/+page.svelte:16`, `:436`. `src/lib/settings/InviteColleaguesModal.svelte:6` accepts the route's invitation value, error, submitting state, and callbacks; its UI asks for colleague emails (`:22`). It contains no shared settings behavior. The baseline and move map show the old `features/settings/` placement was carried forward. Phase 8 co-located the team's route layouts/skeletons, but this related invitation UI was left in another domain.

**Better implementation:** move the modal beside the team page, which owns its invitation state and actions, and update that page's import. Keep its shared textarea, modal shell, and buttons in `ui/`. The explicit route-placement rule names layouts and skeletons; this recommendation rests on team responsibility and its actual single consumer, not on pretending the modal is a layout. This is a small co-location omission, separate from R8's contract-settings field definitions; no behavior change is claimed.

### R16 — Shared form controls still belong to auth despite template-intake consumers

Implementation status — November 30, 2026: Implemented in Phase 5. Auth, onboarding and template intake now consume `ui/FormButton.svelte` and `ui/FormTextInput.svelte` directly. APIs, labels, validation attributes, focus effect and Tailwind classes are preserved by source audit. Application checks/build passed; native form focus/visual behavior is not directly covered by the existing cases. The original review evidence below is retained for reference.

**Missed shared-UI audit:** the shared-primitives pass consolidated the old UI folder but left reusable styled form controls under auth, where the template domain must import them.

`src/lib/templates/components/TemplateSetupIntake.svelte:8`, `:9` imports `AuthButton` and `AuthTextInput`; their rendered uses collect business/template answers (`:133`, `:158`) and submit the intake steps (`:202`, `:238`). These are concrete non-auth consumers. `src/lib/auth/components/AuthButton.svelte:3`, `:34` wraps the shared button with full-width styling; `src/lib/auth/components/AuthTextInput.svelte:2`, `:60` wraps the shared input with a label, validation attributes, and optional focus behavior. Neither component contains account, session, or authentication policy.

**Consequence:** shared form presentation is discovered and maintained through the auth domain, and template intake depends on that misleading owner. This is a small responsibility nit, not evidence of a bundle or runtime regression. The baseline confirms both files are unchanged at their original paths. Phase 4's explicit move list did not include them; the omission concerns its shared-UI end state rather than failure to execute a listed move.

**Better implementation:** place these shared styled controls in `ui/`, or consolidate their presentation into the existing UI controls where that yields a clear API. Preserve label, validation, focus, and styling behavior. Keep auth-specific steps and session logic in auth; no new abstraction or barrel is needed.

### R17 — Generic Convex error decoding remains mixed into the saved-contract model

**Implementation status — Phase 2:** 2G moves generic Convex messages to data and durable HubSpot refusal predicates to integrations, preserving behavior. See the implementation journal for verification and native/browser gaps.

**Missed responsibility split:** Phase 10 moved `contract/saved.ts` wholesale into `contracts/`, preserving shared transport error handling alongside contract metadata and save types.

`saveError()` only extracts string data or an object message from a `ConvexError`, otherwise returning the caller's fallback (`src/lib/contracts/saved.ts:40`). It does not apply contract or saving policy. Discussions use it for a failed comments read (`src/lib/discussions/state/read-state.svelte.ts:10`, `:122`), and the integration deal picker uses it for a failed HubSpot deals read (`src/lib/integrations/components/HubSpotDealPicker.svelte:14`, `:163`). The same contract module contains the HubSpot-specific refusal predicates (`saved.ts:54`, `:63`), which the integration relink component also imports (`src/lib/integrations/components/HubSpotRelink.svelte:13`, `:71`).

**Consequence:** maintaining common SDK error presentation or integration refusals requires navigating the saved-contract model, and unrelated reads depend on that mixed responsibility. The baseline and move map confirm the error helpers were carried forward unchanged. This is a small inherited organization omission, distinct from R14's shared template validation; no runtime failure or import cycle is claimed.

**Better implementation:** put shared Convex error decoding with data/transport responsibilities and the HubSpot refusal predicates with integrations. Leave contract types and metadata policy in `contracts/saved.ts`, updating consumers directly. Preserve the existing refusal codes and their role in deciding whether an uncertain operation can still commit; this should be a responsibility split without behavior changes.

### R18 — Template native-cache implementation was moved with the workspace shell

**Implementation status — Phase 2:** 2A moves the native adapter/types to data/template-storage.ts; workspace retains scoped construction and resource lifetime. See the implementation journal for verification and native/browser gaps.

**Missed responsibility check:** Phase 7 put caching in `data/`, but its broad `workspace-*` move also carried the complete native template cache into `workspace/read-storage.ts`.

`src/lib/workspace/read-storage.ts:55` owns IndexedDB opening, transactions, deferred writes, manifests, trimming, and persistent-cache registration. Its imports already draw those shared mechanisms from `data/` (`:9`, `:21`, `:23`). The playbook source owner depends on this workspace module for its storage adapter and prose type (`src/lib/playbook/state/template-source.svelte.ts:9`, `:88`). The workspace constructs and configures the adapter for its current membership (`src/lib/workspace/WorkspaceScope.svelte:142`, `:151`), which explains its lifetime but does not make native storage a shell or routing responsibility.

**Consequence:** the native template cache is separated from the saved/buyer native adapters and shared storage infrastructure, and playbook loading must navigate the workspace shell domain to find its persistence implementation. The move map confirms `auth/workspace-read-storage.ts` became `workspace/read-storage.ts`, with import rewrites and no implementation changes. This follows Phase 7's broad explicit destination while conflicting with its caching end state; it is a plan-boundary correction, not refusal to execute the listed moves.

**Better implementation:** put the template native-cache adapter and its storage types in `data/` alongside the other adapters. Keep construction, membership configuration, and disposal with `WorkspaceScope`. Preserve the adapter's playbook-specific acceptance checks; the recommendation does not require making that policy generic. This is an organization nit, separate from R7's query helper and R13's shared server-read owner.

### R19 — Replacement-reference recognition was carried into the wrong feature domain

Implementation status — November 30, 2026: Implemented in Phase 4. The reference parser now lives at `src/lib/playbook/reference-recognition.ts`, with its sole production consumer updated. A move-script literal error was corrected before closeout, and a stricter audit confirms the original parser body is preserved. The final build passed; the selected existing cases do not directly cover numeric address continuation. See the journal’s move-script lesson. The original review evidence below is retained for reference.

**Missed consumer audit:** Phase 10 renamed the contract folder without checking the owner of its replacement-reference parser.

`src/lib/contracts/reference-recognition.ts:89` builds a recognizer from the document reference catalog, and `:188` converts browser-visible replacement text into persisted replacement atoms. It contains no saved-contract state or policy. Its only production consumer is the playbook replacement editor (`src/lib/playbook/components/ReplacementEditor.svelte:4`, `:54`), beside the existing replacement-reference highlight helper. That editor must reach into `contracts/` to find the logic supporting its authoring field.

**Better implementation:** co-locate this authoring helper in the playbook domain with `ReplacementEditor` and its highlight support, retaining document model/catalog imports from `document/`. The baseline and move map show `contract/reference-recognition.ts` was moved wholesale with only document import rewrites. This is an inherited responsibility omission, not an unperformed explicit file move or a runtime regression; the payoff is finding and maintaining the replacement editor's supporting logic in one domain.

### R20 — HubSpot quote deduplication policy remains under document export

Implementation status — November 30, 2026: Implemented in Phase 3. Quote identity now lives in `src/convex/hubspot/lib/quoteIdentity.ts`, with its sole production consumer updated and the old path removed. CamelCase replaces the plan's invalid hyphenated Convex destination. Hashing inputs/output and helper syntax are unchanged; 56 existing HubSpot cases passed. Browser/provider acceptance was not run. The original evidence below is retained for reference.

**Missed backend-owner audit:** the reorganization retained a HubSpot-specific quote identity helper in the shared document-export folder.

`src/lib/document/export/quote-identity.ts:6` hashes the legal content, then derives its canonical key from company, contract, HubSpot account, and deal IDs (`:29`). Its only production consumer is `src/convex/hubspot/quoteActions.ts:7`, `:27`; the resulting identity is passed into the quote commit/reuse flow (`:55`). This is integration destination and idempotency policy, rather than document formatting or a shared exporter requirement.

**Better implementation:** place the pure helper in `src/convex/hubspot/lib/` with the quote's other supporting logic. Keep shared export composition and `ExportBlock` definitions in `document/export/`. The baseline confirms the helper was left unchanged at its original path; neither Phase 11's explicit document moves nor the backend move list specifically named it. This is a missed end-state audit with a concrete sole owner, not a claim of broken imports, client exposure, or changed quote behavior.

## Investigation journal

### Phase 6 closeout — November 30, 2026 — complete

- The user authorized the next phase. Consolidating all 27 implemented recommendations and their source/automated evidence in the remediation plan, with native/browser, exact startup race and measured-speed acceptance explicitly separate.
- Captured pre-closeout hashes and document copies. This phase updates only the plan and tracker; existing passing checks are retained rather than repeated without a changed implementation or unresolved failure.
- Fresh read-only dependency review passed across 653 source/support files and 3,033 resolved module references. Final route/library, browser/backend, endpoint/helper, shared-fixture, lazy-loader and component/state boundaries are consistent. Existing case names were revisited to distinguish their actual assertions from still-unverified native/recovery/startup sequences.
- The [canonical final evidence register](loading-and-reorganization-remediation-plan.md#phase-6--november-30-2026--closeout-complete) records every implemented step, retained check commands/counts, actual source mechanisms and unverified sequences. All 27 recommended IDs map once to the 21 implementation steps; the separate Phase 6 closeout brings the checked execution list to 22. Classifications and exclusions are unchanged.
- Final applicable receipts remain Phase 5 perf (38), SSR (16), buyer download (eight), components (157), build/application/tool checks and loading boundaries (35 roots / seven groups), together with earlier backend/codegen and behavioral source receipts. Counts overlap; they are not a combined coverage total. No new application changes require another runtime run.
- The plan now has a concise pending user acceptance table covering selection recovery, native pressure/expiry, withdrawal/scope/startup ownership and races, warming backoff/foreground retry, forms/routes and comparable cold/warm samples. No physical browser/native sequence or measured-speed result has been supplied. Exact pre-pass assertion/injection mapping remains a separate refinement.
- Closeout passed all ten local links/anchors in these two documents, finding/step/checklist consistency and Markdown hygiene. Hash comparison across 989 source/test/script/doc/root files confirms only these two Markdown documents changed; no application/test/script/config/generated changes, new cases/assertions, test/build reruns, browser automation, deployment, staging or commits. Implementation and code-verification closeout are complete; user acceptance remains pending.

### Phase 5 implementation — November 30, 2026 — implemented

The following bullets preserve intermediate checkpoints. The responsibility table and final receipts at the end of this entry establish its completed status.
- Runtime receipts: mandatory `npm run test:perf` passed seven files / 38 cases; `npm run test:ssr` passed three files / 16 cases and refreshed the existing hydration fixture before component checks; `npm run test:client -- tests/client/downloads/buyer-download.test.ts` passed one file / eight cases; `npm run test:components` passed 23 files / 157 cases. The full existing component group is justified by shared provider/read/loader and harness imports across its surfaces. No cases or assertions were added or weakened.
- First build surfaced five missed TypeScript `import(...)` type references. Updated those module specifiers, expanded both rewriting and auditing to import-type nodes, and reran the build. These are erased type references; runtime test receipts remain applicable. The final source audit now covers 159 changed implementations and all source/test/script imports, normalizing formatter-only parentheses and final blank lines while preserving ordinary literal tokens and markup content.
- Living-doc audit checked 113 local Markdown links with no broken targets. Four missing inline script/module paths explicitly describe removed historical tools and remain as history. Archive maintenance changed 34 current-file link targets in six documents only. Final auth/workspace/data roots have no stray Svelte components/rune modules, and all 65 moved paths are absent. Application/tool checks now pass with zero Svelte diagnostics; final build/loading verification is in progress.

- Steps 5A/5B moved and preserved: three route-owned files and two UI wrappers, with all direct consumers renamed/imported. Auth then moved 13 components/four rune modules; workspace moved 27 components/eleven rune modules (including nested chrome/setup owners); data moved one component/four rune modules. Pure helpers and startup concern grouping remain. All 65 old paths are gone, with no forwarding modules or new barrels.
- Expanded the import audit to unchanged consumers after it caught missed extensionless rune imports: resolving paths against the progressively edited filesystem had lost `.svelte.ts` identity. The move mapping now resolves old identities independently of deletion order. Repaired the missed consumers; the audit passes for 158 changed implementations and all source/test/script imports, with ordinary literals and markup preserved apart from the two intentional form component names.
- Living docs now describe final auth/workspace/data layers, route/UI ownership and onboarding paths. Corrected stale full-body-only startup descriptions in account routes and rendering guidance. Updated only current-file link targets in six archived documents; their historical prose and inline evidence paths remain. Mandatory performance, affected runtime groups and final production/loading checks follow.


- User authorized the next phase. Refreshed actual consumers and captured a pre-edit snapshot before steps 5A–5D. Route support and shared form UI move first, then auth/workspace/data layers and final living-doc references.
- Preserve implementation bodies, labels, focus, Tailwind classes, existing assertions/runtime groups and all loading exclusions. Import rewriting and the preservation audit must distinguish module specifiers from ordinary string literals, following the Phase 4 correction.


#### Phase 5 responsibility and evidence closeout

| Step | Final owner / dependency direction | Demonstrated evidence and limit |
| --- | --- | --- |
| 5A / R8, R11, R15 | Contract field copy, `GuideArticleLayout.svelte` and `InviteColleaguesModal.svelte` beside their settings/article/team routes. Reusable guide/settings/modal primitives remain in libraries. | All three implementations and their route consumers preserved; direct imports resolve without library-to-route dependencies. Production output and all component checks passed. Physical guide/settings/invitation presentation remains user acceptance. |
| 5B / R16 | `ui/FormButton.svelte` and `ui/FormTextInput.svelte`; auth, onboarding and template intake consume them directly. | Original props, bindings, validation attributes, labels, focus effect and Tailwind classes preserved. Application checks/build passed. Existing cases do not directly certify native entry/intake focus or visual behavior. |
| 5C / R3 | Auth: 13 moved components/four rune modules. Workspace: 27 moved components/eleven rune modules, retaining chrome/setup grouping within component/state layers and pure policy in concern folders. Data: one moved component/four rune modules, with pure startup/acquisition helpers retained. | Audit preserves all 159 changed implementations and all source/test/script import identities, including dynamic/type imports and mocks. All 65 old paths are absent; no forwarding files/barrels. Existing perf, SSR, client and component cases passed. Loading verifier remains unchanged and passes every existing exclusion. Ownership moves alone establish no speed gain. |
| 5D / R1 | Living account-route documentation names actual workspace route/admission and onboarding owners, final layers and UI/demand/preload split. Account/rendering guidance reflects current conditional startup content ownership. | 113 living local Markdown links resolve. Four nonexistent inline paths explicitly describe removed historical tools and remain historical. Six archives received only 34 current-file link-target updates; historical prose/evidence remains intact. |

Final checks: `npm run test:perf` (seven files / 38 cases), `npm run test:ssr` (three files / 16 cases), `npm run test:client -- tests/client/downloads/buyer-download.test.ts` (one file / eight cases), and `npm run test:components` (23 files / 157 cases) passed. `npm run build` passed after the import-type correction, with zero Svelte errors/warnings, tool checks, SSR/client compilation and adapter output. The subsequent `npm run verify:loading-bundles` passed 35 roots / seven groups, including heavy-import bans, anonymous-provider exclusion and demanded document modules. Final formatting passed 159 changed source/test files; the final source/scope audit passed.

Scope: 137 application files, 22 existing test/support files and ten docs modified/added; 65 old source paths moved away (234 changed/moved path entries). No script/config/Convex/generated edits, new tests/assertions, browser automation, deployment, staging or commits. No new trailing whitespace; one existing Markdown hard break in an archived header was preserved.

Move lessons: module identities must resolve against stable pre-move inventory/mapping, including `.svelte.ts` shorthand and TypeScript import types. Audit unchanged consumers as well as edited files. Normalize only actual import/mock/type specifiers and formatter-only syntax; ordinary literals remain intact. These corrections completed before the final passing build and source audit.

Steps 5A–5D are complete. Phase 6 subsequently consolidated the final code-verification closeout in the plan. Native retention/expiry, exact startup lease/race/backoff coverage, physical selection/form/route behavior and comparable cold/warm speed acceptance retain their earlier limits; no new runtime instrumentation or browser checks were added.

### Phase 4 implementation — November 30, 2026 — implemented

- Refreshed R2/R5/R4/R12/R19 against current consumers and captured a pre-edit snapshot. Implementing only the five Phase 4 ownership steps; later phases remain pending.
- Confirmed the shared fixture is HubSpot credentials, including its transitive export consumers. Splitting document loading into workspace and account preloading into auth, retaining lazy boundaries, sharing, retry, and existing caller admission. No new tests or browser automation.

- All five owner changes and direct consumers are edited. A read-only pre-edit audit passed for 39 unchanged implementations/markup and eight preserved coordinator declarations. Old source paths and suite-private shared-support dependencies are removed; automated verification is next.

- First check receipts: mandatory `npm run test:perf` passed seven files / 38 existing cases; combined HubSpot/export backend runs passed eleven files / 77 cases; loading SSR passed one file / three cases and regenerated the existing hydration fixture; backend TypeScript checking passed. No cases or assertions were added or weakened. Targeted components and final build/loading verification are next.

- Targeted components passed five files / 65 cases (Home, creation, loading/provider hydration, and selection gap/gesture). A first production build passed with zero Svelte diagnostics and tool checks; loading verification passed 35 roots / seven groups.
- Final inspection caught a move-script error: rebasing every relative-looking string changed the reference parser’s literal period into `../contracts`. The first audit also normalized that literal and incorrectly reported preservation. Restored the period and narrowed audit normalization to actual dynamic imports and module mocks, preserving all ordinary literals. The stricter audit detected the bad version and passes after correction for all 39 implementations/markup and eight split declarations. Existing cases did not cover that parser continuation. Refreshing the final build/loading receipt after correction; no new tests added.

- Final corrected source passed the stricter audit and formatting; the refreshed production build passed with zero Svelte diagnostics and tool checks, then loading verification passed all 35 roots / seven groups. The loading checker was unchanged. Final newline/whitespace and phase-specific scope audits passed.
- Closeout: R2/R5/R4/R12/R19 implemented. Final owners are contracts Home policy, workspace document loaders, auth account preloading, shared credential support, generic utilities, and playbook reference recognition. The plan records the exact runtime commands, responsibility/evidence table, and source-only limits. Scope: 27 application files, 14 existing test/support files, two docs; six old paths moved away. No new cases/assertions, browser automation, script/config/generated edits, deployment, staging, commits, or later-phase implementation.
- For subsequent moves, rewrite only actual module specifiers and identified module mocks; preserve ordinary literals exactly. The first audit’s broad normalization hid the parser mistake, while the stricter audit detected it and passed after correction. Existing broad checks did not cover that exact parser behavior. Earlier native/startup/browser/speed gaps remain pending; no speed gain is claimed. Phase 5 awaits the next implementation instruction.

### Phase 3 implementation — November 30, 2026 — implemented

- Implementing 3A–3D only: template endpoint/helper separation, HubSpot quote policy, conditional startup content handoff, and timeout classification. Original findings and classifications remain unchanged; no new coverage or browser work is included.
- Backend split and quote move preserve the audited helper/consumer bodies. Corrected the plan's hyphenated Convex destinations to camelCase after code generation rejected those filenames. Normal code generation and backend type checks passed; no running deployment was changed.
- Startup now chooses full or compact queries from a matching scoped opportunity and retains useful body work for final owners. Unknown/pending scope keeps early full acquisition. Source observations include ID as well as fingerprint. Full/compact live frozen reads validate complete source content even when hints omit prose from transfer; backend CPU savings are not claimed.
- Performance: 38 existing cases passed after each completed affected step. Targeted loading/authoring/creation: 40 cases passed; stream/title SSR: 13 passed; HubSpot: 56 passed. Application/tool checks and a first build passed.
- Final review tightened outgoing-producer rejection, immediate unhinted disk-miss recovery, generation/scope/withdrawal classification, cancellation before fallback, captured source identity across compact awaits, and post-validation source success. Final performance/component checks passed 38/40 cases again after those changes. The final production build passed with zero Svelte diagnostics and tool checks; subsequent loading verification passed 35 roots / seven groups.
- Source audit confirmed 31 moved declarations, unchanged certification and quote hashing, 12 unchanged backend consumer implementations, and preserved performance-test implementations. Repository formatting and consumer/scope audits passed. Normal generated output has only an `api.d.ts` difference after formatting; no running deployment changed.
- Scope closeout: steps 3A–3D complete; 34 application files, one generated binding, six existing test/support files, and two docs modified/added, plus the old quote helper path moved away. No new cases/assertions, browser/native acceptance, script/config edits, staging, commits, or later-phase code. The plan records actual query/argument and owner traces. Exact new startup choice/lease/rejection ordering, repeated timeout backoff, native sequences, and measured speed remain user acceptance.

### Phase 2 implementation — November 30, 2026 — implemented

- The user requested the next phase. Refreshed cache, content acceptance, source scheduling, and mixed-module consumers; implementing steps 2A–2G in the consolidated plan.
- Steps 2A implemented: coordinated protected source/version admission, expiry before LRU, orphan removal, and data-owned template adapter with workspace resource lifetime. The performance suite passed 38 existing cases; application/tool checks passed. Exact native pressure/expiry and browser acceptance remain unverified. Continuing with receipt/validation boundaries; no later-phase work or new coverage is included.

- Steps 2B–2D implemented: privately issued disk verification receipts, browser-safe domain validation, one manifest snapshot per request, and canceled/coalesced obsolete source persistence. Each cache/scheduling step passed all 38 existing performance cases. Exact digest-call, manifest-read, and capture-release guarantees are source-reviewed; broader native/browser sequences remain pending. Continuing with independent acquisition, server transport, and error-owner moves.

- Steps 2E–2G implemented with all direct/transitive consumers updated: data one-shot acquisition, server/data request transport, data Convex messages, and integration refusal policy. Syntax/source comparison confirms preserved transport and predicate/error bodies; no forwarding modules or expanded tests remain.
- Targeted integration receipts: 17 loading/authoring component cases and 13 stream/title SSR cases passed. The final refinement makes verification facts immutable; all 38 performance cases passed afterward. Fresh production build and final loading verification are in progress. Native/browser acceptance and measured latency remain unverified.

- Final closeout: the fresh production build passed with zero Svelte diagnostics, tool checks, SSR/client compilation, and adapter output. Subsequent loading verification passed 35 roots across seven groups. Final performance suite passed 38 cases; targeted component/SSR checks passed 17/13 cases. Formatting, direct-consumer and predicate/transport syntax audits passed. The plan records exact commands, implemented behavior, and remaining native/browser acceptance.
- Scope: steps 2A–2G complete; 42 application files and three existing test/support files modified/added, two transport paths moved away, and two documentation files updated. Test/support changes preserve assertions and runtime groups. No later-phase application work, new tests, browser work, backend/generated source edits, script/configuration changes, external actions, or commits. Startup transfer behavior awaits Phase 3, and no measured-speed claim is made.

### Phase 1 implementation — November 30, 2026 — implemented

- The user authorized Phase 1 (L10/L9). Reconfirmed missing pending-toolbar ownership and Reload propagation in current source; preserved unrelated checkout changes.
- Pending feedback now exposes its element to the existing document toolbar binding, with exclusive pending/loaded surfaces and stable feedback during Retry. Both deferred consumers forward the loader's Reload recommendation to an explicit page-reload action.
- Existing source-owner candidate, snapshot, cancellation, and outside-interaction checks remain intact. Build/loading-boundary checks and relevant existing component cases are next; browser behavior remains user acceptance. Later phases have not started.
- First validation receipt: 13 existing loading-boundary/selection-gesture cases passed. The build type check identified `DiscussionLayer.svelte` as another shared pending consumer missed by the initial scoped search; forwarded its Reload signal and queued a fresh build.
- Closeout: the fresh `npm run build` passed application checks with zero errors/warnings, tool type checks, production compilation, and the Vercel adapter. `npm run verify:loading-bundles` passed 35 roots across seven groups; formatting passed for the four affected components. Reviewed pending-to-loaded binding cleanup, capture-phase containment, candidate/snapshot fences, and owner dismissal without changing the existing selection controllers.
- Evidence limits: the 13 existing cases cover loading/form retention and native selection completion/mapping, not a failed pending-toolbar import. Pointer/keyboard Retry, same-candidate restoration, outside dismissal/owner replacement, and Reload escalation remain user-run acceptance. No tests were added, no browser checks ran, and no speed claim was made. Later phases are pending; no caching/scheduling/saving implementation changed, so this step did not trigger the performance suite requirement.

### Plan revision for weaknesses 1 and 2 — complete

- The user requested changes to the remediation plan for execution boundaries and startup design. Preserve all 27 recommended findings and their priorities; do not expand into weakness 3's verification mapping or application implementation.
- Rechecked startup registration, exact SDK argument sharing, saved/template content owners, source metadata versus complete source reads, frozen-version identity versus complete item/source reads, and current startup retirement. Metadata-only reads do not reproduce every body-dependent rejection of the current subscriptions.
- Revising the plan around independently reviewable steps and actual prerequisites. Selecting conditional startup subscriptions: useful full-body acquisition on known misses, compact responses on possible disk hits, and bounded content handoff to existing owners. Compact observations retain the existing backend validation reads and dependencies; reduced wire transfer does not establish reduced server work or faster loading.
- Outcome: updated the work sequence, detailed step boundaries, per-domain layering dependencies, and completion checklist. Specified exact observation exports/facts/rejection owners, source identity in both template response paths, pre-auth request timing for every cache/assistance state, exact SDK argument sharing, handoff without a witness gap, bounded retention, and the explicit stale-hint/unknown-scope tradeoffs. All recommended findings and exclusions remain unchanged. Only the plan and this tracker were edited; no application tests, builds, or browser checks ran.
- Closeout: checked 27 unique recommended finding mappings, 22 matching execution/checklist entries, six phase groups, dependency consistency, current/proposed paths, local links, startup cases, and Markdown hygiene. Confirmed the unchanged 29 review decisions and all exclusions. Weaknesses 1 and 2 are addressed in the plan; weakness 3 remains explicitly outside this revision.

### Fresh review of the consolidated plan — complete

- Re-read the complete remediation plan, the retained recommendations and deeper issues, repository instructions, package scripts, and the performance-suite configuration. This is a review of the plan's design and execution requirements; application implementation remains unauthorized.
- The outcome-based grouping, preserved validation/authorization guarantees, and explicit exclusions are strengths. Checking whether the large phases reflect real dependencies, whether startup witness equivalence is sufficiently decided, and whether the proposed acceptance can establish the fixes with existing coverage and user-owned browser checks.
- Rechecked current startup subscription timing, saved/template acquisition and SDK argument sharing, manifest expiry filtering, and selected existing cache/scheduling/selection/loading cases. Recorded three strengths and three execution weaknesses, including the possible cold-acquisition cost of replacing early full-content subscriptions. Did not claim that cost is an observed regression or that the coverage search was exhaustive.
- Outcome: keep the plan's scope and final outcomes; refine reviewable steps, document the compact-witness/full-content acquisition choice, and map behavioral obligations to existing evidence and reproducible user checks. The 29 decisions and six withdrawals are unchanged. The remediation plan itself remains unchanged; only this review tracker was edited. No application tests, builds, or browser checks ran.
- Closeout: validated the fresh-review structure, its three strengths and three weaknesses, source and local-link targets, unchanged 14 Schedule / 13 Include / two Defer decisions, all six withdrawals, Markdown hygiene, and the plan's six unchecked implementation phases.

### Consolidated implementation planning — complete

- Created [one remediation plan](loading-and-reorganization-remediation-plan.md) for all 27 recommended findings. Included the deeper retention/acceptance/acquisition boundaries and the template expiry/startup extensions. Kept L13 and R6 deferred and all six withdrawals excluded.
- Ordered selection recovery first, then coordinated cache/validation/data work, backend helper separation and startup acquisition, remaining owner splits, and final route/UI/layer/documentation cleanup. Defined phase acceptance criteria and the existing mandatory performance, backend, type/build, and loading checks without adding tests or browser automation.
- Validated complete, unique finding coverage, current/proposed path references, links, checklist structure, and Markdown hygiene. The new plan is ready; implementation has not started. Only the new plan and this review tracker were edited.

### Current reassessment: what should actually be implemented

- Re-read all 29 retained findings, all six withdrawn recommendations, and the repository rules. The earlier phrase "actionable list" was too broad: a supported observation is not automatically a separate task worth scheduling.
- Checking the strongest loading failures and mixed responsibility boundaries against current consumers. Will distinguish fixes to schedule, changes to include in a coherent organization pass, and findings that need stronger evidence. Only this review Markdown is authorized for edits.
- Rechecked selection capture/toolbar binding, deferred failure escalation, native source/version admission and expiry trimming, both disk consumers, manifest construction, deferred source-write cancellation, preview accounting, startup frozen-content registration, and background timeout classification. The strongest loading mechanisms still hold in source; no native timing, browser reproduction, or heap measurements were taken.
- Rechecked mixed destination loading, library imports of route policy, shared fixture consumers, template validation and its memo, Convex endpoint/helper imports, native adapter/workspace lifetime, shared server reads, form controls, error decoding, pure utilities, route-only support, and the replacement/quote helper consumers. The organization entries establish owner mismatches rather than runtime regressions. No new findings were added.
- Outcome: eight loading and six organization findings warrant scheduling. One loading lifecycle cleanup and twelve organization findings belong in the corresponding passes. Defer L13's accounting redesign and R6's diagnostics extraction; retain their evidence with explicit deferred labels. All six earlier withdrawals remain withdrawn. The suggested sequence completes ownership boundaries and avoids treating every observation as an independent task.
- Closeout: checked that all 29 retained IDs appear exactly once in the decision tables, with 14 Schedule, 13 Include, and two Defer decisions; preserved all six withdrawal notes, finding order, Markdown whitespace, and the final newline. Only this review Markdown was edited. No application tests, builds, or browser checks ran; runtime behavior and performance remain unverified by this reassessment.

### Current round: investigation and outcome

- Re-read the existing findings, rejected candidates, original plans, and repository instructions. Looking beyond the previously exhausted paths for distinct loading failures and organization omissions; only this Markdown will be edited.
- Progress: traced deferred controls, startup subscriptions, server acquisition, profile preparation, pagination, immutable ownership, native cache recovery, and destination warming. New loading candidates have so far repeated retained findings or lacked a supported consequence. In particular, temporary hover-intent expiry does not prove lost preparation: Home independently publishes ranked and urgent candidates, so that suspicion was not admitted.
- Organization findings added: R18–R20. Checked the pre-reorganization snapshot and move map, actual implementation responsibilities, and production importers. R18 follows an explicit broad workspace destination that conflicts with the caching rule; R19 and R20 are inherited owner omissions. These are modest organization improvements, without claims of runtime regressions.
- Further loading checks: inspected frozen-version admission and persistence, buyer download ownership, native source/version age handling, live metadata updates, persistent card copy/activity controls, primary-paint publication, and saved/buyer server acquisition. No distinct loading defect was established. Duplicate-source age retention follows the specified original-write policy; a newer definition's dependency on an older source alone is not evidence that expiry should be renewed. The saved contract's frozen-version pointer is established at creation, so merging live metadata does not demonstrate a reachable version/snapshot mismatch.
- Outcome: three new organization findings, no new loading finding. Do not repackage L1's pair-admission issue, L9's recovery omission, L14's startup omission, or speculative scheduling/storage redesigns to fill the missing quota. No application code, tests, or configuration was edited, and no tests, builds, or browser checks ran.
- Closeout: validated all 29 retained IDs in order, six withdrawal notes, and 79 individually written current-source file/line anchors (grouped references excluded from this count), plus count headings, whitespace, and the final newline. This round is complete; only this review Markdown was edited.

### Previous round: investigation and outcome

- Reopened both plans and the retained/withdrawn list before inspecting new implementation paths. This round targets three additional findings per plan, but candidates still require a reachable consequence or a demonstrated responsibility mismatch.
- Will inspect loading recovery, deferred publication, and ownership boundaries beyond the already reported storage, startup-subscription, and selection issues. Only this review Markdown is authorized for edits.
- Progress: traced buyer acquisition cancellation, source/version manifest limits, native-write queues, and mounted-search handoffs. These have not established new actionable loading defects: several repeat existing findings or depend on an unsupported race or an unmeasured tradeoff. Rejected those candidates rather than padding the list.
- Organization candidates: template intake imports reusable form controls from auth, and discussions/HubSpot reads import generic Convex error decoding from the saved-contract model. Checking their actual responsibilities and original move history before admitting them. Buyer-link copy feedback remains buyer-specific despite its workspace lifetime, so the workspace's import alone is not a reason to move it.
- Further loading checks: reviewed retained-resource trimming, generic query/pagination recovery, template-source acceptance, buyer refresh/download ownership, and document scroll restoration. These checks did not establish another distinct defect. In particular, document navigation's `layoutPrepared` shortcut is safe here because the viewer publishes it only after the complete page snapshot is mounted; checking the caller prevented a false scroll-restoration finding.
- Organization admission: shared auth form controls and SDK error decoding have concrete non-owner consumers. Their baseline placement confirms inherited responsibility boundaries left behind by the reorganization. Shared component-test context and CSM fixtures also cross suite folders, but that repeats R4's shared-support misclassification; do not count that pattern again just to reach three.
- Findings added: R16 and R17 only. Confirmed unchanged auth controls and unchanged error-helper bodies against the original snapshot; checked non-auth form consumers, non-contract read consumers, and the integration relink caller. No L16 or R18 was admitted. The requested count remains unmet because more inspection did not establish additional distinct problems worth solving.
- Closeout: validated all 26 retained IDs in order, six withdrawal notes, and 77 explicit current-source file/line anchors, plus the updated count headings, whitespace, and final newline. Only this review Markdown was edited; no application tests, builds, or browser checks were run. This investigation round is complete with two justified additions.

Earlier detailed round logs have been consolidated after reassessment so withdrawn recommendations do not remain disguised as active findings.

- New review round: re-read the retained findings, withdrawal reasons, both plans, and repository instructions. Looking for distinct, reachable failures or concrete ownership omissions; withdrawn recommendations will not be repackaged to meet the requested count. Only this Markdown is authorized for edits.
- New-round progress: traced shared server reads across buyer and workspace, shared template validators across six consumers, and the team invitation modal's sole route owner. Checked the recorded moves: these are missed responsibility splits or contradictory destinations, not new runtime regressions. Loading candidates concern per-version accounting of shared prose and unhinted frozen-content startup subscriptions; checking their supported callers and preserving authorization witnesses before admission. Rejected speculative exception, scheduling, corruption, and native-storage redesign candidates that repeat withdrawn reasoning.
- New-round findings added: L13–L15 and R13–R15. Confirmed canonical source sharing versus per-version preview accounting, an unhinted startup subscription whose successful body is ignored, and timeout classification excluded from existing background backoff. The pre-implementation cache confirms L13's accounting and L15's failure filter are inherited omissions; R13 follows an explicitly listed destination. Recommendations preserve source-byte distinctions, live authorization denial, and intentional cancellation.
- Evidence correction: the backend snapshot cap is 8,000,000 bytes. Replaced L1's earlier two-large-source illustration with five smaller source/definition pairs that individually fit that cap and still exceed the actual 32 MiB aggregate budget on admission. The eviction mechanism and recommendation are unchanged. Cache examples remain source-derived illustrations, not executed native fixtures.

- Initial investigation: read both plans, repository instructions, generated Convex guidelines, current source, and tooling configuration. Located the loading plan under `docs/archive/work/`; the requested old location had been archived by the reorganization.
- Attribution: inspected the original dirty-worktree snapshot and move map under `/tmp/oceans-reorganization-state/`. The loading omissions already existed before the organization moves. Reorganization findings concern responsibility choices and missed cleanup, not newly introduced runtime failures.
- Exclusions: both plans contain prior review and repair history. Confirmed existing protections around generic-query withdrawal, acquisition deadlines, navigation capture/adoption, immutable acceptance, and deferred invalid-row repair. Previously repaired defects and unsupported cancellation suspicions were excluded.
- Four review rounds: accumulated L1–L12 and R1–R12, with source anchors, actual cache limits, consumer tracing, and move history. The repeated three-per-plan target admitted weaker scheduling, defensive failure, native-storage optimization, and naming recommendations.
- Fresh reassessment: re-read selection finalization/page mounting, pending-toolbar ownership, manifest construction, disk acceptance, storage admission/expiry, deferred publication, Home reconciliation, retry helpers and installed SDK registration, plus the organization rules and actual cross-domain consumers.
- Correction learned: different scheduling is not proof of wrong priority; a helper's possible rejection is not proof of a normal user failure; obtaining structured records is not proof that a metadata-store redesign is worthwhile. Conversely, direct event-ordering failures and duplicate verification can be established from source without inventing measured timing.
- Plan attribution corrected: R3's detailed flat destinations conflict with the general layering rule. R7's utility destination is explicitly prescribed. Both remain useful ownership corrections, with their origin stated accurately.
- Cleanup: removed the full actionable entries for L2, L3, L7, L8, L12, and R9. Added a separate withdrawal table and review guidance; retained seven loading and eleven organization findings, preserving their original IDs. No replacement findings were added to meet a count.
- Earlier reassessment closeout: validated the eighteen retained IDs in order, all six withdrawal notes, 43 explicit current-source anchors, updated counts, and the final newline. Removed obsolete comparisons to withdrawn findings and consolidated the earlier journal. Only this Markdown was edited; no application code, tests, or configuration changed, and no tests, builds, or browser checks ran. Reassessment and cleanup complete.
- Previous-round closeout: confirmed ten loading and fourteen reorganization findings in the intended ID order, all six withdrawal notes, and 66 explicit source references resolving to 67 file/line anchors after expanding one grouped path. Checked consumer searches, source-line bounds, count headings, and the final newline. Six additions are complete, with inherited omissions and plan contradictions labeled. Only this Markdown was edited; no application tests, builds, or browser checks ran.

## Deeper and adjacent review — completed journal

- Reopened the current recommendations and repository instructions. This pass follows the interactions between content acceptance, persistence, acquisition, recovery, and domain ownership, rather than looking for another quota of local mistakes.
- Will distinguish supported root causes, newly established adjacent defects, and questions that need runtime evidence. Only this review Markdown is authorized for edits. No application checks or browser runs are planned for this read-only investigation.
- Progress: re-traced source/version admission, generic trimming, template persistence, frozen-content acceptance, startup subscriptions, account receipt projection, and authoring acquisition. Confirmed two extensions of existing problems: template source/detail eviction also ignores original-write expiry, and template startup fetches full prose for a fingerprint-only receipt. These belong with L11 and L14 rather than becoming duplicate findings.
- Checked the organization plan's move-only scope and final verification claims, the emitted-loading verifier, and the living speed-acceptance protocol. Ownership review and behavior-preservation checks answer different questions; the documented lack of measured speed acceptance is a remaining product question, not evidence of a timing regression or dishonesty.
- Outcome: documented three broader responsibility problems, expanded L11's implementation scope to template expiry and L14's scope to template startup witnesses, and retained the current priorities. No new finding IDs were added. Pending UI continuity remains covered by L9/L10; measured speed acceptance remains an explicitly open question for the existing user-run protocol.
- Closeout: validated all 29 decisions and detailed IDs, their unchanged 14 Schedule / 13 Include / two Defer counts, six withdrawal notes, 95 expanded explicit file/line anchors, section uniqueness, whitespace, and the final newline. Only this review Markdown was edited. No application tests, builds, or browser checks ran.

## Evidence limits

Historical passing checks in the plans are previous receipts, not checks executed by this review. Source inspection establishes control flow, duplicate work, and responsibility boundaries; it does not establish native paint, deployed timing, heap growth, or a measured speed improvement. The selection Retry path and cache examples are source-derived, not browser/native reproductions. Review and planning edits are limited to this tracker and the consolidated remediation plan. The fresh review changed only this tracker; its subsequent requested revision updated both Markdown files.
