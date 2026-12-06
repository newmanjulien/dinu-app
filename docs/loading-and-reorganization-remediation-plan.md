# Loading and reorganization remediation plan

Created: November 30, 2026.
Status: Phases 1–6 complete for implementation and code-verification closeout. All 27 recommended findings are implemented, and all 22 execution/checklist entries are complete. Final applicable runtime, production/build, loading-boundary and source checks passed; receipts and limits are consolidated below. User-run native/browser behavior, exact startup race coverage and measured-speed acceptance remain pending. Fresh-review weakness 3’s detailed pre-pass assertion/reproduction mapping remains a separate refinement.

## Purpose and scope

Complete the recommended work in the [implementation review](loading-and-reorganization-review.md) as one coordinated effort: reliable selection recovery, usable native cache retention, clear content acceptance and acquisition, and consistent domain ownership.

The plan includes all 27 recommended findings: 14 scheduled fixes and 13 cleanups to complete with their related owners. The template expiry and startup observations extend the existing cache and acquisition fixes. They do not create separate tickets.

The user authorized Phases 1–5 application changes and Phase 6 documentation/evidence closeout through implementation and next-phase instructions. This plan and the review tracker are updated. No new tests or browser automation are authorized.

## Work sequence

The phase headings group related outcomes. Each row below is a separately reviewable implementation step; phase numbering does not impose a dependency. A prerequisite means the preceding change must be complete before that step, rather than merely sharing a domain.

| Step | Reviewable outcome | Findings | Prerequisites |
| --- | --- | --- | --- |
| 1 | Pending toolbar ownership and complete deferred recovery | L10, L9 | None; start here for the visible recovery failure |
| 2A | Coordinated retention/expiry and template adapter ownership | L1, L11, R18 | None |
| 2B | Shared validation owner and accepted disk receipt handoff | L4, R14 | None |
| 2C | One validated hint snapshot per request | L5 | None |
| 2D | Superseded source persistence releases its captures | L6 | None |
| 2E | Stateful one-shot acquisition has data ownership | R7 | None |
| 2F | Shared server transport has server-data ownership | R13 | None |
| 2G | Generic errors and integration refusals leave the saved model | R17 | None |
| 3A | Callable modules consume shared implementation libraries | R10 | None |
| 3B | HubSpot owns its quote identity policy | R20 | None; independent of 3A |
| 3C | Conditional startup observations and useful content handoff | L14 | 3A, so new callable observations use the final helpers |
| 3D | Background timeouts enter backoff | L15 | None; independent of 3C |
| 4A | Contracts owns Home policy | R2 | None |
| 4B | Destination loading and account preloading have separate owners | R5 | None |
| 4C | Shared fixture lives in shared test support | R4 | None |
| 4D | Generic pure helpers live in utilities | R12 | None |
| 4E | Playbook owns replacement-reference recognition | R19 | None |
| 5A | Route-owned copy, layout, and invitation UI are co-located | R8, R11, R15 | None |
| 5B | Shared form presentation belongs to UI | R16 | None |
| 5C | Large domains have consistent component/state layers | R3 | Relevant owner splits for that domain; see Phase 5 |
| 5D | Living documentation describes the final tree | R1 | Final paths for the documents' referenced owners |
| 6 | Check receipts and separate user acceptance status | All implemented findings | Applicable steps; record checks during work, final closeout after all steps |

Complete each changed responsibility boundary and all its consumers together, without forwarding modules. Keep every recommended change, but finish and review these units individually. After Step 1, independent steps may proceed whenever their affected files are available. Coordinate shared-file edits without treating every earlier phase as a prerequisite.

Step 3C does not wait for the whole cache phase, server transport, quote policy, or error cleanup. Coordinate it with 2B's receipt API and 2C's hint snapshot if those have landed; otherwise preserve the existing complete acceptance and hint filtering while those independent steps finish. Step 2A must publish coherent committed inventory itself; it cannot rely on 2C's parse optimization for correctness. Step 5C follows the relevant ownership decisions per domain, and does not hold independent route/UI work until every domain is settled. Phase 6 is not a reason to postpone necessary checks.

## Required final behavior

- Pending and loaded selection controls belong to the same document toolbar. Recovery preserves the selected candidate until an intentional dismissal or owner invalidation.
- Native admission retains a newly admitted version and its matching source together when they fit. Expired rows are reclaimed before usable rows, and limits remain enforced.
- Persistence manifests describe committed, retained addresses. Owner-specific failures and negative hints remain effective; hints never grant access.
- Raw deliveries receive complete validation. A privately accepted disk receipt retains its verification facts through admission, alongside current identity, access, provenance, and cancellation checks.
- Startup registers live observations before auth dispatch. Known misses acquire useful full content immediately; possible disk hits use compact responses and bounded lookup. Both paths preserve authorized route admission, body-dependent rejection behavior, and content handoff ownership.
- Timeout, transport failure, deliberate cancellation, replacement, and retirement retain their different recovery meanings.
- Routes consume library policy. Backend callable modules consume implementation libraries. Native adapter implementations live in data; their workspace or buyer scopes still control lifetime and authorization.

## Preparation

Before implementing, re-read `AGENTS.md` and inspect the current working tree for changes in the affected files. The reviewed checkout already contained substantial unrelated work. Preserve it and refresh the source traces if implementation has changed since this plan was written.

Record the actual consumers of each mixed module before splitting it. Use those consumers and the repository's general ownership rules to determine destinations; do not repeat contradictory destinations from the original move lists. Read `src/convex/_generated/ai/guidelines.md` before the backend work.

Keep a short implementation journal in this plan. Record completed steps, decisions that change the final design, check receipts, and remaining evidence gaps. Finding IDs refer to the [review](loading-and-reorganization-review.md), which preserves the original evidence and rejected alternatives.

## Phase 1 — Restore selection and deferred-control recovery

Implementation status: complete for L10/L9, with automated/source checks recorded in the journal. Physical browser recovery remains user acceptance.

Primary files: `src/lib/ui/PendingInteraction.svelte`, `src/lib/ui/DeferredMenu.svelte`, `src/lib/document/components/tools/SelectionToolbar.svelte`, `SourceSelectionToolbar.svelte`, and `src/lib/document/selection/document-selection.ts`. Reuse the recovery contract already exposed by `src/lib/data/state/component-loader.svelte.ts` and used by `src/lib/auth/components/AccountSession.svelte`.

### Steps

1. Expose the pending feedback element through `PendingInteraction` and bind it through `SelectionToolbar` to the existing document-toolbar owner. Pending and loaded surfaces must update the same ownership boundary; remove stale bindings when either surface is replaced, dismissed, or destroyed.
2. Retain the current selection candidate, snapshot identity, anchor, and cancellation checks. The capture-phase pointer/focus handler must recognize the pending toolbar before a Retry handler runs. Do not add a global exception for Retry buttons.
3. Pass `reloadRecommended` from deferred loaders through both menu and selection pending UI. Keep Retry for recoverable failures and offer the app's existing user-triggered Reload action after the loader recommends it. Use the existing presentation and styling.

### Acceptance

- Pointer activation and keyboard focus on pending selection recovery do not clear the retained candidate as an outside interaction. Interactions outside the owned toolbar still dismiss it normally.
- Successful Retry restores the appropriate control for the same current candidate. An obsolete candidate or destroyed owner cannot be revived.
- Both deferred menus and selection tools expose the loader's Reload escalation. Reload remains an explicit user action.
- Review pending-to-loaded transitions and cleanup, including capture-phase event ordering. Existing controlled selection/loading cases can support this review where they already cover the path; physical browser behavior remains user acceptance.

## Phase 2 — Make native retention and content acceptance coherent

Implementation status: steps 2A–2G complete, with automated/source checks recorded in the journal. Native/browser and measured-speed acceptance remain pending.

Primary files: `src/lib/data/immutable-source-storage.ts`, `immutable-storage.ts`, `storage-maintenance.ts`, `content-manifest.ts`, `src/lib/contracts/snapshot-cache.ts`, `src/lib/buyer/content-storage.ts`, `src/lib/buyer/state/contract.svelte.ts`, `src/lib/workspace/read-storage.ts`, and `src/lib/playbook/state/template-source.svelte.ts`.

### 2A. Coordinate native retention and expiry

Move the template native cache implementation and adapter types from `src/lib/workspace/read-storage.ts` to `src/lib/data/template-storage.ts` with this step, updating consumers directly. Workspace retains adapter construction, membership configuration, and disposal; buyer retains its scoped adapter and access rules. This placement belongs with auditing the shared trimming policy in all affected adapters.

#### Admit a source and definition as one operation

1. Extend the existing native storage boundary so `ImmutableSourceStorage` submits one coordinated source/version admission, rather than two separately queued writes. Prepare hashes, complete-record byte accounting, and validation before opening the transaction; native transaction work must remain within its active lifetime.
2. Preserve both dependency keys while trimming the transaction. A fresh duplicate source still participates in this protection, even when its data is not rewritten. A read-side deferred LRU touch is not the admission guarantee.
3. Reclaim invalid and expired records before selecting retained records. Apply byte, count, and source/definition group limits to the resulting inventory. If the admitted pair cannot fit, do not leave a new unusable definition or advertise a successful complete admission.
4. When a source is removed, discard definitions that can no longer resolve to retained valid content in the same retention operation. Valid standalone sources may still support other or future versions; do not force one-to-one source ownership.
5. Publish manifests from committed inventory using the existing serialization and cross-tab coordination. An aborted, failed, or retired transaction must not publish admission. Preserve scoped deletion and hint repair.

The policy belongs at the adapter/retention boundary that knows the source dependency. Extend existing mechanisms with the information they need; do not introduce a new generic dependency graph or metadata store.

Keep the existing 250 ms optional disk opportunity, bounded native operations, retryable opening, and cancellation/retirement fences. Coordinated admission is deferred persistence work; it must not become a foreground prerequisite for using already accepted content.

#### Apply expiry consistently before LRU

Give trimming the applicable original-write age policy and one captured current time. Audit both admission and maintenance callers, including buyer source/version storage and template source/detail storage. Template stores share this defect despite their smaller limits.

Reject invalid age metadata under the reader's existing rules; reclaim expired records before ranking usable records. Keep current byte/count limits and seven-day original-write expiry. Successful reads and fresh duplicate suppression must not renew `savedAt`. Use the dependency handling above when expiration removes a source needed by retained definitions.

### 2B. Establish the validation owner and preserve accepted receipts

Split `src/lib/contracts/persisted-values.ts` by exported responsibility before changing the disk handoff. Put browser-safe template-content acceptance in the proposed `src/lib/templates/content-validation.ts`, with source and playbook predicates owned by their existing concerns. Leave saved-contract state, metadata, and snapshot validation in contracts, consuming the shared validator.

Preserve the current exact-object/company `WeakMap` acceptance behavior. Keep browser code independent of Convex endpoint runtime. Use the existing document source receipt model; shared validation must not become a second source representation.

1. Return a private verified receipt from disk acceptance and let saved/buyer owners admit its already materialized content. Do not feed that receipt's wire back through `materializeContent()` or repeat checks already certified for the same content and company.
2. Keep owner admission checks separate from immutable-content verification: current route/version, company or buyer scope, live access, receipt provenance, attempt state, and cancellation still decide whether the content can publish. No externally supplied `verified` flag or unchecked cast can establish acceptance.
3. Preserve full verification for raw query, stream, and native inputs. If an omitted-body response needs a matching source, combine it under the existing complete-content checks; a source hint alone is insufficient.

### 2C. Read hints from one validated snapshot

Make `ContentManifest.requestHints()` capture and validate one manifest snapshot. Filter that snapshot against negative addresses and owner failure/withdrawal state without calling public helpers that reread localStorage for each row. This is independent of the native retention policy in 2A; preserve the existing committed-inventory and cross-tab contract whichever step lands first.

### 2D. Release superseded deferred source work

Retain the cancellation handle returned by source persistence scheduling. Cancel the pending source callback when its source, publication epoch, or availability is invalidated, and on destruction. Coalesce pending persistence around the current accepted source. Preserve callback-time fences as well; cancellation releases obsolete captures promptly but does not replace publication checks.

### 2E. Give one-shot acquisition data ownership

Move `src/lib/utils/query-once.ts` and its client contract to `src/lib/data/query-once.ts`. Update all production, fixture, and harness consumers directly. Preserve subscription sharing, delivered-error classification, deadlines, and cancellation. This stateful SDK plumbing does not require the native-cache or startup redesign to land first.

### 2F. Give shared server transport server-data ownership

Move shared transport from `src/lib/server/workspace/request-reads.ts` to `src/lib/server/data/request-reads.ts`, updating buyer and workspace consumers. Preserve transport deadlines and cancellation. Workspace credentials/admission stay in the workspace request adapter. Complete this boundary independently of native caching and browser startup.

### 2G. Separate generic errors and integration refusals

Extract generic Convex error decoding from `src/lib/contracts/saved.ts` to `src/lib/data/convex-error.ts`, and HubSpot refusal predicates to `src/lib/integrations/hubspot-refusals.ts`. Update saved-contract, discussion, deal-picker, and other actual consumers together. Preserve refusal codes and uncertain-operation handling; do not broaden error handling during the extraction.

### Acceptance

- Revisit the review's supported L1 pressure scenario: a new definition reusing the oldest source stays resolvable when their pair fits, while all budgets remain enforced.
- Revisit L11's recent-use/expired-write ordering in buyer and template caches: expired records cannot displace valid records during admission or maintenance.
- Duplicate fresh source admission does not refresh original-write expiry. Source removal cannot leave a retained definition falsely treated as resolvable.
- Saved and buyer disk hits reuse established materialization/verification facts. Raw deliveries and mismatched, canceled, or denied owners still reject publication. Lookup and native-operation deadlines remain bounded.
- Hint construction performs one manifest read/validation for the request snapshot, preserves negative filtering, and cannot advertise removed or expired source addresses.
- Invalidating a scheduled source write releases its captured obsolete prose before a later queue drain.
- The source scenarios above are acceptance obligations. Existing tests may not exercise every exact native sequence; mark uncovered cases honestly rather than adding tests without authorization.

Run the mandatory existing `npm run test:perf` after each completed step that changes caching or scheduling. Maintain affected existing assertions and fixtures without adding cases or weakening guarantees. Review each step against its applicable acceptance bullets; unrelated ownership moves do not wait for the whole phase to pass.

## Phase 3 — Backend ownership and startup acquisition

Implementation status — November 30, 2026: steps 3A–3D implemented. Applicable automated checks and source audits passed; exact new startup race coverage and native/browser/speed acceptance remain pending. See the implementation journal for final request traces and receipts.

Primary files: `src/convex/templates/templates.ts`, `authoringValidation.ts`, `sources.ts`, `src/lib/data/startup/route-reads.ts`, `content.ts`, `saved.ts`, `template.ts`, `src/lib/auth/components/SessionScope.svelte`, `account-context.svelte.ts`, `src/lib/workspace/components/WorkspaceScope.svelte`, `src/lib/contracts/snapshot-cache.ts`, and `src/lib/playbook/state/template-source.svelte.ts`.

### 3A. Split template callable modules from shared implementation

Move shared certificate operations, fact decoding/validation, and pointer/capacity helpers into `src/convex/templates/lib/`. Audit the other exported implementation helpers in the affected callable modules and place them by responsibility as part of the same split. Callable root modules consume those libraries; playbook and other domains consume the libraries directly instead of importing helper functions from endpoint roots. Remove the templates/authoring-validation cycle.

Keep existing callable function references, visibility, validators, and behavior stable through this owner split. In particular, `certify` remains an internal mutation at its existing callable location. Generated output is regenerated by the normal tool, never hand-edited.

### 3B. Give quote identity its HubSpot owner

Move `src/lib/document/export/quote-identity.ts` to `src/convex/hubspot/lib/quoteIdentity.ts` and update its sole production consumer. Preserve exact hashing and canonical identity inputs, quote reuse, and uncertainty/idempotency semantics. Shared document export types and composition stay in document. This step is independent of the template helper split and startup acquisition.

### 3C. Select startup observations and content request timing

**Decision:** choose the startup query by the current route's scoped content opportunity. A known miss starts useful full-content work before route demand; a possible complete disk hit starts a compact observation. The full-content path supplies the same live witness, so it does not also register the compact query. A matching accepted complete receipt can use the compact path without another body request. Both choices are registered while `expectAuth` queues the initial authenticated frame.

#### Exact observations and rejection semantics

Add the two observations below; neither current contract state nor template structure alone replaces the corresponding full query's rejection witness. These are proposed callable exports in existing modules, backed by the libraries established in 3A.

| Route | Startup subscriptions and compact response | Backend guarantee | Rejection/change owner |
| --- | --- | --- | --- |
| Saved contract | Keep `contracts.state({ id })`, UI preferences, and the existing account viewer. For the current bootstrap version, use `templates.frozenObservation({ versionId })` on the compact path; return `frozenVersionIdentity` only. On a known miss, use `templates.frozenContent` instead and retain its useful result. | Fresh `requireMembership`, company ownership, frozen status, source identity/count/capacity checks, source completeness, and referenced-item resolution from the existing unhinted frozen-content read. The observation executes that same shared read and projects its identity. | Current saved state still owns contract deletion, revisions, and version replacement. A delivered frozen-read rejection records saved startup withdrawal through the current account/route identity. A response must match the expected frozen identity before it can support assistance. |
| Template | Keep current structure with `{ audience: 'rep' }` and the account viewer. Use `sources.authoringObservation({})` on the compact path; return `{ templateSourceId, templateSourceFingerprint }`, with `null` ID and empty fingerprint when no source is installed. On a known miss, use `sources.authoringSource({})` instead and retain its result. | Fresh `requireMembership` and the exact current `authoringSource` source read: company ownership, non-deleting source, valid metadata, ordered complete chunks, and block counts. Share one helper between both endpoints and project the observation after that read; preserve the existing empty-source result. | `AccountContext` records current source identity/fingerprint and retires mismatched assistance. Current structure continues to witness readiness and authoring/structural generations. Delivered source rejection follows the existing template withdrawal path; viewer/membership rejection retains its workspace owner. |

**Compact means the response is compact.** Metadata-only `readIdentity()` or `readTemplateSourceMetadata()` does not check every source chunk or referenced item that the current full subscription reads. Retain those backend reads and reactive dependencies in the observations, including existing validation before projection. Do not claim reduced backend hydration, hashing, or query CPU. This deliberately replaces the earlier metadata-only proposal so warm disk content cannot bypass a rejection the current startup subscription would have observed. Any later metadata-only optimization needs a demonstrated integrity/invalidation guarantee and is outside this implementation.

The saved compact response establishes frozen-content facts, not contract authorization or session identity; the live state/viewer and browser owner still supply those. The template observation does not invent stronger fingerprint verification than the existing source read. Extend the startup source receipt/matcher to include source ID as well as fingerprint, and compare it to the current bootstrap and structure. Add that ID to the full `authoringSource` response too, using the same shared reader, so both subscription choices can publish the same observation facts; preserve the empty-source ID as `null`. Keep the accepted prose representation as fingerprint plus blocks, carrying the source ID in the read/owner identity. Streamed template content already has its source ID in the separate route identity. Update affected validators, consumers, and existing fixtures together. Preserve the existing authoring/structural clocks and scope checks.

#### Request decision table

Classify from one captured, validated manifest snapshot and matching bootstrap/session scope before selecting the subscription. A hint is only an optional-IO opportunity. Never wait for a compact response to decide when a known body miss should start.

| Content opportunity | Saved request timing | Template request timing | Admission and recovery |
| --- | --- | --- | --- |
| No usable complete-content hint | With a bootstrap version, register full `frozenContent` in the same pre-auth opportunity as today. Capture request arguments once, including any usable source-only omission hints; retain that exact flight for the later owner. Without a version key, begin when live state first supplies one, as required today. | Register full `authoringSource({})` in the pre-auth opportunity, before structure or a compact-query result. | Validate the delivered body through the content owner. The full subscription supplies the rejection witness; do not also subscribe to the compact endpoint. A source-only saved hint does not delay version acquisition. The live frozen endpoint validates the complete source before projecting hinted prose out of its response, so the hinted full path retains the same source rejection witness. |
| Possible complete disk hit | Register `frozenObservation` for the bootstrap version. Start the existing optional disk read as soon as its matching scoped content owner is available, independently of observation settlement. | Register `authoringObservation`. Start the optional disk read once the scoped source owner has the expected fingerprint, independently of observation settlement. | Preserve the one 250 ms lookup opportunity, including setup/contention/validation. A valid hit suppresses a full startup body transfer. Match the live observation before treating server assistance as current; preserve existing disk-versus-stream admission rules. |
| Hint stale, lookup rejects/misses, or 250 ms expires | Start/join unhinted full `frozenContent` immediately when that lookup settles; no second version lookup or wait for compact metadata. | Start/join full `authoringSource({})` immediately when that lookup settles; no second primary lookup or metadata-result prerequisite. | Keep the compact rejection witness until a current full-query receipt takes over. Release its subscription at handoff. Late native results cannot publish or suppress the chosen recovery. Owner cancellation does not start a body request. |
| Already accepted complete memory or streamed content | Use compact observation, reusing accepted content under current frozen identity and owner rules. | Use compact observation, reusing accepted content under current source identity and owner rules. | No unconditional body fetch merely to discard this content or repeat authorization. Raw/pending streams are not accepted receipts: validate complete content, provenance, session/opening identity, and live facts first. Explicit live-refresh requirements remain authoritative. |
| No matching bootstrap/scope yet, manifest unreadable, or assistance still pending | Preserve earliest useful full acquisition when the existing version key is available. Do not infer a disk hit across scopes or wait for an unresolved stream. | Preserve early `authoringSource({})` acquisition; do not wait for an unresolved server bootstrap to discover cache scope. | Treat this as unknown opportunity, not proof of a miss or a warm-transfer guarantee. If an independent stream later wins, fence/release redundant work when ownership permits; do not claim already-dispatched bytes were avoided. |

For the possible-hit path, stale hints may delay fallback relative to today's unconditional early full read. The delay is the existing owner-availability/identity prerequisite plus at most the single 250 ms optional lookup; it must not add a compact-response-then-body round trip. On known misses, the plan preserves the early body request. The user-run cold/warm protocol remains the evidence for the net latency tradeoff; source traces alone cannot establish a speed gain.

#### Content handoff and lifetime

1. Extend the existing route-specific startup handoff in `src/lib/data/startup/` to retain at most one current raw content result or in-flight body read per active route/version or source generation. Keep registration lightweight; do not statically import a renderer or create an application-wide acquisition framework. Startup is a temporary producer; `ContractSnapshotCache` and `TemplateSource` remain the final content owners.
2. Transfer a matching body flight/result to the content owner before it starts its own disk/query acquisition. Reuse the exact endpoint/arguments captured at registration, including the saved hint snapshot. The owner verifies raw deliveries once, or reuses the private accepted receipt from 2B when available, while enforcing current identity, company/membership, access, provenance, and cancellation. SDK sharing requires equal arguments; a differently hinted saved call must not accidentally create a second flight.
3. A body subscription also supplies its route's live rejection witness. On a disk-miss transition, retain the compact witness until the full read has a delivered current success or rejection; then release the compact subscription. Keep the full subscription's witness lease for the remaining startup window even if a one-shot content waiter has settled; waiter completion must not leave an observation gap. Changing the frozen version or template source retires the obsolete flight and assistance, and starts work for the current identity through the existing owner. Sticky startup withdrawal must not be reset by a later stale success.
4. Preserve pre-auth registration, authentication bounds, the existing 15-second active content-attempt bound, account/transport generations, route/scope replacement, and SessionScope's startup retirement. Queued pre-auth keys remain governed by authentication ownership; route assistance is not an unbounded raw-body cache. Retiring the startup producer drops its own retained result/lease. A handed-off read or accepted receipt remains under its consumer's independent lifetime, and releases when that consumer retires.
5. Distinguish delivered live rejection from timeout, registration/transport failure, deliberate cancellation, and loss of optional assistance. A local assistance timeout cannot invent membership denial; a stale callback cannot publish content or withdraw a replacement owner. Keep full validation and omitted-body recovery when shared prose is unavailable.

This resolves the endpoint choice and request timing; implementation should refresh the traces against the current checkout, not reopen the design without recording a concrete contradiction. Template subscribers already using the same endpoint and `{}` arguments can share SDK work on a miss. Do not claim an unconditional duplicate transfer was removed, or that compact observations reduce backend work.

### 3D. Classify background failures correctly

Use `ReadAttempt.abortOutcome` to distinguish the warming deadline from deliberate abort/replacement/retirement. A genuine timed-out background acquisition enters the existing bounded backoff, as other eligible background failures do. Owner cancellation does not add a failure penalty. Keep explicit foreground Retry immediate and reset success/failure state through the existing lifecycle.

### Acceptance

- On a valid scoped saved/template disk-hit opportunity, startup uses the selected compact response and does not independently transfer a full body solely for an ignored result or witness. Unknown-scope cases have the separate behavior recorded above.
- On a known miss, the full-body key registers at the existing earliest opportunity, supplies the live witness, and hands useful work to the content owner. No compact-result prerequisite, duplicate body flight from different arguments, or unconditional discarded result is introduced.
- A stale/timed-out hint gets one bounded lookup before immediate body recovery. Compact-to-full handoff preserves live rejection witnessing until a delivered current full-read outcome.
- Disk misses, changed source/version facts, and omitted-content recovery still produce complete validated content for the correct owner.
- Current live denials and existing body-dependent rejection paths still withdraw the appropriate route/content; local assistance retirement does not invent a denial. Template source changes remain observable without transferring full prose on the compact path; its backend validation reads remain intact.
- Pre-auth query registration and current session/transport fences remain intact. Retiring startup subscriptions releases them without canceling independent accepted-content ownership.
- A background deadline blocks immediate rewarming through the existing backoff; explicit foreground retry remains available. Deliberately canceled or replaced work does not increase failures.
- Callable modules no longer serve as shared helper libraries for the affected responsibilities, and the direct validation cycle is gone. Quote identity output and refusal semantics are unchanged.

Run Convex code generation and backend type checks for each completed backend step, plus the mandatory performance suite after completed acquisition/scheduling steps. Run existing relevant startup, cache, loading-boundary, authoring, and backend cases only as needed to verify altered behavior. Record the exact startup query/argument and handoff traces for the decision-table rows, and gaps in exact failure-order/native coverage. Step 3D can complete and be checked before 3C.

## Phase 4 — Finish policy and supporting-logic ownership

Implementation status — November 30, 2026: steps 4A–4E complete. All consumers and existing module mocks use the final owners. Source preservation, targeted existing checks, backend types, production build, and loading exclusions passed; receipts and limitations are recorded in the journal.

These are five independent steps. Finish each move/split with its direct and transitive consumers; none requires the cache, startup, or other Phase 4 steps to complete.

### 4A. Contracts Home policy

Move `src/routes/(workspace)/home-page.ts` to `src/lib/contracts/home-page.ts`; update `Contracts` and `ContractsFrame` directly. Routes consume the domain policy.

### 4B. Document destination code loading

Split `src/lib/auth/destination-code.ts`. Put document import sharing and warming in `src/lib/workspace/destination-code.ts`, retaining auth/account preload orchestration in `src/lib/auth/account-preload.ts`.

For destination loading, preserve shared in-flight import promises, rejection cleanup/retry, and admission rules. Warming still downloads code without mounting surfaces or starting content queries. Keep the coordinator's demand imports lazy; relocating it must not make heavy document modules part of account or workspace entry closures.

### 4C. Shared integration test fixture

Move `tests/backend/hubspot/fixtures/hubspot-credentials.ts` to `tests/support/hubspot-credentials.ts` while both HubSpot and export suites require it. Update shared linked-contract support and suite consumers.

For test support, audit transitive consumers as well as direct imports. Preserve backend runtime groups, suite harness boundaries, fixture behavior, and existing assertions. This is fixture maintenance, not new coverage.

### 4D. Generic pure helpers

Move `src/lib/document/canonical-json.ts` and `iteration.ts` to `src/lib/utils/`, preserving behavior and direct imports. Coordinate any shared-file edits with content handoff work, but this move is not a prerequisite for it.

### 4E. Replacement-reference recognition

Move `src/lib/contracts/reference-recognition.ts` to `src/lib/playbook/reference-recognition.ts`, alongside the replacement editor's existing supporting logic.

### Acceptance

- Library contract components no longer import policy from the route tree.
- Document code loading has a workspace/document-destination owner, with account preload decisions remaining in auth. No cycle or eagerly imported document surface replaces the existing lazy boundary.
- Shared test support no longer reaches into another suite's private fixture folder.
- The generic helpers have concrete shared utility ownership; replacement-authoring logic lives with playbook consumers.
- Relevant existing loading-bundle exclusions remain enforced after emitted-path updates.

## Phase 5 — Apply the final tree and close documentation gaps

Implementation status: steps 5A–5D complete. Existing checks and source/doc audits are recorded in the journal; browser form/route presentation acceptance remains user-owned.

### 5A. Co-locate route-owned support

Move contract-settings field copy beside `src/routes/(workspace)/contracts/[id]/settings/` and the guide article layout beside `src/routes/(workspace)/guides/[slug]/`. Move the team invitation modal beside `src/routes/(workspace)/team/`. Keep genuinely reusable settings, guide, and modal primitives in their existing library domains. These route moves can finish independently of domain layering.

### 5B. Give shared form presentation UI ownership

Put the shared form presentation currently named `AuthButton` and `AuthTextInput` in `src/lib/ui/`, using names that describe their form roles. Reuse the existing UI primitives and preserve labels, validation attributes, focus behavior, and static Tailwind styling. Consolidate with an existing control only if its API preserves those behaviors cleanly; do not add a new form framework. This step does not depend on startup or native retention.

### 5C. Apply layers after the relevant owners are settled

Apply `components/` and `state/` layers consistently to the affected large auth, workspace, and data domains. Finish and review one domain at a time. Auth follows 4B's destination split and 5B's shared-control extraction. Workspace follows 2A's native adapter placement and 4B's destination split. Data follows 2A's native adapter placement, 2B's validation/receipt boundary, 2E's one-shot acquisition placement, 2G's error extraction, and 3C's startup ownership changes. Unrelated server transport, quote policy, fixtures, or other domains are not prerequisites.

Pure domain helpers remain at the domain root. Preserve meaningful concern folders such as `startup/`, `chrome/`, and `company-setup/`; keep small domains flat. In every move step, update all direct imports, affected fixture/harness paths, and emitted loading-root references together. Do not leave forwarding modules or introduce feature barrels. Keep the existing `ui/index.ts` and `guides/index.ts` convention.

### 5D. Repair living documentation against final owners

Repair `docs/account-routes.md` against the final destinations: workspace routes/admission and onboarding flow references. Audit living docs for abbreviated inline paths as well as full paths and Markdown links. This closeout needs the referenced auth/workspace/onboarding paths to be final; it does not wait for unrelated backend policy work. Preserve historical archive descriptions as history; change their links only when needed to resolve the intended historical/current reference.

### Acceptance

- Route-owned presentation/support is beside its route; shared form presentation has UI ownership and its previous behavior.
- Large affected domains use a consistent tree without erasing useful concern grouping or creating layers in small domains.
- Imports resolve to the actual final owners, with no transitional aliases or new feature barrels. Loading exclusions still pass for the final emitted paths.
- Living architectural documentation points to existing files and describes the final responsibility split. Pure move checks alone do not certify domain ownership.

## Phase 6 — Verify and record the result

Implementation status: complete for code-verification closeout. The [final evidence register](#phase-6--november-30-2026--closeout-complete) records every implementation step, retained automated receipts and remaining acceptance gaps. Phase 6 changed only this plan and the review tracker; application code and existing passing checks are unchanged.

### Automated checks during implementation

No application checks ran during the original planning pass. Implementation subsequently used the existing suites and tools under the repository's testing rules:

| Change | Required / appropriate verification |
| --- | --- |
| Caching, deferred writes, acquisition scheduling, warming/backoff | `npm run test:perf` is mandatory after these changes. Maintain affected existing fixtures/assertions. |
| Selection/recovery behavior | Relevant existing selection/loading component cases when necessary; source review of capture-phase ordering and ownership cleanup. |
| Backend helpers or startup query surface | Convex code generation, `npx tsc --project src/convex/tsconfig.json --noEmit`, and relevant existing backend cases when necessary. Read Convex guidelines first. |
| Broad import/owner moves and shared fixtures | Application/tool type checks, affected existing runtime groups where needed, and existing fixture behavior. |
| Final lazy loading and emitted paths | `npm run build` followed by `npm run verify:loading-bundles`. Build includes application/tool checks; do not duplicate them without a reason. |

Do not create new tests, expand coverage, or introduce browser automation. Routine maintenance of affected existing fixtures and assertions is allowed. Never weaken an assertion just to pass a changed implementation. Use full `npm run verify` only if the breadth of changed runtime behavior warrants the full existing gate; it runs all suites, the performance suite, build/type checks, and loading verification. Otherwise retain the targeted receipts and final build/loading checks.

Avoid repeatedly running unchanged passing checks. New changes or failures can justify another affected check. Preserve loaded-root coverage and exclusions when maintaining the verifier; do not remove a requirement merely because moving a file exposes it.

### Source review obligations and evidence limits

Audit actual exported responsibilities, direct/transitive consumers, and dependency direction. Check specifically that library policy does not import from routes, template browser validation does not import endpoint runtime, and affected callable roots are not helper libraries. These are review obligations; this plan does not add a new architecture checker.

For each completed step record what was demonstrated by source, what an existing automated case actually exercised, and what remains unverified. A passing work-count suite does not prove deployed latency. A metadata cursor does not justify a storage redesign. An import/bundle exclusion check does not prove good ownership or faster loading. Phase 6 consolidates retrospective evidence and user acceptance below. It does not claim to complete fresh-review weakness 3's detailed pre-pass named-assertion and exact failure-injection/reproduction mapping.

### User-run functional and speed acceptance

The user owns browser checks. Prepare a concise acceptance list when implementation is reviewable:

- Pending selection Retry by pointer and keyboard, successful restoration of the same candidate, outside dismissal, and Reload escalation after repeated import failure.
- Saved and template warm reopen with usable disk content, expiry/eviction pressure in a disposable environment, access withdrawal, source replacement, and scoped cleanup across tabs.
- Background warming timeout followed by backoff, with an immediate explicit foreground retry still working.
- Route invitation/forms and guide/settings presentation retain focus, labels, styling, and intended actions after moves.

Use the existing [comparable cold/warm protocol](rendering-snappiness.md#current-loading-costs-and-user-run-acceptance) for saved, template, and buyer surfaces. Compare matching builds, versions, roles, entry paths, storage/font states, and at least five samples per case. Record first exact usable pages, intended-action readiness, input continuity, and actual transfer scope separately. If there is no comparable baseline, record current behavior without claiming a gain.

Update measured acceptance only when the user supplies results. Until then, close code verification with browser/native and speed acceptance explicitly pending. Further scheduling, speculative loading, or storage/accounting redesign requires evidence from those results; it is not part of this plan.

## Completion checklist

- [x] 1: pending toolbar ownership and complete deferred recovery; browser acceptance pending.
- [x] 2A: coordinated native admission, all affected expiry policies, and template adapter ownership.
- [x] 2B: shared validation owner and accepted receipt handoff.
- [x] 2C: single-snapshot hints with existing negative/withdrawal filtering.
- [x] 2D: source-write cancellation and coalescing.
- [x] 2E: one-shot acquisition and all consumers moved to data.
- [x] 2F: shared server request transport and its consumers moved to server data.
- [x] 2G: generic errors and integration refusals extracted with their semantics preserved.
- [x] 3A: template endpoint/helper separation and cycle removal.
- [x] 3B: HubSpot quote identity owner and exact output preserved.
- [x] 3C: selected startup observations, all request-table paths, content handoff, and witness lifetime.
- [x] 3D: background timeout backoff with intentional cancellation and foreground Retry preserved.
- [x] 4A: contracts Home policy owner.
- [x] 4B: destination loading/account preload split and lazy boundary.
- [x] 4C: shared fixture placement and runtime boundaries.
- [x] 4D: generic utility ownership.
- [x] 4E: replacement-authoring helper ownership.
- [x] 5A: route support co-location.
- [x] 5B: shared form UI ownership and behavior preserved.
- [x] 5C: affected large-domain layers, each reviewed after its actual prerequisites.
- [x] 5D: living docs audited against final referenced paths.
- [x] 6: applicable automated receipts/source audits recorded; native/browser/speed gaps labeled separately and still pending.

Code implementation is complete when all implementation steps and their applicable automated/source gates pass. User-run browser and measured speed acceptance have separate status and cannot be marked complete from those checks alone.

## Excluded work

Keep L13's preview accounting redesign and R6's shared diagnostics extraction deferred. Do not implement the withdrawn recommendations L2, L3, L7, L8, L12, or R9. The review records why their proposed remedies were not justified.

## Implementation and planning journal

### Phase 6 — November 30, 2026 — closeout complete

- The user authorized the next phase. Reviewed the completed steps, retained check receipts, final dependency directions and outstanding acceptance obligations. Captured current file hashes and copies of both documents before this documentation-only closeout.
- Reused the passing final Phase 5 build/loading and affected runtime receipts because no subsequent application changes invalidate them. No new tests, browser checks or deployment were included. Native/browser behavior, exact startup races and measured speed remain separate acceptance obligations.
- Fresh dependency review passed across 653 source/support files and 3,033 resolved module references. Checked library-to-route direction, shared fixture ownership, the six affected template helper roots/eight template dependency files, nine browser validator runtime files, lazy destination loading, final domain layers and all 65 Phase 5 moves. This is a read-only source review, not a new repository architecture checker or runtime test.
- Existing performance cases exercise reopening and saved write/download bounds; scheduling cases exercise dispatch priority and queued cancellation. The selection cases exercise captured/native selection mapping. They do not demonstrate the exact native source/version pressure, pending-toolbar Retry failure or repeated-timeout/lease race sequences. Keep those gaps visible in the consolidated evidence and acceptance list.

#### Retained automated receipts

These checks ran during implementation, after the relevant changes. Phase 6 did not rerun unchanged passing tests or builds. Counts overlap between suites and phases; they must not be added into a total coverage claim.

| Check | Final applicable receipt | What it establishes / limit |
| --- | --- | --- |
| `npm run test:perf` | Phase 5: seven files / 38 cases; also passed after the final behavioral changes in Phases 2/3. | Existing saving, acquisition, cache and scheduling work/cost assertions hold. Does not demonstrate every new native/race sequence or physical latency. |
| `npm run test:ssr` | Phase 5: three files / 16 cases. Existing hydration fixture regenerated before the component run. | Existing loading/auth, title and startup-stream assertions hold; native storage, paint and pointer/focus behavior are outside this runtime. |
| `npm run test:client -- tests/client/downloads/buyer-download.test.ts` | Phase 5: one file / eight cases. | Existing buyer download behavior survives shared read/import changes. |
| `npm run test:components` | Phase 5: 23 files / 157 cases. | Existing component/provider/read/loader and harness assertions hold after final moves. Does not certify physical browser layout or the exact new failure sequences. |
| HubSpot/export backend cases | Phase 4: eleven files / 77 cases; Phase 3 HubSpot: seven files / 56 cases. | Existing backend behavior survives helper and shared fixture moves. These files received no later backend implementation changes. |
| Convex code generation and backend types | Phase 3: normal `npx convex codegen --typecheck enable`; Phase 4: backend `tsc` passed after utility imports moved. | Callable bindings/types match the helper/query changes. No backend changes in Phases 5/6 and no running-code deployment. |
| `npm run build` | Final Phase 5 build passed after the five import-type repairs; zero Svelte errors/warnings, tool types, SSR/client compilation and adapter output. | Final application/tool import paths and production compilation pass. Does not establish deployed behavior or speed. |
| `npm run verify:loading-bundles` | After the final Phase 5 build: 35 roots / seven groups; checker unchanged. | All existing heavy-import bans, anonymous-provider exclusion and demanded-module requirements hold. Does not measure a browser download. |
| Source preservation, formatting and links | Phase 5: 159 changed implementations/import identities/markup audited, 65 moves complete, 159 source/test files passed formatting, 113 living local Markdown links resolved. | Move bodies and ordinary literals are preserved. Phase 6 adds the dependency review and document-only scope/link/checklist checks. |

The journal retains the targeted Phase 1 selection/loading cases, Phase 2 recovery/authoring cases, Phase 3 startup/authoring cases and Phase 4 Home/creation/selection cases. The final broader component/SSR receipts supersede those narrower import-move checks without making their uncovered scenarios tested. No new cases or assertions were added or weakened.

#### Implementation evidence register

Every row is implemented. Source evidence establishes the described mechanism; the automated column describes existing coverage rather than claiming a direct regression case for each finding. Paths below are relative to `src/lib/` unless a different root is given.

| Step / findings | Final mechanism or owner demonstrated by source | Existing automated evidence and remaining limit |
| --- | --- | --- |
| 1 / L10, L9 | `ui/PendingInteraction.svelte` and `document/components/tools/SelectionToolbar.svelte` bind pending/loaded controls to the same toolbar owner; Reload propagates through both deferred surfaces and the discussion consumer. Candidate and capture ordering checks remain. | Phase 1 selection/loading cases and final component/build checks passed. Exact failed-import pointer/keyboard Retry, transition focus and Reload escalation remain user acceptance. |
| 2A / L1, L11, R18 | `data/immutable-source-storage.ts`, `immutable-storage.ts`, `storage-maintenance.ts` and `template-storage.ts` coordinate source/version admission, protect reused sources, reclaim expired/orphan rows before budget selection and publish committed inventory. Workspace configures scope/lifetime. | Perf cache/write assertions passed. Exact native old-source pressure, original-write expiry ordering, transaction publication and cross-tab cleanup remain unverified. Saved content keeps its existing no-expiry policy; buyer/template retain seven days. |
| 2B / L4, R14 | `templates/content-validation.ts` owns exact-object/company acceptance; document/source and playbook own their predicates. The disk adapter issues private per-instance receipts, and saved/buyer owners admit verified content under current identity/access/attempt fences. | Perf disk reopen and immutable write/download counts passed. Digest invocation counts and every buyer failure/forged/cross-adapter receipt order were source-reviewed rather than newly instrumented. |
| 2C / L5 | `data/content-manifest.ts` selects request hints from one validated snapshot, filtering both negative sets and failed/withdrawn owners. | Perf passed. One-read count is a source guarantee, with no new manifest-read instrumentation. |
| 2D / L6 | `playbook/state/template-source.svelte.ts` retains/cancels the source-write queue handle and coalesces current prose; callback identity/generation fences remain. | Perf and authoring cases passed. Exact cancellation-time capture reclamation is source evidence, with no heap or physical scheduling measurement. |
| 2E / R7 | `data/query-once.ts` owns stateful one-shot acquisition; production/test consumers import it directly. | Preserved implementation/import audit, relevant runtime groups and build passed. No forwarding owner. |
| 2F / R13 | `server/data/request-reads.ts` owns the bounded transport shared by buyer/workspace; workspace retains credentials/admission. | Preserved transport syntax and startup/title SSR deadlines, abort and stream separation passed. No new browser transport-cancellation guarantee. |
| 2G / R17 | `data/convex-error.ts` owns generic decoding; `integrations/hubspot-refusals.ts` owns durable integration refusal policy. Saved models keep saved responsibilities. | Exact helper-body audit, runtime consumers and build passed; refusal semantics were preserved. |
| 3A / R10 | `src/convex/templates/lib/{pointer,versionPolicy,versionReads,versionWrites,release,validation}.ts` own shared helpers. Callable consumers use libraries; the affected template dependency graph is acyclic. | 31 declarations, certification handler and backend consumers audited; codegen, backend types, perf and backend cases passed. |
| 3B / R20 | `src/convex/hubspot/lib/quoteIdentity.ts` owns the sole HubSpot quote identity flow. | Exact identity/hash body audit, HubSpot cases and backend types passed. |
| 3C / L14 | `data/startup/acquisition.ts` and startup saved/template registration choose early full content for known misses or compact observation plus one bounded lookup for possible hits. Producer/consumer leases and current owner/source/route/transport fences retain useful content and delivered rejection facts. | Final Phase 3 perf/startup/authoring/SSR checks passed; final Phase 5 import/runtime checks passed. Exact new lease, compact-to-full, late-settlement and accepted-stream race orders remain unverified. Compact/hinted live responses still perform complete backend validation; no CPU or measured-speed gain is claimed. |
| 3D / L15 | `contracts/snapshot-cache.ts` counts genuine background timeout/transport failure in backoff, excluding deliberate cancellation/replacement/retirement; foreground demand keeps its immediate path. | Perf passed. Exact repeated-timeout/backoff and immediate foreground retry ordering remains source-reviewed and awaits controlled acceptance. |
| 4A / R2 | `contracts/home-page.ts` owns Home policy; contract components import their domain directly. No library imports a route module. | Policy/markup preservation audit, existing Home cases and final component/build checks passed. |
| 4B / R5 | `workspace/destination-code.ts` owns shared dynamic loaders; `auth/account-preload.ts` owns account/route warming and admission orchestration. No static imports in the destination loader. | Coordinator body/import audit and final component/build/loading checks passed. Exact failed-download import counts were not newly instrumented. |
| 4C / R4 | `tests/support/hubspot-credentials.ts` owns the shared fixture; support no longer imports a private backend suite. | Fixture syntax/import audit, 77 HubSpot/export cases and backend types passed. Assertions and runtime groups unchanged. |
| 4D / R12 | `utils/canonical-json.ts` and `utils/iteration.ts` own shared pure helpers, including their backend consumers. | Exact helper bodies, consumers, backend types and build passed. |
| 4E / R19 | `playbook/reference-recognition.ts` belongs to its sole replacement-editor consumer; numeric continuation retains the original literal period. | Strict ordinary-literal/body audit and build passed after the move-script repair. Existing selected cases do not directly assert this parser continuation. |
| 5A / R8, R11, R15 | Settings field copy, guide article layout and team invitation modal live beside their sole routes; reusable primitives remain libraries. | Implementation/markup/import preservation and final component/build checks passed. Physical route presentation and interaction remain user acceptance. |
| 5B / R16 | `ui/FormButton.svelte` and `ui/FormTextInput.svelte` serve auth, onboarding and template intake with original bindings, labels, validation, focus effect and styling. | Original behavior/markup source audit and build passed. Native entry/intake focus and visual behavior remain user acceptance. |
| 5C / R3 | Auth/workspace/data use component/state layers; pure policy and startup/chrome/setup concerns keep their real owners. All 65 moved paths are gone; no forwarding files or new barrels. | All-consumer dynamic/type/mock import audit, final perf/SSR/client/component/build/loading checks and fresh dependency review passed. Organization alone establishes no speed gain. |
| 5D / R1 | Living docs name final auth/workspace/onboarding, route/UI and startup owners. Only intended current-file archive links changed; historical evidence remains historical. | Living link and archive prose-preservation audits passed. Final Phase 6 document links/statuses/checklist checked. |

#### Acceptance still pending — user runs

All rows below remain **not exercised in the browser/native environment**. Use disposable profiles/data and available controls; when an exact outcome or order cannot be produced, record **not exercised** rather than treating offline mode, a source argument or a green suite as equivalent. This list prepares the existing plan obligations; it adds no test harness or instrumentation.

| Area | Sequence and expected observation | Current status |
| --- | --- | --- |
| Selection recovery | Cause a recoverable selection-surface import failure; activate Retry by pointer and keyboard. The same candidate returns; outside interaction or owner/snapshot replacement dismisses it. Repeated failed recovery offers Reload, which runs only on activation. | Pending user results. Exact failure injection may require controls unavailable in a normal session. |
| Native retention and expiry | Warm-reopen saved/buyer/template content. With disposable controlled inventory, reuse an older source while admitting a new dependent version whose complete pair fits the applicable budgets; both survive. In buyer/template storage, age original writes beyond seven days and apply pressure; expired rows are reclaimed before eligible fresh rows, and duplicate admission does not renew age. Saved content remains without native expiry. | Pending native sequence/inventory evidence; routine warm reopen alone does not establish the pressure or expiry case. |
| Ownership and startup | Exercise access withdrawal, source/version replacement, tab scope cleanup and workspace hold/resume. Separately exercise valid disk hit, missing/stale/timed-out hint, accepted stream during compact observation, cancellation/replacement and late full success/rejection. Only current owners publish; startup retirement cannot withdraw independently owned accepted content. | Pending user results and exact startup race coverage. The source-reviewed request/lease table is not a direct browser reproduction. |
| Warming recovery | Let a genuine background read time out, then observe increasing bounded backoff after repeated failures; explicit foreground retry still starts immediately. Deliberate cancellation/replacement/retirement does not count as a failure. | Pending controlled timeout/retry ordering; unavailable controls must be recorded. |
| Route and form presentation | Exercise invitation, auth/onboarding and template intake; inspect guide and contract settings. Labels, validation, focus, styling and intended actions remain coherent. | Pending physical interaction/presentation acceptance. |
| Measured loading | Follow the [comparable cold/warm protocol](rendering-snappiness.md#current-loading-costs-and-user-run-acceptance) for saved, template audiences and buyer: matching build/version/role/entry/storage/font/device conditions, at least five samples per case, first exact usable pages, intended action, input continuity and actual transfer scope separately. | Pending raw samples. Without a comparable baseline, report current behavior without a gain claim. Historical bundle sizes are not current wire measurements. |

Final closeout: all 27 recommended findings and 22 execution/checklist entries are complete for implementation/code verification. Retained classifications remain 14 Schedule / 13 Include / two Defer; all six withdrawn recommendations stay withdrawn. Hash comparison across 989 source/test/script/doc/root files confirms that only this plan and the review tracker changed in Phase 6. All ten local Markdown links/anchors in these two documents, finding/step/checklist consistency and Markdown hygiene passed. No tests/builds were rerun, no application code or assertions changed, and no browser/native results or speed gains were inferred. User acceptance remains open in the table above; the exact pre-pass assertion/injection mapping remains a separate refinement.

### Phase 5 — November 30, 2026 — implemented

The following bullets preserve intermediate checkpoints. The responsibility table and final receipts at the end of this entry establish its completed status.
- Runtime receipts: mandatory `npm run test:perf` passed seven files / 38 cases; `npm run test:ssr` passed three files / 16 cases and refreshed the existing hydration fixture before component checks; `npm run test:client -- tests/client/downloads/buyer-download.test.ts` passed one file / eight cases; `npm run test:components` passed 23 files / 157 cases. The full existing component group is justified by shared provider/read/loader and harness imports across its surfaces. No cases or assertions were added or weakened.
- First build surfaced five missed TypeScript `import(...)` type references. Updated those module specifiers, expanded both rewriting and auditing to import-type nodes, and reran the build. These are erased type references; runtime test receipts remain applicable. The final source audit now covers 159 changed implementations and all source/test/script imports, normalizing formatter-only parentheses and final blank lines while preserving ordinary literal tokens and markup content.
- Living-doc audit checked 113 local Markdown links with no broken targets. Four missing inline script/module paths explicitly describe removed historical tools and remain as history. Archive maintenance changed 34 current-file link targets in six documents only. Final auth/workspace/data roots have no stray Svelte components/rune modules, and all 65 moved paths are absent. Application/tool checks now pass with zero Svelte diagnostics; final build/loading verification is in progress.

- Steps 5A/5B moved and preserved: three route-owned files and two UI wrappers, with all direct consumers renamed/imported. Auth then moved 13 components/four rune modules; workspace moved 27 components/eleven rune modules (including nested chrome/setup owners); data moved one component/four rune modules. Pure helpers and startup concern grouping remain. All 65 old paths are gone, with no forwarding modules or new barrels.
- Expanded the import audit to unchanged consumers after it caught missed extensionless rune imports: resolving paths against the progressively edited filesystem had lost `.svelte.ts` identity. The move mapping now resolves old identities independently of deletion order. Repaired the missed consumers; the audit passes for 158 changed implementations and all source/test/script imports, with ordinary literals and markup preserved apart from the two intentional form component names.
- Living docs now describe final auth/workspace/data layers, route/UI ownership and onboarding paths. Corrected stale full-body-only startup descriptions in account routes and rendering guidance. Updated only current-file link targets in six archived documents; their historical prose and inline evidence paths remain. Mandatory performance, affected runtime groups and final production/loading checks follow.


- Refreshed instructions, current consumers and the dirty checkout; captured a pre-edit source/test/docs/scripts snapshot. Implementing steps 5A–5D under the next-phase instruction.
- Route-owned contract field copy, guide article layout and team invitation modal move beside their sole route consumers. Shared form wrappers become `ui/FormButton.svelte` and `ui/FormTextInput.svelte`, preserving their APIs, styling and focus behavior.
- Review auth, workspace and data layers one domain at a time after these owner decisions. Preserve startup, chrome and company-setup concern folders. Rewrite actual module specifiers and module mocks only; ordinary literals must stay unchanged. Existing assertions/runtime groups and loading-checker exclusions remain intact. No new tests or browser automation.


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

Steps 5A–5D are complete. Phase 6 subsequently consolidated the final code-verification closeout above. Native retention/expiry, exact startup lease/race/backoff coverage, physical selection/form/route behavior and comparable cold/warm speed acceptance retain their earlier limits; no new runtime instrumentation or browser checks were added.

### Phase 4 — November 30, 2026 — implemented

- Refreshed repository instructions, Phase 4 scope, direct/transitive consumers, and the existing dirty checkout. Read Convex guidelines before updating the two backend utility imports. Captured a pre-edit snapshot for a phase-specific preservation audit.
- Implementing steps 4A–4E only. The shared fixture is `tests/backend/hubspot/fixtures/hubspot-credentials.ts`: shared linked-contract support carries it into both HubSpot and export suites. Contract component harnesses remain suite-local.
- Document loader sharing/warming will live in workspace; account route/component preload orchestration will live in the clearly named `auth/account-preload.ts`. Update all consumers and existing module mocks directly, without forwarding modules. Preserve admission callers, demand timing, shared import promises, and rejection cleanup.
- Generic canonical JSON and generator helpers move to utilities unchanged; the replacement-reference parser moves to playbook unchanged. Existing assertions and runtime groups will be preserved. No new tests or browser automation.

- Steps 4A–4E are now edited with all direct imports and existing module mocks updated. The old mixed auth coordinator and five moved paths are gone; no forwarding files remain. The read-only snapshot audit passed: 39 application/test/support implementations and Svelte markup preserved, plus all eight coordinator declarations preserved across the split.
- No old module paths remain in application/test/script imports. Shared support no longer imports the HubSpot suite-private directory; Contracts library components no longer import route policy. Formatting is applied only to changed source/test files. Required performance, targeted runtime checks, backend types, and final build/loading checks are next.

- First check receipts: mandatory `npm run test:perf` passed seven files / 38 existing cases; combined HubSpot/export backend runs passed eleven files / 77 cases; loading SSR passed one file / three cases and regenerated the existing hydration fixture; backend TypeScript checking passed. No cases or assertions were added or weakened. Targeted components and final build/loading verification are next.

- Targeted components passed five files / 65 cases (Home, creation, loading/provider hydration, and selection gap/gesture). A first production build passed with zero Svelte diagnostics and tool checks; loading verification passed 35 roots / seven groups.
- Final inspection caught a move-script error: rebasing every relative-looking string changed the reference parser’s literal period into `../contracts`. The first audit also normalized that literal and incorrectly reported preservation. Restored the period and narrowed audit normalization to actual dynamic imports and module mocks, preserving all ordinary literals. The stricter audit detected the bad version and passes after correction for all 39 implementations/markup and eight split declarations. Existing cases did not cover that parser continuation. Refreshing the final build/loading receipt after correction; no new tests added.

- Final receipts after the parser correction: the stricter preservation audit and formatting checks passed; `npm run build` passed with zero Svelte errors/warnings, tool checks, and SSR/client production output; subsequent `npm run verify:loading-bundles` passed 35 roots / seven groups. The checker and its exclusions were unchanged. Backend type checking used `npx tsc --project src/convex/tsconfig.json --noEmit --incremental false`; only two existing backend import paths changed, with no callable/API changes or generated-file edits.
- Runtime receipts: `npm run test:perf` passed seven files / 38 existing cases. `npm run test:backend -- tests/backend/hubspot tests/backend/exports` passed eleven files / 77 cases. `npm run test:ssr -- tests/ssr/loading.test.ts` passed one file / three cases before the existing hydration test. `npm run test:components -- tests/components/home/home-snappiness.test.ts tests/components/creation/creation-snappiness.test.ts tests/components/loading/loading-boundaries.test.ts tests/components/viewer/selection-gap.test.ts tests/components/viewer/selection-gesture.test.ts` passed five files / 65 cases. These existing cases do not directly assert the parser’s numeric continuation, so their earlier passing receipts are supporting evidence only for that behavior; the final build/loading and strict source audit were refreshed for the corrected parser.
- Scope closeout: 27 application files, 14 existing test/support files, and two docs modified/added; six old paths moved away. Final newline/whitespace and pre-edit scope audits passed. No new cases/assertions, script/config/generated-file changes, browser automation, deployment, staging, commits, or Phase 5 work.
- Move-script lesson for later phases: rebase only actual module specifiers and explicitly identified module mocks. Ordinary string literals must remain byte/token-identical; never normalize all path-looking strings in the preservation audit. Passing broad runtime suites and type checks did not catch this parser literal error.

#### Phase 4 responsibility and evidence closeout

| Step | Final owner / dependency direction | Demonstrated evidence and limit |
| --- | --- | --- |
| 4A / R2 | `contracts/home-page.ts`; `Contracts` and `ContractsFrame` import their domain policy directly. | All policy bodies and component markup preserved. Existing Home cases cover scoped previews, live/read precedence, search and input continuity; physical browser acceptance remains user-owned. |
| 4B / R5 | Workspace owns five shared demand loaders plus warming; `auth/account-preload.ts` owns route/account component preload orchestration. | All eight original declarations, admission callers and demand timing preserved by source audit. Workspace loader has no static imports; account components and heavy document modules remain dynamic. Existing creation/provider/SSR checks passed; emitted heavy-import/public-provider exclusions passed. Exact import-count/rejection-retry timing was source-reviewed rather than newly instrumented. |
| 4C / R4 | `tests/support/hubspot-credentials.ts`; linked-contract support and HubSpot suite consumers import it directly. | Credential fixture bodies, existing assertions and backend runtime groups preserved. All 77 HubSpot/export cases passed, including the transitive export consumers. Contract component harnesses remain suite-local. |
| 4D / R12 | Canonical JSON and generator completion live in `utils/`, with all source/backend/support/selection consumers updated. | Both pure helper bodies preserved. Performance, backend types, selection components and the production build passed. No identity algorithm or scheduling behavior change was introduced. |
| 4E / R19 | `playbook/reference-recognition.ts` beside the replacement editor’s supporting logic; document model/catalog imports retained. | Corrected parser body is token-identical to the original under the stricter audit; the build compiles its sole production consumer. Existing selected cases do not directly assert numeric address continuation, and no new parser tests or browser check were added. |

Earlier native retention, startup race, browser and measured-speed gaps remain pending; these organization checks do not establish a loading-speed gain. Phase 5 was subsequently authorized and implemented; its current receipts are recorded above.

### Phase 3 — November 30, 2026 — implemented

- Refreshed repository instructions, Convex guidelines, the dirty checkout, and Phase 3's specified boundaries. Captured a pre-edit source/test/doc snapshot to distinguish this phase from existing changes.
- Implementing steps 3A–3D only. No new tests, browser automation, deployment, staging, or commits are included.
- Confirmed the template callable/helper import cycle and the sole HubSpot quote-identity consumer. Startup currently registers full bodies and discards saved success; its template observation lacks source ID. Tracing final owners and session retirement before changing acquisition.
- Steps 3A and 3B implemented: direct helper consumers now use pointer, version-policy/read/write, validation, and release libraries; the sole quote helper consumer uses HubSpot. Backend type checking passed; all 38 existing performance cases passed after the save-helper refactor.
- Code generation rejected hyphenated Convex filenames before accepting the configuration. Corrected the planned HubSpot destination and new helper names to camelCase, as Convex requires. Regeneration will be repeated after the endpoint additions.
- Step 3D implemented: background failure backoff now includes `abortOutcome.kind === 'timeout'` and excludes deliberate cancellation/replacement/retirement. Explicit foreground demand keeps its existing immediate path. The 38-case performance suite passed again; exact repeated-timeout/backoff ordering is source-reviewed, not newly tested.
- Added the two compact callable responses using the same complete backend reads as their full counterparts. Full authoring source now includes source ID; route-content prose representation is unchanged.
- Backend code generation and its type checking passed after the filename correction. The CLI's component analysis is read-only and does not deploy running code.
- Conditional startup acquisition now retains one route body/read witness on the underlying transport; body waiters own separate leases, reuse captured arguments, and preserve the producer's live subscription after first settlement. Saved state changes replace the version producer. Compact-to-full switching releases the compact witness only after a delivered full outcome.
- Final saved/template owners are being connected to this handoff before their own acquisition. Accepted stream content can use the matching compact witness; a miss falls through after the existing single optional lookup without waiting for observation metadata.
- Found an eligibility detail during implementation: the template assistance getter requires authentication, so it cannot classify an already available bootstrap before auth. Added a separate scoped opportunity getter for query selection only; it preserves browser/session/route/scope/live-fact matching while leaving assistance admission authenticated. Pending bootstraps still take the early full path.
- Full authoring source fixtures now carry their matching source ID; no cases/assertions were added. Application/tool checks passed. Performance suite: 38 existing cases passed. Targeted loading/authoring/creation: 40 existing cases passed; startup/title SSR: 13 passed; HubSpot: 56 passed.
- Final handoff review tightened supersession: outgoing producers no longer publish late rejection facts after release, while transferred consumer leases may finish independently. Complete disk-miss fallback suppresses omission hints, preserving immediate unhinted recovery under the original deadline.
- Resolved a witness nuance in the planned source-only hint path: hinted `frozenContent` previously skipped source chunks. The live frozen endpoint now consumes a library helper that performs the complete unhinted read, then projects out hinted prose. Both full and compact startup choices retain body-dependent rejection/reactive dependencies. Existing server route-stream omission retains its separate helper behavior. This reduces transfer only; hinted live frozen reads now do the complete server source read and no backend CPU improvement is claimed.
- Source audits confirm unchanged syntax for 31 moved template declarations, the `certify` handler, quote identity hashing, 12 backend consumer implementations, and the two affected performance-test implementations. The saved omission decision was extracted into a private helper; the observed-read wrapper is the intended functional addition.
- Application/tool checks and a first production build passed. Final review added explicit generation/withdrawal/current-scope gating to saved opportunity selection, cancellation checks before starting a fallback producer, and captured source ID across compact awaits. Raw source acceptance now publishes success after source validation; compact promotion reuses already-validated prose. Final checks are being refreshed after these changes.
- Final receipts: `npm run test:perf` passed seven files / 38 existing cases after the last acquisition changes. `npm run test:components -- tests/components/loading/loading-recovery.test.ts tests/components/authoring/authoring-snappiness.test.ts tests/components/authoring/authoring-panel-snappiness.test.ts tests/components/creation/creation-snappiness.test.ts` passed four files / 40 existing cases after the last source changes. `npm run test:ssr -- tests/ssr/startup-streams.test.ts tests/ssr/contract-titles.test.ts` passed two files / 13 cases. `npm run test:hubspot` passed seven files / 56 cases. No assertions were weakened or new cases added.
- Final backend receipts: `npx convex codegen --typecheck enable` passed after the observed-read helper was added; standalone `npx tsc --project src/convex/tsconfig.json --noEmit --incremental false` also passed during the backend split. Generated bindings came from the normal CLI, then repository formatting; only `api.d.ts` has a final change, adding the library module declarations and inferred callable types. The CLI analyzes components against the configured deployment without deploying running code.
- Final `npm run build` passed after the last cancellation/source-status changes: application checks (zero Svelte errors/warnings), tool type checks, SSR/client production compilation, and adapter output. The subsequent `npm run verify:loading-bundles` passed 35 roots across seven groups, including heavy-import bans, anonymous-provider exclusion, and demanded document modules. No loading-checker changes were needed.
- Source guarantees checked: exact quote hashing/certification/helper behavior through the ownership split; direct consumers with no forwarding modules; source ID plus fingerprint matching; full backend validation before compact/omitted live response projection; producer release separated from consumer cancellation; late outgoing rejection fenced; no new body start after cancellation/retirement; classified timeout backoff with immediate foreground demand. Existing runtime cases exercise bounded reads/recovery, source sharing, source/version replacement, authoring cancellation/precedence, saved loading/creation/saving, server stream deadlines, and quote reuse/uncertainty/refusal flows. They do not instrument every newly introduced startup choice, subscription/argument count, compact/full rejection order, or transferred-lease race.
- User acceptance remains pending: valid complete native hit versus stale/expired/missing hint; accepted-stream promotion while compact observation is pending; cancellation and route/source/version/transport replacement during lookup/handoff; late full success/rejection after one-shot settlement and after startup retirement; repeated 15-second background timeout/backoff and immediate foreground Retry; cold/warm transfer and latency using the existing comparable-build protocol. No browser/native runs, new coverage, or measured speed claims were made.
- Scope closeout: 34 application files and one normally generated binding modified/added, six existing test/support files maintained, and these two docs updated; the old document-export quote helper path moved away. Performance-test changes are imports/formatting; component/support changes add the required source identity to existing payloads without changing assertions/runtime groups. No scripts, configuration, unrelated checkout changes, staging, commits, or later-phase implementation were included. Steps 3A–3D are complete; Phase 4 and later await instruction.

Actual startup request/owner traces (source-reviewed; exact browser sequences remain acceptance):

| Opportunity | Registered query and retained body | Final owner and witnessing |
| --- | --- | --- |
| Matching saved scope, no complete version/source pair | `frozenContent({ versionId, hints: capturedSnapshot })`; source-only hints may omit transferred prose after full backend source validation. Unknown scope uses `{ versionId }` as soon as its existing key is available. | `ContractSnapshotCache` adopts the producer's exact body before another primary lookup/query, validates the raw wire, and handles any omitted-source miss within that version attempt. State/preferences/viewer remain separate witnesses. |
| Matching template scope, no source hint | `authoringSource({})` immediately, alongside rep structure; source ID and fingerprint are published from that body. | `TemplateSource` adopts the retained body before native lookup, validates source content, and enforces current source/generation/access/provenance. Full subscription retains its startup witness lease after the waiter settles. |
| Possible complete native hit | Saved `frozenObservation({ versionId })`; template `authoringObservation({})`. Both execute the full backend validation read and return only identity facts. | Existing owners perform one optional 250 ms primary lookup independently of observation settlement. A valid independent disk hit starts no full startup body. Accepted streamed content uses the matching compact facts instead of a discard-only body query. |
| Stale/missing/failed/timed-out primary lookup | Saved starts unhinted `frozenContent({ versionId })`; template starts `authoringSource({})`. | Immediate full fallback under the same owner deadline; no second primary lookup or compact-result prerequisite. Compact lease remains until a current full success or delivered rejection takes over; full producer remains for the startup window. |
| Accepted complete memory/stream receipt available at selection | Compact query selected from a matching owner opportunity; raw/pending streams do not qualify. | Saved frozen identity must match its private accepted wire; template compact source ID/fingerprint must match accepted prose and current bootstrap/structure clocks. Independent content ownership survives release of startup's producer lease. |
| Unmatched scope, replacement generation, unreadable manifest, or pending bootstrap | Preserve early full acquisition; a late bootstrap does not restart query selection merely to classify cache scope. | Current final owners still validate and fence adoption. Already-dispatched bytes are not claimed as avoided; warm-handoff and latency improvements are not guaranteed in this case. |


### Phase 2 — November 30, 2026 — implemented

- Refreshed the native adapters and their production/test consumers in the existing dirty checkout. Phase 2 includes steps 2A–2G; later phases are outside this implementation.
- Confirmed independent queued source/version writes, age-blind trimming in both buyer and template stores, repeated manifest reads during hint filtering, discarded source-write cancellation handles, and disk wire rematerialization in both saved and buyer owners.
- Starting with coordinated admission/expiry and template adapter placement. Preserve the native deadlines, scoped lifetime, original-write age, committed manifest serialization, and existing assertions. Required performance checks will run for each completed cache/scheduling step; browser checks and new tests remain excluded.

- Step 2A implemented: source/definition members are prepared before one admission transaction; duplicate sources participate in protection without renewing their write age. Retention accounts for both members, retains source-backed definitions together, and removes expired/invalid metadata and orphan definitions before budget selection. Byte, count, and source/version group limits remain enforced; a pair that cannot fit aborts without publishing a complete admission.
- Template native implementation/types now live in `data/template-storage.ts`. Workspace's small `read-storage.ts` owns scoped construction and resource retirement; source/detail consumers import the data owner directly. Buyer/template admission and deferred maintenance apply original-write age before LRU; saved content retains its existing no-native-expiry policy.
- Step 2A receipts: `npm run test:perf` passed all 38 cases across seven files; `npm run check` passed with zero Svelte errors/warnings and tool type checks. Source review covers the supported pressure/expiry sequences, but the suite does not establish every exact native L1/L11 scenario, cross-tab eviction sequence, or deployed latency. Refinements to duplicate suppression and failed protection were followed by another passing performance run. No assertions or fixtures changed.
- Continuing with Step 2B: split browser validation by template/source/playbook/saved responsibilities and retain storage-issued, instance-checked verification receipts through owner admission.

- Step 2B implemented: template acceptance/its exact-object/company WeakMap now live in templates, source predicates in document/source, item predicates in playbook, and saved validation remains in contracts. Generic scalar/bounded-array predicates live in utilities, with domain limits supplied by the validators; no endpoint runtime imports or second source representation were introduced.
- Storage returns an opaque receipt registered in a private per-adapter WeakMap after materialization, digest checks, domain validation, and saved wire/count checks. Admission checks the live issuing adapter, exact validation scope/version, current attempt/access/owner, and provenance. Saved/buyer owners reuse the materialized content; raw query/stream inputs still use complete existing verification. Existing immutable owner/version consistency checks remain necessary and intact.
- Step 2B receipts: 38 existing performance cases passed, including actual saved disk reopen and immutable-write counts; application/tool checks passed. These cases do not directly count digest calls or exercise every buyer failure-order/forged-receipt combination. Source review confirms the disk branches cannot call the raw materializer and unissued/cross-adapter receipts cannot establish acceptance.
- Step 2C implemented: request hints check owner state once, read/validate one manifest, and filter its records directly against both negative sets. Empty/failed/withdrawn owners produce no hints. The existing 38-case performance suite passed; the one-read guarantee is from source inspection rather than new instrumented coverage.
- Step 2D implemented: retain the source queue cancellation handle; cancel at source publication/epoch changes, access invalidation, replacement, startup retirement, and destruction. One source queue key coalesces current accepted prose, while callback-time identity/generation/provenance checks remain. The existing 38-case performance suite passed; exact capture reclamation is a source guarantee, with no heap/timing claim.
- Continuing with independent steps 2E–2G: move one-shot SDK acquisition to data, server request transport to server/data, and generic Convex messages/integration refusal predicates to their consumers' shared owners. No fixture assertions or test coverage changed.

- Steps 2E–2G implemented with every production/test consumer updated directly. One-shot query acquisition/client types now live in `data/query-once.ts`, server transport in `server/data/request-reads.ts`, generic Convex messages in `data/convex-error.ts` (`convexErrorMessage`), and durable HubSpot refusals in `integrations/hubspot-refusals.ts`. Saved models retain saved-contract responsibilities; no forwarding modules or new barrels remain.
- Source/syntax audit: extracted template, source, playbook, and saved predicate bodies preserve their previous checks; generic message and refusal function bodies are unchanged. Both moved transport modules have identical TypeScript syntax apart from formatting. The three changed test/support files update imports only (plus formatting); assertions and runtime groups remain intact. Closed/cross-adapter/wrong-scope receipt admission is fenced by private registration, and the receipt facts/content/wire are immutable.
- Integration receipts: the targeted loading-recovery and two authoring snappiness files passed 17 existing cases. They exercise bounded buyer reads, view replacement/access withdrawal, discussion rejection/retry, source sharing, authoring demand/cancellation, and optional-record work/byte bounds; they do not directly cover native source-queue capture reclamation. The existing startup-stream and contract-title SSR files passed 13 cases, including server deadlines/abort, immediate stream framing, route denial/error identity, and streamed title/content separation.
- Final refinement: froze the receipt's private verification facts and simplified saved predicate imports. The required performance suite passed again (38 cases); a fresh production build and subsequent loading-boundary verification are the remaining closeout gates. No application/browser checks beyond the named existing suites were added.

- Final closeout receipts: `npm run build` passed, including zero Svelte errors/warnings, tool type checks, production SSR/client compilation, and the Vercel adapter. `npm run verify:loading-bundles` then passed all 35 roots across seven groups, retaining heavy-import bans, anonymous-provider exclusion, and demanded document modules. The final `npm run test:perf` passed all 38 cases after the receipt/import refinements. Targeted commands were `npm run test:components -- tests/components/loading/loading-recovery.test.ts tests/components/authoring/authoring-snappiness.test.ts tests/components/authoring/authoring-panel-snappiness.test.ts` (17 cases) and `npm run test:ssr -- tests/ssr/startup-streams.test.ts tests/ssr/contract-titles.test.ts` (13 cases). Formatting and source/import audits passed. Checks earlier in this journal describe completed intermediate checkpoints.
- User-run Phase 2 acceptance still pending: saved/buyer warm reopen, access withdrawal and version/source replacement; the supported reusable-old-source pressure scenario with a pair that fits; seven-day original-write expiry before LRU for buyer/template caches, including fresh duplicate admission; workspace hold/resume and membership/account cleanup across tabs. Existing tests do not cover every exact native pressure/expiry/publication order, every buyer receipt failure order, or physical browser eviction. Disk foreground-owner reuse is implemented, while startup's independent full-body witness remains unchanged until Phase 3; no overall transfer or speed improvement is claimed yet.
- Scope closeout: 42 application files and three existing test/support files modified/added; two original transport paths moved away; this plan and the review tracker updated. Test/support changes are imports/formatting only, with assertions and runtime groups preserved. No Convex, generated source, scripts, configuration, new tests, browser automation, external actions, staging, or commits were included. Steps 2A–2G are checked; Phase 3 and later remain unimplemented.

### Phase 1 — November 30, 2026 — implemented

- Re-read repository instructions and affected source in the existing dirty checkout. Confirmed that document pointer/focus capture runs before Retry's target handler, and the pending feedback lacks the toolbar binding used by the loaded surface. Both pending consumers omit `reloadRecommended`.
- Exposed the pending element as a bindable prop and made pending/loaded selection surfaces mutually exclusive consumers of the same binding. The existing source-toolbar effect releases the old element and binds the replacement; candidate/snapshot checks and outside dismissal remain with the existing document owner.
- Forwarded Reload escalation through deferred menus and selection tools, using the existing explicit `window.location.reload()` action. Kept the pending root mounted during Retry, with disabled retry feedback, so recovery retains its ownership boundary while the import is in flight.
- Next: format changed components, check the production build and lazy-loading boundaries, and run relevant existing loading/selection cases. No caching or scheduling implementation changed, so the performance suite requirement does not apply to this step. Physical pointer/focus behavior and failed deployment chunk recovery remain user acceptance.
- Validation update: the existing loading-boundary and selection-gesture files passed (13 cases). The first build stopped at a type error identifying a third shared pending consumer, `DiscussionLayer.svelte`, outside the initial consumer search. Forwarded its loader's Reload signal too; rerunning the build before closure.
- Final automated receipts: `npm run build` passed, including Svelte application checks (zero errors/warnings), tool type checks, production compilation, and the Vercel adapter. `npm run verify:loading-bundles` passed for 35 roots across seven groups. The targeted command `npm run test:components -- tests/components/loading/loading-boundaries.test.ts tests/components/viewer/selection-gesture.test.ts` passed all 13 existing cases. Formatting passed for the four changed components.
- Source receipt: the pending root survives initial loading, failure, and in-flight Retry. Pending/loaded branches bind the same `element`, so the existing source-toolbar effect releases/rebinds the document owner. The installed Svelte binding cleanup checks that an old element still owns the value before clearing it; it cannot clear a replacement binding. Document capture still checks owner containment, and candidate token/snapshot validation, owner invalidation, anchor removal, Escape, outside dismissal, and loader stale-attempt fences remain intact. No changes were needed in the source-toolbar or document-selection controller.
- User acceptance still pending: with a failed selection-surface import, activate Retry by pointer and keyboard and confirm a recoverable retry restores the action for the current selection; confirm outside interactions and owner/snapshot replacement dismiss it. After a failed retry, confirm selection and deferred-menu recovery offer Reload page and reload only on activation. The existing cases cover native selection completion/mapping and loading/form retention, not this exact pending failure path. No browser checks, new tests, or measured-speed claims were made.
- Scope closeout: four components changed (`PendingInteraction`, `DeferredMenu`, `SelectionToolbar`, and the additional `DiscussionLayer` consumer), plus this plan and the review tracker. Later phases remain unimplemented. Caching, scheduling, saving, backend endpoints, and test coverage were not changed; the mandatory performance suite was not triggered.

### Revision for fresh-review weaknesses 1 and 2 — November 30, 2026

- Replaced blanket phase dependencies with separately reviewable steps and actual prerequisites. Split receipt/validation, retention/expiry, hints, source cancellation, one-shot acquisition, server transport, errors, backend helpers, quote policy, startup, and timeout backoff. Kept all 27 recommended findings; organization layers depend only on their relevant owner decisions.
- Selected conditional startup subscriptions and exact saved/template observation exports, with response facts, rejection owners, backend validation, and lifetimes. Metadata-only observations were rejected because they omit body-dependent failures witnessed by the current full reads; compact responses retain those server reads and reactive dependencies.
- Specified pre-auth full acquisition on known misses, compact observations plus one bounded lookup on possible hits, immediate fallback after misses/timeouts, and current-owner handoff for useful full or streamed content. Recorded unknown-scope behavior, exact SDK argument sharing, observation handoff without a gap, and the stale-hint/cold-load tradeoff. This is a design commitment, not a measured speed claim.
- Weakness 3's detailed verification mapping remains a separate refinement. Application implementation is still unauthorized; only this plan and the review tracker were edited. No application tests, builds, or browser checks ran, and no generated files changed.
- Closeout: validated all 27 recommended findings exactly once in the execution table, 22 matching step/checklist entries, six phase groups, acyclic prerequisites, current/proposed paths, local links, exclusions, startup decision-table coverage, and Markdown hygiene. The tracker retains its unchanged 14 Schedule / 13 Include / two Defer decisions and six withdrawals.

### Original consolidated planning

- Re-read the latest recommendations, deeper findings, repository instructions, package scripts, performance-check documentation, and the affected startup/retention boundaries.
- Established coverage and phase order for every recommended finding. No implementation or automated application checks have run.
- Drafted the detailed steps and acceptance criteria. Moved the backend helper split ahead of startup query changes so those changes use the final helper boundary. Included template expiry and fingerprint-only startup use in the existing fixes.
- Reviewing finding coverage, proposed/current file references, phase dependencies, testing constraints, and the separate status of code verification versus user-run speed acceptance.
- Closeout: all 27 recommended findings map exactly once to the work sequence. Two deferred observations and six withdrawn recommendations remain excluded. Checked 34 existing explicit path references, classified 11 proposed destinations, and validated local links, the protocol anchor, phase/checklist structure, whitespace, and the final newline. Planning is complete. No application code, tests, configuration, or generated files were edited, and no application tests, builds, or browser checks ran.
