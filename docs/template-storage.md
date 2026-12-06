# Template storage

Current architecture: [data model](data-model.md). Release mechanics: [production releases](deployment.md).

Each company owns a permanent template source in ordered chunks and compact live playbook
heads. Revision bodies are the sole business-content authority. Heads contain company,
revision/replay identity, stable render identity and packed structure, excluding wording.
Historical projections preserve original item IDs and timestamps after live deletion.

A template version stores the template source, ordered revision manifest, mutability, counts,
exact historical JSON/native read totals and company-monotonic authoring/structural
generations. A current pointer selects it. First contract capture permanently freezes
the version; later authoring creates a mutable successor. Deleting a contract does not
unfreeze captured history.

Every mutable body writer rechecks the company's current pointer and the owning
manifest's `mutable` state. Replacement also verifies exact item/revision ownership
and the next content revision. A stale `mutableVersionId` on a body grants no write
authority after capture. Captured-contract readers require a frozen manifest.
Manifest generations on `templateVersions` are the sole authoring/structural clock authority; `currentTemplate` is a pure `{ companyId, versionId }` pointer with no mirrored clocks.

Ordinary create/update/delete uses changed-content validation and exact deltas. Structural
changes additionally validate against certified compact source facts and heads. Ordinary
saving reads no template source prose, hydrates no unrelated template item bodies, and performs
no full-playbook compilation or snapshot serialization. Bulk acceptance
retains full audits. See [template authoring storage](template-authoring-storage.md) for the
private codec, admission reasoning, and read APIs.

`contracts.state` returns compact current metadata and the captured version ID.
`templates.current` returns only the current pointer's version ID.
`templates.preview` reactively reads the current version, including edits under the same ID.
`templates.frozenContent` rejects mutable versions and supplies contract snapshot caching;
`templates.content` remains a general authorized version read. The content shape is
`{blockCount,itemCount,blocks,items}`. Full reads resolve ordered revisions in
bounded batches; selected reads fetch only the chosen revision bodies. Every
resolved revision must match its version's company and original item identity.

## Template source integrity encoding

Template saving derives the permanent source fingerprint and `blocksJsonBytes` from one canonical UTF-8 JSON encoding. Field ordering is canonical; array/source order is preserved. DOCX preparation and atomic operator bootstrap set both values together; chunk writing owns native chunk count/read-byte accounting. Readers retain ownership, sequence, completeness, count, read-byte and fingerprint checks. Stored values and chunk layout are unchanged, with no additional schema/cache/reset consequence. JSON byte length remains separate from native document/transaction admission. Native boundary, concurrency and remote operator behavior require separate verification.

## Template source indexing

The in-memory `SourceIndex` contains source units/coordinates/containers/gaps, ordered blocks, block ordinals, numbering-item lookup and template source addresses. One `CompiledDocument` validates and owns the accepted template source; `DocumentDomain` retains it until template source content changes and shares its index with rendering/prewarming. Reference validation and range checks reuse those lookups. Composition derives separate active numbering and merge aliases only when paragraph structure changes, reusing indexed template source addresses otherwise. It stores template source-valid reference patterns and stable targets; editor display and effective export use composed numbering and merge aliases. Private certified validation facts persist only the source coordinates and numbering rules needed for authoring. Rendering still uses the full in-memory source index; compact facts do not supply display content.

## Browser persistence

An open editing session establishes fresh contract metadata and current access before admitting cached content. Speculative warming can reuse disposable cached metadata; it does not authorize opening or confirm edits. Shared frozen-version flights and object identity serve creation handoff, opening and warming. Live previews stay outside this cache; creation reads the captured frozen content before adopting its prepared document resource. Cancellation of one consumer preserves other consumers' shared read.

Confirmed namespace `dinu:v9` retains memory/disk 24-contract/24-version and combined 32 MiB bounds, optional-storage fallback, bounded deadlines, malformed repair and metadata-only updates. Confirmed IndexedDB format **17** ([runtime](../src/lib/contracts/snapshot-storage.ts)) deletes and recreates obsolete snapshot/metadata stores on upgrade. These caches are disposable; upgrades never clear the separate sessionStorage intent journal. Confirmed metadata updates retain immutable identity and metadata-only disk writes. Desktop Chrome/Edge and Safari are primary.

The tab-scoped draft journal uses `dinu:drafts:v7`, scoped to deployment, Clerk user, membership and contract. The [parser](../src/lib/contracts/draft-values.ts) and [writer](../src/lib/contracts/state/persistence.svelte.ts) write envelope **1** (`{ version: 1, baseStateRevision, selections, request, conflict }`). Recovery preserves exact submitted operation IDs and selections across reloads and surfaces conflicts when another editor advances `stateRevision`. Live buyer names stay outside journal state. Explicit contract, user or membership discard clears the current checkpoint; deletion prevents late transport outcomes from recreating it. Disposable confirmed-cache eviction never clears pending intent.

## Template read eligibility

Plan 2 F02–F10 implement the [read-transition contract](archive/work/contract-loading-combined-plan.md#f01-contract--required-end-state-november-29-2026), with ownership in [browser data ownership](local-first-architecture.md#read-transition-repair-contract). F14 closed the six original findings using final source evidence and passed FV01/FV02 existing runtime/performance and FV03 fresh types/build/loading receipts. The [repair review](archive/work/contract-loading-implementation-review.md#f14-repair-outcomes--november-30-2026) records the four direct failure-order/native gaps separately. Frozen storage, persistence namespaces and backend authorization retain their existing owners.

Exact source fingerprints and detail revisions permit reuse under matching current scope/source eligibility. Initial validated disk/stream bytes can serve a warm opening once independent live viewer/structure and render witnesses admit them. Forced source retry requires its own live or explicit empty semantic receipt and remains non-current while pending/failed, even with retained independent prose. Delivered rejection withdraws affected reuse immediately and remains latched through retry. Current authorized SDK cached values count as live delivery; persisted values have storage provenance.

Valid not-ready structure replaces the old ready projection and body ownership, while keeping a useful live readiness subscription. Explicit no-source settlement is known null identity, not unknown/absent identity. Dirty entries and submitted recovery remain bound to the original source; restoration requires that source and existing revision floors. Read retries neither replace immutable mutation operation IDs nor retry uncertain saves.

Source/structure first settlement each have 15-second acquisition budgets including disk/eviction. Losing source recovery uses the original budget; assistance expires separately through retirement, with matching live promotion preserving independent prose. Session retry captures exact required foreground bodies, revalidates unchanged content and preserves each dependent body’s original 15-second budget through queue/lookup/token replacement. The aggregate can take about 30 seconds. Optional preloads and the minimum 350 ms button hold supply no current/write eligibility.

Source publication checks the exact canonical accepted object, provenance/assistance receipt, source identity, actual generation, epoch and no source rejection. Detail acquisition checks actual generation, known source, no source/structure rejection and the captured exact head before dispatch and delivery. Detail publication uses the same scope guards plus captured generation, exact accepted structure/snapshot/item ID/head/revision, audience, publication epoch, no detail rejection and recent foreground demand at scheduling, queued dispatch and the native writer’s validity callback. These content fences allow a prior independently accepted exact write during local same-identity recovery; a pending candidate or held feedback creates no eligibility. Source data is hidden on an actual generation mismatch before configure.

Best-effort eviction cannot restore rejected eligibility or discard private intent. Native storage invokes the validity callback before acquiring/using its transaction and before insertion, and checks completion/hint publication; this is a logical fence, not proof that a row already committing cannot physically persist. Existing detail load-error classification is unchanged by the integration repair. Shared immutable leases and separate draft journals retain their own lifetimes.

FV01/FV02 discharged required caching/scheduling performance debt; FV03 passed fresh application/tool checks, production build and every declared loading root. One existing authoring fixture was maintained; no new tests, weaker assertions or browser checks were added. Exact receipt/aggregate/failure-order and native commit races remain unasserted where existing suites do not cover them. Actual loading speed remains unmeasured; FV04 user-run acceptance stays deferred.

## Capacity and lifecycle

Existing bounds remain: 4,000 rules, 4,096 template source blocks, 500,000 business JSON bytes
per rule, 8,000,000 historical JSON bytes and 1,024 selected concessions. Native limits
apply independently. One exact `revisionBytes` sum covers historical item JSON; source bytes,
item count and a fixed envelope derive the complete JSON size. Conservative native revision/head
bounds, exact source/fact chunk totals and parent metadata preserve read and result guards.
Late mutable markers commit with the changed version without changing the historical JSON contribution. All write groups retain native capacity and
rollback checks. Native boundaries and concurrency require an authorized deployment
rehearsal; details and reserves are in [the admission ledger](template-authoring-storage.md#physical-layout-and-admission-reasoning).

Pending DOCX conversion is separate from releasing the permanent company template.
A provider-confirmed setup booking admits optional upload. Successful parsing
atomically stores `company.setup.pendingTemplateSourceId`, immutable chunks, fingerprint,
original DOCX and attribution. Pending sources expire 90 days after upload;
identical retry reuse is query-only and never extends that deadline. Fifteen-minute `expirePending`
maintenance owns deadline discovery; uploads do not schedule redundant ninety-day jobs. Replacement first adopts the
new source, then drains the previous one. Matching-pointer checks protect a newer
upload from an older expiry job. Uploader departure and booking cancellation do
not delete this company-owned source.

Canonical paragraphs store title/heading/body roles independently of legal numbering.
Release keeps the roles assigned automatically during parsing, without a separate
review or override record. See [paragraph roles](document-formatting.md).
Internal `operator.releasePendingTemplate` checks the exact company/source/fingerprint,
current pending pointer, booking qualification, expiry and complete parse integrity.
It atomically changes the source to `active`, records `activatedAt`, establishes
company ownership, clears the pending pointer and saves the initial version through
the canonical writer. First-version validation is unconditional, so a failure rolls
back the entire release. Exact release replay returns the current version even if
the call was subsequently cancelled. Ordinary public activation is unavailable.
The current route reveals its normal editor reactively after release; instruction
and explanation saves then update the current template automatically. See the
[assisted setup operator runbook](assisted-template-setup.md).
Operator bootstrap uses the
same canonical writers and refuses changed/incomplete state; `operator.readSeed`
provides the live business projection and a `snapshot` projection for independent
reconciliation. Prepared DOCX uploads atomically certify source facts from the existing validated index; release reuses that certificate and publishes a ready first version. Seed bootstrap still commits a format-0 proof and schedules `authoringValidation.certify`, pending T05 max-size budget evidence. Certificate consolidation has not been authorized by that evidence. New items insert a revision and a complete required head once each; explicit head `createdAt` supplies stable transported creation time. Revisions have no head-ID backlink or replay fields. The first edit after capture inserts its final mutable version once. Frozen identity supplies exact source `blocksJsonBytes`, which participates in definition fingerprints and every server/browser/disk witness. I11 awaits R05/T05; native admission boundaries remain unverified.

Live rule/contract deletion retains referenced immutable history. Company deletion drains source/fact chunks, private certificates, rules, receipts, versions, revisions and retained originals through its bounded worker. Cleanup includes durable bounded child deletion and indexed pending-file expiry. All server producers register five-minute company/profile claims before adoption; commits consume them atomically, replay/failure cleanup discards only unadopted bytes, and adopted files have one owner. Company/account erasure drains its pending claims; company-owned template originals survive uploader departure. There is no storage-wide orphan sweep. Native failure/concurrency/storage behavior, including the store-to-registration crash window, remains unverified; I10 awaits R05/T05.

`contracts.save` checks multi-concession conflicts against compact `readValidationFacts` rather than reading full template source chunks (falling back to source blocks only if uncertified). Seller Word (`wordExports`) and HubSpot Quotes (`hubspotQuotePushes`) use a 2-step `prepare` → Node generation/storage → `commit` pipeline against the contract's frozen template and approved concessions, rechecking authorization, readiness, `templateVersionId`, `stateRevision`, and `title` (`expectedTitle`) on commit. Native file retirement, browser behavior and Word visuals require separate verification.

## Verification

See [performance checks](performance-checks.md) for automated guarantees. Native
resource boundaries, browser cache behavior and Word visual output require separate
verification.

## Static tables

Tables store plain strings, and composition returns them unchanged. Cell source keys,
live references and historical cell edits are unsupported. Target shape/populations must be classified from current factual inventory; historical reset evidence supplies no release clearance.

## Retired conversion tools

Retired contract conversion/recovery runners and their dated runbooks describe superseded models. The strict application has no permanent retained-contract translator. The current incompatible model requires a fresh database and matching frontend; see [deployment](deployment.md). Local implementation performs no conversion/reset/deployment.
Seed transport and the independent historical reconciliation oracle remain available; their own release procedures still apply.

Buyer current views compose directly from the contract's frozen `templateVersions` snapshot and `buyerLinks.currentView.concessions`. Public rendering receives frozen template blocks, applied Playbook overlays, and non-overlapped buyer explanations — never private Playbook guidance or pending review state.

Buyer rendering shows effective wording; dashboard redlines compare active concessions with the frozen template. The same composition (`composeExport`) drives DOCX generation and HubSpot Quotes HTML. Buyer downloads independently recheck live link/company access and `displayIdentity` before and after generation. Static tables are rendered and exported unchanged and cannot be editing targets.
