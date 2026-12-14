# Current data model

Reusable company setup is a **template**; a buyer-specific instance is a **contract**. Shared text/rendering machinery is a **document**. The authoritative table map is [schema.ts](../src/convex/schema.ts).

| Owner                 | Authority                                                                             | Lifetime                                                 |
| --------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Accounts              | Profiles, memberships and company ownership                                           | Person or company                                        |
| Template authoring    | Compact heads, immutable revision bodies, current manifest and certified source       | Company                                                  |
| Frozen templates      | Permanently frozen template manifests and referenced Playbook/source content          | Company, including after contract deletion               |
| Contracts             | `contracts` root with flat `concessions[]`, `review` state, and `quoteRequests`       | Contract                                                 |
| Browse and buyer view | Derived `contractDirectory` and auto-synced `buyerLinks.currentView`                  | Contract                                                 |
| Discussions           | Shared threads/messages with anchor footprints and durable `discussionCleanupJobs`    | Contract                                                 |
| Operations            | Unified `operationReceipts` for idempotent retry                                      | 24-hour TTL or company-lifetime template creation fences |
| Exports and quotes    | `wordExports` (short-lived DOCX bytes) and `hubspotQuotePushes` (30-day HTML + facts) | Byte TTL / company lifetime                              |
| Integrations          | Captured destinations, leases, dispatch and reconciliation                            | Each protocol's retention                                |
| Maintenance           | Bounded deletion, preparation and cleanup progress                                    | Until owned work completes                               |

The seller dashboard and buyer-link views both compose the contract directly from its frozen `templateVersions` snapshot and applied Playbook concessions (`contracts.concessions` on the dashboard, `buyerLinks.currentView.concessions` on the buyer link). There is no materialized contract document store or buyer change-proposal system.

## People and company access

`profiles` describe people and their authentication identity. `memberships` connect people to a company and own their Rep/Admin role. The indexed transactional join enforces at most one membership per profile. Ownership is independent: `companies.ownerProfileId` identifies the owner, who may choose the Rep role. Missing ownership supports operator recovery; a missing template source means setup is incomplete.

`profiles.deletedAt` and `companies.deletion` fence normal authenticated reads directly. Reversible pre-Clerk holds store execution ID, requested time and in-flight state on the company; confirmed erasure atomically creates a permanent company `deletionTombstones` fence and durable `cleanupJobs(kind: company)` worker and changes the company to cleaning. Completed cleanup deletes the job and retains the tombstone. Missing-profile authentication checks the issuer-qualified user tombstone. Auth derives the profile and its unique membership once; normal reads do not query separate deletion markers. Workspace read arguments omit membership IDs. Mutations keep expected membership IDs and reject a replaced workspace.

`accounts.viewer` projects identity, role, company, permissions, and setup/source identity. The source record supplies its fingerprint; companies retain only the source ID. SSR startup witnesses live in `src/convex/platform/startup.ts`: `platform.startup.homeBootstrap` combines the viewer projection with Home cards and setup progress for one SSR request; `platform.startup.savedBootstrap` / `platform.startup.savedContent` return authorized saved-document metadata, frozen version identity, and validated frozen content for hard loads; `platform.startup.templateBootstrap` / `platform.startup.templateContent` serve template SSR metadata and prose. Public APIs standardize on `status` discriminated union tags, `contractId`/`templateVersionId` argument names, normalized `id`/`createdAt` DTO fields, and uniform structured `apiError(code, message)` errors.

`memberships.setupCompletedAt` records the member's checklist completion on their membership. The strict schema has no buyer-link bar showing table or first-link showing marker.

`userPreferences`, uniquely keyed by `profileId`, owns the contract/buyer-link Help booleans and support widget choice. `accounts.uiPreferences` reads one private side record independently of the viewer query. Missing records use defaults; writes preserve unrelated choices and skip equal values. Leaving or deleting a company preserves personal preferences; account erasure removes them. Shared profiles and colleagues do not expose private choices. Seller buyer preview cannot write preferences; anonymous buyers keep per-link browser choices.

`profiles`, `memberships`, and `companies` own their respective update APIs. `avatars` owns authenticated `POST`/`OPTIONS /avatars/upload`, streaming/signature validation and private authorization/commit operations; clients cannot nominate storage IDs. Pending adoption, fresh access validation, avatar replacement and old-file deletion are atomic. `invitations` owns its pending/accepted/revoked/expired lifecycle and inline delivery summary; it has no `emailDeliveries` reference or per-row expiry timer. Token rotation and outcomes are generation-fenced. Fifteen-minute bounded maintenance materializes expiry and marks five-minute stuck sends failed; inbox and link reads expose expiry for the shared local boundary clock, and acceptance checks the deadline atomically. Team pagination restricts the company/status index to pending and expired rows before reading a page, excluding accepted/revoked history.

Home’s setup prompts guide both reps and admins to create a contract and then create a buyer link for their latest own contract. The “Create link” button uses the shared `BuyerLinkController` to create and copy the link directly from Home. `accounts.setupHints` uses `contractDirectory` company/creator and company/buyer-link-creator indexes for the latest own contract and active-link witnesses. Any link created by the member in the current company, or an existing link for their latest contract, satisfies this step. Link creation through any entry point advances setup even if copying fails; previewing alone does not. Clipboard successes and failures use the shared workspace feedback. Setup no longer needs a client copy-progress marker or acknowledgment mutation; `memberships.buyerLinkCopiedAt` is absent from the strict schema; no compatibility field or showing acknowledgement remains. Admins continue to integrations and inviting colleagues; integration read errors do not advance to invitations.

`companies.setup.pendingTemplateSourceId` identifies at most one company-owned pending
DOCX. Successful valid import adopts it atomically with `uploadedAt` and a 90-day
`expiresAt`; replacing it retires the previous pending source through bounded
cleanup. Uploader attribution does not make it personal data owned by that member.
Cancellation, rebooking and uploader departure retain it. Only internal
`operator.releasePendingTemplate`, scoped to company, exact source and expected
fingerprint, can release an ordinary upload into `companies.templateSourceId` and
the first canonical version. Until then, the editor and instructions stay gated.
The admin-only `templates.setup.status` returns booking/intake/upload/waiting/released
with shared booking progress, a private receipt and bounded pending metadata;
reps receive no pending metadata. See the
[operator runbook](assisted-template-setup.md).

`companies.setup.setupIntake` stores assisted setup answers alongside the pending
source pointer. Company deletion removes this side record after booking cleanup.
The obsolete setup appointment pointer has been removed.

`csmBookings` combines setup/support creation and current provider facts. Setup
admission is company-scoped; support is profile-scoped. It stores company/profile
references, immutable operation ID, optional Cal UID, start/end/timezone,
`submitting | scheduled | completed | cancelled | failed` status, optional error,
local sync/revision timestamps, exclusive `sendClaimedAt` and provider update time.
No attendee name/email or replacement chain is persisted. Exact replay never
repeats POST; ambiguous creation remains blocked while bounded GET-only recovery
cannot establish an outcome. Shared setup progress is company-visible, while
receipts remain profile/company-private. A confirmed setup row qualifies intake,
upload and release even after its scheduled completion; support never qualifies
setup. Indexed reads tolerate externally restored bookings during a retry and
prefer confirmed facts. Account cleanup transfers surviving setup ownership to
the live company owner; company cleanup erases booking rows.

`calAvailabilityCache` is a singleton UTC calendar scoped to the configured event
and organizer. It stores native Google Meet configuration, at most 6,000 slots,
config/slot freshness, refresh generation, lease timestamp and queued invalidation.
Configuration precedes slots; lease generations reject late commits. Booking
changes prune occupied slots and coalesce refresh in the same transaction.
Queries have no provider calls or wall-clock reads; client clocks filter elapsed
starts. Old CSM attempt/appointment/evidence/preparation/erasure tables and their
maintenance APIs have been removed under the fresh-database redesign assumption.
See [CSM booking](delegation.md) for the current contract and its acceptance limits.

## Templates and historical content

```mermaid
flowchart LR
    Company -->|authors| Heads[Live playbook items]
    Company -->|currentTemplate pointer| Version[Template version]
    Contract[Saved contract] -->|captures and freezes| Version
    Version --> Source[Template source and ordered chunks]
    Version --> Revisions[Historical item revisions]
    Contract --> Applications[Selected applications and approvals]
```

Each company owns an active template source and live playbook items. Source blocks are ordered, bounded child documents. Template item business validators live in `src/lib/playbook/validators.ts`; shared content normalization/equality lives in `content.ts`. UI field labels do not define persistence. `TemplateItem` is a union discriminated by required `audience`: `RepInstruction` has `audience: 'rep'`, ordinary instructions, canonical `approvalPolicy` and concessions; `BuyerExplanation` has `audience: 'buyer'`, a text trigger and explanation. Drafts, save payloads, immutable revision bodies, snapshots and decoded structures retain that explicit audience. Rep approval guidance edits policy directly, preserving exact nonblank text; clearing or whitespace-only text means `kind: 'none'`. The four ordinary instruction fields store only nonblank strings; blank or whitespace-only entries are omitted on normalization and rejected by validation.

Source and resolved tables share one `rows: string[][]` shape. Cells have no source coordinates, references, annotations or concession changes. Composition returns each immutable table unchanged. Pagination prepares one plain display token per cell, and Word export consumes the strings. Selections cannot target cells or cross any table, including an empty table.

A live head stores company/revision/replay identity, explicit `createdAt`, stable render identity and packed
structure. Its required `currentRevisionId` points to a revision inserted first; no placeholder head is written.
`playbookItemRevisions.body` is the sole instruction/explanation/replacement-content authority.
Revisions retain original creation time, content revision and mutable ownership, without a head-ID backlink or replay fields.
Historical item IDs come from the ordered version manifest, and transported creation time comes from explicit `createdAt`. Original item IDs remain
meaningful after deletion. `templateSourceCertificates` and `templateSourceValidationChunks` contain
private certified coordinate/numbering facts without source prose. See
[template authoring storage](template-authoring-storage.md) for read contracts and conversion.

`templateVersions` contain the template source and ordered item/revision references. `currentTemplate` is one pointer per company. A version is `mutable` while no contract has captured it. Contract creation atomically changes it to `frozen`; later authoring creates another version. Deleting the capturing contract never makes a version mutable again. Mutable revision slots are preallocated and updated in place until frozen; frozen revisions retain their captured content. Authoring save watermarks remain in memory rather than browser storage.

Template saving commits one exact `revisionBytes` sum of historical item UTF-8 JSON contributions and company-monotonic authoring
and structural generations with head/revision/receipt/manifest/pointer changes. Ordinary
saves serialize only the changed historical body. Structural changes validate affected
relations against certified compact facts and heads; prose edits need only metadata and
the changed body. Initial/bulk acceptance and conversion perform complete audits.
`currentStructure` serves live annotations; bounded `batchContent` hydrates exact selected item revisions in one authenticated read. Source prose is keyed by fingerprint, and browser detail payloads by item/revision/audience. Native admission
and rollback checks remain independent of business JSON limits. Source bytes, item count and the fixed envelope derive the complete snapshot JSON bound; conservative native revision/head bounds replace separate native delta counters. Frozen identity carries exact `blocksJsonBytes` for certified source intake and disk accounting. Prepared DOCX sources eagerly certify facts using the already-validated index.

## Contracts, concessions, and review

```mermaid
flowchart LR
    Template[Frozen template and Playbook] --> Root[contracts root]
    Root --> Directory[contractDirectory projection]
    Root --> Link[buyerLinks.currentView auto-sync]
    Root --> Discussions[discussionThreads & discussionMessages]
    Root --> Exports[wordExports & hubspotQuotePushes]
```

`contracts` is the single authoritative contract root: company/creator, frozen `templateVersionId`, `title`/`buyer`, optional `hubspot` destination/availability, `stateRevision` (starting at `0`, advancing on concession and review changes), `metadataRevision` (starting at `0`, monotonically incremented on every root or HubSpot association patch for client cache freshness ordering), monotonic `savedAt`, `lastOperation`, flat `concessions[]` (`{ itemId, optionId, status: 'approved' | 'pending' | 'rejected', reviewedBy?, reviewedAt? }`), `review` (`{ generation, request?, completion? }`), and optional `quoteRequests` ordering/latest metadata. Contract creation freezes a mutable template version and writes the root, `operationReceipts` entry, and directory row in one transaction with zero template-content reads.

`contracts.save` validates optimistic concurrency (`expectedStateRevision`), checks `operationReceipts` for exact replay, returns a zero-read/zero-write no-op when selections match existing concessions, hydrates only selected Playbook items (plus removed items only if an active review exists), checks selection conflicts against compact certified `ValidationSourceFacts` (`readValidationFacts`, falling back to source blocks only if uncertified) when two or more selected concessions exist, auto-approves options with `approvalPolicy.kind === 'none'` or selections made by company admins, records HubSpot `'applied'` activity for newly chosen options, updates `contracts` + `contractDirectory`, and auto-syncs `buyerLinks.currentView` whenever zero pending and zero rejected concessions remain.

`approvals.request`, `approvals.decide`, and `approvals.complete` own Playbook approval workflows directly on `contracts.concessions` and `contracts.review`. Admins approve or decline pending concessions from the left margin (`ReviewTags`). When a decision revokes a previously approved concession (`approved → rejected`), `retractBuyerLinkConcession` immediately pulls that concession back from any live `buyerLinks.currentView` (invalidating overlapping comments) while holding pending edits; when a decision leaves zero pending and zero rejected concessions, `syncBuyerLink` automatically updates `buyerLinks.currentView` and removes overlapped comments. Confirming review completion (`approvals.complete` guarded by `expectedDecidedAt`, returning `{ status: 'skipped' }` if stale) queues the Loops decision notification with the triggering reviewer in CC.

`contractDirectory` is a maintained derived listing/search/provider projection with title, frozen `templateVersionId`, contract author, active buyer-link publisher/token, saved/created ordering, association summary, and `hasUnreadComment`. Cards can start immutable loading alongside metadata. `contracts.home` is a plain live workspace query; `contracts.batchState` bounds warming reads. The company/publisher index bounds active-link presence and first-link checks to one or two directory rows. The buyer pointer materializes refresh eligibility so public manual-contract reads need no association lookup. `buyerLinks.currentView` stores `{ templateVersionId, title, buyerName, concessions, contentRevision, displayIdentity }` (where `displayIdentity` hashes `[templateVersionId, title, sortedConcessions]`) and updates automatically on contract save, approval decision, rename, or HubSpot buyer-name refresh; logical contract deletion sets `currentView: null` synchronously.

Optional `contracts.hubspot` owns the CRM destination and recorded availability; `contractBuyerRefreshes` separately owns destination-bound buyer-name freshness. Buyer names stay outside saved intent and confirmed caches.

## Targets, rendering, and lifecycle owners

A playbook trigger/change has a `target`, which can be text or a structural boundary. A text target contains an actual source `range`. Document annotations and review tags follow that distinction. `TemplateContent` means captured business/source content; `RenderSnapshot` means composed page output.

`AppSession` (`AppSessionProvider` in `(app)/+layout.svelte`) owns Clerk readiness, lazy `ConvexConnection`, live `accounts.viewer` (`LiveQuery`), `AccountPreparation`, `AccountLifecycle`, layout hints, and conditional pre-auth startup reads. `WorkspaceProvider` / `WorkspaceStore` owns the lightweight Frame-0 shell and dynamically imports `TenantWorkspace` (`createTenantWorkspace`), which owns `ContractStore` (per-contract `ContractSession` lifetimes across routes), `PlaybookStore`, `ImmutableContentStore`, storage adapters, `DocumentResources`, HubSpot deals/status, and setup state. `ContractPersistence` owns confirmed state, local intent, recovery, and one outstanding save. Its resolution is current, conflicted, failed, or deleted; transport pause and editing freeze are independent controls. `ContractReviewController` owns request/decision/completion retries and subscription reconciliation; the view owns focus and presentation. See [invariants](invariants.md) for load-bearing cross-boundary contracts.

`savePending()` initiates contract saving and waits. Authoring `waitForSubmittedOperation()` waits without submitting an unsaved draft. The account boundary calls each editor's `prepareToLeave()` contract and checks whether work is clean. `useConfirmedState()` adopts subscribed state after resolving an outstanding operation; it does not issue a fresh read.

Readiness signals describe different facts: `hostReady`, current primary presentation (`pending | success | error`) and its paint ticket, account `workspaceAdmitted`, contract-editor `accessAvailable`, and viewer `layoutPrepared`, `pagesVisible`, and `interactionEnabled`.

The shell owns the membership-scoped optimistic setup-booked fact. Current
route/query, template source phase, local primary replacement/retry and connection
identity govern first/new optional CSM initialization after content paints.
Already initialized support persists across routes. Its deferred feature owns a
single frozen modal request; the request-only body owns a bounded attribution
subscription and native calendar. Provider requests begin only inside the opened
modal. Closing disposes visible reads; accepted backend work continues. A live
receipt query owns booking state, and confirmed creation/recovery writes permanent
setup completion. See [CSM calls](delegation.md).

## Integration catalog

`src/lib/integrations/catalog.ts` owns the shared informational integration catalog in application code. `/integrations` and detail pages read it synchronously, with an admin presentation gate. Array membership and order control display; content kind controls detail availability. Copy and logos ship with the website, independently of Convex and optional company template/instructions seeding. See [integration catalog](integrations.md) for content maintenance and the transition from the former stored catalog.

## Email, caches, and maintenance

`hubspotConnections` owns each immutable installation identity, company/portal association and optional `quotes` settings (`enabled`, `epoch`, `installedAt`, `installerId`). `companies.hubspot` retains the lifecycle version and optional removal ID across uninstall; successful OAuth commits and uninstall both advance the version. `hubspotCredentials`, uniquely indexed by connection, owns token generation, access/refresh tokens, expiry, and refresh claims. Internal provider reads attach credentials explicitly; ordinary connection projections do not subscribe to token rotation or expose secrets. Connection removal and company cleanup delete the credential side record.

`contracts.hubspot` owns the current deal association; its company/connection/deal index enforces current ownership transactionally. `contractDirectory` retains its separate compact projection. `contractBuyerRefreshes` stores only contract ID, connection lifecycle version, deal generation, attempt, lease/due times and suppression; destinations/capabilities come from the authorized live root/connection. Erasure clears refresh state before deleting its root.

`hubspotRemovals` combines local cleanup, provider outcome and account locking. Company erasure clears tenant/connection/actor references in place, preventing any new DELETE while preserving already-dispatched uncertainty and late results. Known settled detached evidence is deleted; unknown outcomes retain the account lock until explicit operator reconciliation. One due-time index and bounded recovery loop serve both lifetimes.

`hubspotEvents` owns private-upload hold deadlines and remote File IDs as well as timeline delivery. Current unavailable deals live on the root/projection; a historical event can retain its own `linkUnavailable` fact without a link-block table. Quote/recipient work and event/provider-removal work use separate three-slot pools with action retries disabled. Single-item events and Quotes enqueue directly; bulk concession saves insert all events and schedule at most one pump. Work-ID-fenced completion callbacks own delayed continuation and terminal ownership release. Waiting work has no running lease; recovery reclaims only started work after its lease/request reserve. Quote diagnostic expiry uses exact-row deadline jobs after conclusive transitions, without a diagnostic index/scan.

`operationReceipts` unifies contract, approval, buyer-link, discussion, HubSpot and template-item creation identities. All rows share `{ companyId, contractId?, key, inputs, result }` and authenticated actor/action keys. Ordinary receipts also have `expiresAt` (24 hours); template creation rows instead have `templateItem: { renderKey }` and retain the created item ID in `result` for company lifetime. Their actor key and company/render-key index prevent late or cross-actor retries from recreating deleted rules. Template authoring uses the shared `validateOperationId`; its existing last-operation/current-revision replay behavior remains intact.

Daily `operationReceipts.pruneExpired` drains `by_expiresAt` with a fixed cutoff and shared transaction budget, excluding absent expiries from the index range. Individual contract deletion preserves receipts because creation, HubSpot deal and Quote operations check them before existence; save, approval, buyer-link and discussion operations check existence first. Company erasure removes both receipt variants. Template bootstrap/intake/release probe only the indexed template-creation subset, so unrelated operations do not masquerade as existing template data. `playbookItemCreationReceipts` and its separate scoped-operation helper are gone.

`exports/contracts` (`wordExports` table) owns 2-step seller Word download: `prepare` validates access/readiness and returns template blocks + applied overlays (or an existing committed valid download URL), the V8 `exports/word:generate` action renders `.docx` bytes directly via OOXML + `fflate` and stores them in Convex `_storage`, and `commit` rechecks `templateVersionId`, `stateRevision`, `title`, and the captured destination, records the `wordExports` row, HubSpot download activity + 30-day `hubspotEvents.attachmentUntil` hold (when linked), and returns `{ url, filename }`. Unlinked downloads expire after 1 hour plus a 15-minute physical read grace; linked downloads release their hold once HubSpot confirms the private File upload. Buyer downloads generate the `.docx` directly in the browser from the displayed contract state.

`hubspot/quotes` (`hubspotQuotePushes` table) owns 2-step Quote push: `prepare` returns template blocks + applied overlays (or an existing committed receipt), the Node action renders HTML via `composeExport` + `exportHtml`, stores private HTML bytes in `_storage`, and `commit` rechecks `templateVersionId`, `stateRevision`, `title`, readiness, and destination, records/deduplicates the canonical push row and updates `contracts.quoteRequests`. Interactive-pool delivery verifies the created quote with `equivalentTerms`, supports operator recovery (`attach`, `resolve`, `replaceArchived`), and expires private HTML after 30 days while retaining canonical fences for company lifetime. See [retention](retention.md) and [HubSpot](hubspot.md).

`emailDeliveries` owns contract-only approval-request and completed-review decision dispatch/outcome/retry/disposal. A dedicated four-worker `emailPool` disables action retries; `claimForDispatch` combines current eligibility and the dispatch barrier, and `complete` fences results by work ID, execution token and attempt. Named events carry inline summary counts. Quota reservations defer the same attempt via Workpool `runAfter`, without sleeping or reserving twice. Indexed due rows and native pool status drive bounded recovery; no per-row +60-second recovery timers remain. An unconfirmed dispatch becomes uncertain and never authorizes automatic replay. Approval retry eligibility still materializes at its ten-minute deadline; provably failed decision retries stop after three attempts. Invitations send inline in V8 with five workers and hash-only storage, separate from this pool. See [email delivery](email-delivery.md).

## Browser data ownership

Convex owns current identity/access, mutable workspace state, search, and write acceptance. Live workspace queries and a four-entry visited-contract subscription LRU retain current state across navigation. SDK `getCurrentValue()` hydration makes warm reads synchronous. SSR seeds remain user/session/transport fenced. Local persistence serves immutable content, provisional presentation, and unsaved intent; it grants no authority. See [architecture](local-first-architecture.md) for ownership and [checks](performance-checks.md) for automated guarantees and manual limits.

| Browser data                                            | Scope and bound                                                                    | Current use                                                                                                                                            |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dinu:v10` / IndexedDB schema 21                        | Deployment/profile/membership with owning user; 24 sources + 24 definitions / 32 MiB | Frozen template source prose and exact version definitions keyed by fingerprint/version; no mutable metadata or save writes; no content TTL            |
| `dinu:workspace-read:v3` / IndexedDB schema 10          | Deployment/profile/membership/company with owning user                             | Source prose by fingerprint: 16 MiB; exact item/revision/audience details: eight entries / 4 MiB; seven-day read age                                   |
| `dinu:buyer-content:v2` / IndexedDB schema 3            | Token-free deployment scope; 24 sources + 24 buyer definitions / 32 MiB            | Buyer source prose and explanation-only definitions; seven-day original-write age                                                                      |
| `dinu_layout_v1` cookie                                 | Deployment/user/session; bounded cookie (no localStorage mirror)                   | Frame-0 nav/setup layout hints (`role`, `templateReady`, `setupIncomplete`) — zero auth authority                                                      |
| `dinu_content_v1` cookie + content-free local manifests | Up to 3 scope groups / 24 records (3,000 encoded bytes)                            | Advisory SSR prose-omission and cold-open manifest hints                                                                                               |
| `dinu:drafts:v7` / sessionStorage envelope 1            | Deployment/user/membership/contract in the current tab                             | Unsaved selections, immutable pending request, and conflict recovery                                                                                   |

Home and Team use workspace-owned live queries; neither persists directory pages. Authoring structure/setup stay live after first use, while source and detail reads are cancellable, coalesced, and immutable. Disk upgrades remove obsolete mutable stores. Optional IndexedDB/Web Lock failures have bounded recovery and leave memory/live reads usable.

Scoped registry retirement removes disposable databases on confirmed ownership departure. Draft journals are separate: cache eviction and ordinary navigation retain them; accepted saves, explicit discard, and confirmed logout/departure/deletion retire the relevant owner. Deferred callbacks are fenced against replacement owners. Failed/cancelled exit and transient same-session interruption preserve intent. Physical native multi-tab cleanup and storage-failure erasure remain manual acceptance checks.

## Server-owned files

`pendingUploads` replaces `fileSweeps` one-for-one (37 schema tables remain). Each short-lived claim stores `{ fileId, expiresAt, owner }`; `owner` is a company or profile discriminator. `by_fileId` fences adoption/discard, `by_expiresAt` serves fixed-cutoff expiry, and company/profile owner indexes serve bounded erasure. All four server producers use the shared store/register helper; there are no client-generated storage upload URLs or five-family reverse file lookups/indexes.

A commit checks the live actor/target and unexpired matching pending owner, then consumes the claim atomically with the domain reference. Files have one adopted owner. Replay consumes/deletes only redundant unadopted bytes; failure disposal does nothing after adoption. Owner expiry/deletion removes the reference and its exclusive blob together. Five-minute pending claims are distinct from already-adopted pending template sources retained ninety days. Company erasure drains company claims; account erasure drains personal claims without destroying company uploads on uploader departure. Fifteen-minute ephemeral maintenance owns expiry with complete 25-row/1 MiB pages and zero-delay continuation; four crons remain.

Storage creation and registration are separate operations. Registration failures get best-effort direct deletion before the ID reaches an adopter, but the registry cannot recover an abrupt stop between those operations. Bounded allowlisted CORS (`httpCors.ts`) protects `/template-setup/upload` and `/avatars/upload`.

## Backend maintenance

`cleanupJobs(kind: contract)` uses one shared contract-tree drainer that cancels and drains discussion cleanup jobs before their messages, threads and counter; it drains deleted contract rows in bounded phases (`deliveries`, `buyerLinks`, `buyerActivity`, `discussions`, `exports`, `hubspotQuotes`), preserving `operationReceipts` and in-flight HubSpot upload rows. Company deletion drains in-flight contract jobs before live roots, replaces each live root with its child job atomically, and removes all remaining tenant/provider/history owners, receipts and stored files across bounded shared-budget phases. Deep contract leaves retain authorization IDs but drop redundant company indexes; exports, events and quote pushes keep their company indexes. Account jobs preserve unresolved owner anchors and store their company-indexed recovery hold on the permanent user tombstone.

HubSpot completion callbacks enqueue continuations at stored retry times, fenced by work ID and execution/claim; uninstall retains its due-fenced continuation jobs. CSM keeps its generation/revision-fenced refresh expiry and booking completion jobs. A ten-minute indexed `recovery.sweep` probes the remaining HubSpot removal, quote and event families and schedules only nonempty families. Delivery and quote pumps share a 20-row cap across active statuses; quote payload expiry has a 25-row cap, and diagnostic expiry checks one exact row. Native pagination lives in separate internal page queries so each execution paginates only once. Continuations require remaining work or a future active lease.

Rate-limiter refill state has no app-level owner tables or expiry/reset pass. HubSpot Journal polling and its two tables have been removed; rejected OAuth refresh requires Reconnect. Four crons coordinate ten-minute indexed recovery, fifteen-minute ephemeral maintenance, daily receipt/activity maintenance at 03:00 UTC, and daily Clerk reconciliation at 05:00 UTC. Bounded family continuations run independently; stale pre-Clerk holds also receive targeted recovery checks with 25-second HTTP abort deadlines. The strict schema requires a fresh database before release; implementation performs no reset or deployment.

The canonical seed has 112 blocks, three static tables, 55 items, 21 concessions and 29 changes.

## Buyer links and shared discussions

Each contract retains at most one permanent 13-character, case-sensitive ASCII base62 buyer code (~77.4 bits of entropy) at `/<code>`. First link creation requires zero pending and zero rejected concessions. Once created, `buyerLinks.currentView` auto-syncs whenever approved concessions, title, or buyer name change (leaving 0 pending & 0 rejected). Public queries split immutable template reads (`buyerLinks.templateContent`: frozen blocks and raw buyer explanations, filtered client-side against active concessions) from small reactive state (`buyerLinks.currentState`: approved applied overlays, availability/header/refresh eligibility, and `currentView` metadata) — never private Playbook guidance or pending review state. Buyer Word downloads re-verify `displayIdentity` before and after generation.

One `discussions.list` subscription returns the newest 200 threads and 2,000 messages with a deduplicated author projection; create/reply admission enforces the same ceilings. A contract-scoped `contractCounters` sidecar tracks stored discussion rows and bytes, enforcing a 4 MiB discussion document budget on creation and edits. Messages awaiting asynchronous thread cleanup retain capacity until deletion; contract/company erasure removes the counter. Older replies reveal locally, and acknowledgement reads/patches are batched. Shared discussions (`discussionThreads`, `discussionMessages`) live on the buyer link and support comments anchored to either base template text (`kind: 'source'`) or applied Playbook replacement text (`kind: 'concession'`), storing a compact anchor + `footprint` (`{ templateStart?, templateEnd?, blockSpan?: { start, end }, blockKeys, concessions: { itemId, concessionId }[] }`, where `blockSpan` records 3-slot block ordinals — `3*k` source, `3*k + 1` split, `3*k + 2` boundary — so boundary insertions, paragraph splits, and removed blocks inside multi-paragraph selections are detected alongside source text ranges and concession dependencies). Server ingress derives anonymous authorship from an HttpOnly browser cookie; authenticated teammates post via `api.discussions.discussions.write`. When an approved concession change in `syncBuyerLink` or `retractBuyerLinkConcession` overlaps a thread's footprint, `deleteAffectedComments` hard-deletes affected threads and recomputes `contractDirectory.hasUnreadComment`; unaffected comments survive cross-reference and clause-number renumbering. Messages track `unreadByTeam` and clear on authenticated teammate view (500 ms focused unobscured visibility).

`discussionCleanupJobs` owns invalidation progress independently of scheduler success. With sufficient transaction headroom, at most four eligible threads are inspected and affected rows/messages drain inline. Larger or budget-limited invalidations persist criterion chunks, the maximum original content revision, a native cursor and pending deleted-thread IDs. Criterion chunks preserve the union of all footprint predicates, target 256 KiB and at most 4,096 entries per array, and reserve storage for later job progress. Oversized single criteria reject the originating transaction rather than admitting a job that cannot advance. Only standalone workers paginate: they evaluate every row of a four-thread/native-byte-limited page before advancing its cursor, then drain messages with the shared budget. Newer-revision comments are outside the scan. Pending messages retain capacity until accounted deletion; zero counters retain visitor numbering.

Jobs use generation-fenced scheduled continuations and indexed due-time discovery from the ten-minute recovery sweep. Recovery paginates with a fixed cutoff, preserves active native scheduled work and reschedules failed/missing work. Scheduler arguments carry IDs/generations rather than change sets. Contract/company erasure cancels job scheduling and drains job rows before discussion children/counters; stale workers see missing jobs. Discussion cleanup writes no contract root and changes only the directory's unread flag when necessary. The shared deletion/maintenance spine retains this protocol, including native/generation ownership and job-before-counter erasure.

## Buyer-link activity

Activity is recorded automatically for visible buyer openings and clause actions.
Clause events and summaries live in Convex; a single server-owned `HttpOnly` cookie
(`dinu_buyer`) backs both activity and discussion identities via independent
contract-scoped SHA-256 hashes in Convex. There are no consent controls.
See [cookies and activity](cookies-and-activity.md) for current policy and limits.

`buyerActivityOpenings` records explicit page openings, distinct clause counts,
server recording times and a 30-day expiry. `buyerActivityReceipts` rejects
changed payloads under reused event IDs and witnesses distinct clause membership
through its opening/item index. New events on an already witnessed clause retain
their own replay receipts without increasing the distinct count. All updates commit
atomically. The strict model has no historical `buyerActivityClauses` or optional receipt `acceptedAt`. Required opening `acceptedAt` remains. `contractCounters.nextVisitorNumber` supplies
contract-local visitor numbers without reusing numbers after history expires or the last discussion is removed. Discussion counts and byte usage are patched independently of this sequence, retained at zero, and erased only during contract/company cleanup.
Activity groups openings into visits using the same contract/derived `visitorKey` or verified same-company profile, with a 30-minute inactivity boundary. Idle time and clause actions cannot manufacture a return. Openings preserve required server `acceptedAt`, optional verified profile and normalized first-opening city; public bodies cannot supply either identity or city. Public intake retains secret/origin/body validation
and visitor/link/company limits; discussions have separate actor/company budgets.

Seller `recent` is an authorized live query returning summaries for the latest ten visits, with 30-day `expiresAt` values. Clients filter expiry with their display clock; the query never reads wall-clock time. Indexed bounded daily cleanup physically expires activity. Contract/company deletion removes summaries, children and counters; account deletion selectively drains profile-linked openings and receipt children. Current quotas remain `activityVisitor`, `activityLink`, `activityCompany`, `discussionActor`, and `discussionCompany`. Only the rate-limiter component owns their refill state; app-level quota owner tables, reset-on-delete and the daily reset cron are absent. Link/company limits retain four/eight shards without shared app owner writes.

The former raw activity tables, historical clause membership, old quota names, raw cleanup phases, and projection callback are absent. This model has no preservation converter or backwards-compatible release path; see [deployment](deployment.md) for the fresh-database prerequisite.
