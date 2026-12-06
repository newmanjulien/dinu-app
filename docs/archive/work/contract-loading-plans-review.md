# Review of the two contract loading plans

Created: November 27, 2026.  
Status: review and recommendations only; no implementation authorized by this review.

Sources:

- [Early contract cards plan](early-contracts-cards-plan.md)
- [Contract loading speed plan](contract-loading-speed-plan.md)
- Selected current application files, inspected read-only.

The working tree already contains substantial changes. These observations concern the files as inspected, not an assumed clean checkout or the historical build used to write either plan. I have created this review document only. I have not edited code, changed either source plan, run tests, rebuilt the app, or checked it in a browser.

## Current judgment

The plans address successive parts of the same journey:

1. `/contracts`: show useful cards before browser authentication finishes.
2. Opening a card, template, or buyer link: acquire the correct document and reveal its first usable pages sooner.
3. Subsequent navigation and edits: preserve mounted pages and reuse appropriate data and geometry.

Use the early-cards plan as the foundation for workspace presentation and startup ownership. Apply the loading-speed plan to data acquisition, document rendering, persistence, and retained navigation. Shared infrastructure should be designed once.

I agree with the overall direction of both plans. I disagree with several specific proposals and guarantees as written. The early-cards plan has ownership gaps that should be resolved before it is treated as implementation-ready. The loading-speed plan is a strong roadmap, but several experimental optimizations are presented as settled, low-risk wins.

## What I learned from the current code

### Startup data is already available through a useful server path

- [`contracts/+page.server.ts`](<../../../src/routes/(workspace)/contracts/+page.server.ts>) returns an unawaited startup promise with a five-second deadline. This protects initial HTML delivery from the bootstrap fetch.
- [`accounts.homeBootstrap`](../../../src/convex/accounts/accounts.ts) reads viewer, 24 cards, and setup progress together. Keeping that coherent initial snapshot is valuable: it avoids inventing another setup-versus-cards race.
- [`StartupDataProvider`](../../../src/lib/data/components/StartupDataProvider.svelte) currently requires browser Clerk identity and a matching transport generation.
- [`AccountGate`](../../../src/lib/auth/components/AccountGate.svelte) already permits a startup viewer fallback, but only after Convex authentication. Supplying a viewer for another route can remove a viewer-read wait after authentication; it does not itself remove Clerk or WebSocket authentication.

### Moving the cards changes more than where they render

- [`RequireAccount`](../../../src/lib/auth/components/RequireAccount.svelte) currently supplies both rejection hiding and session-error/blocking inertness around its descendants.
- [`Workspace`](../../../src/lib/workspace/components/Workspace.svelte) owns document resources, runtime context, and deletion/admission behavior.
- [`WorkspaceShell`](../../../src/lib/workspace/components/WorkspaceShell.svelte) owns the presentation tracker that determines whether the primary surface has painted and optional work may start.
- [`visible-contracts`](../../../src/lib/contracts/state/visible-contracts.svelte.ts) obtains document resources through context. Moving its caller into a sibling tree requires an explicit dependency path.
- `StartupDataProvider` is above `AccountSession` in the root tree, while [`AccountSession`](../../../src/lib/auth/components/AccountSession.svelte) creates account context. The provider cannot observe that descendant context through an ordinary `getContext` call.

These are concrete integration gaps in the early-cards design. A live bridge containing only a client and assorted workspace services does not automatically preserve the existing admission and paint guarantees.

### Some baseline claims need updating

- [`SessionScope`](../../../src/lib/auth/components/SessionScope.svelte) already extracts the saved route's startup version identity, and [`startup-route-reads`](../../../src/lib/data/startup/route-reads.ts) already pre-registers `templates.frozenContent` when it has that identity. The saved-document waterfall is therefore less serial than parts of the loading-speed plan suggest.
- The current route read is `contracts.state`; references to `contracts.getState` are stale.
- Home already warms the first ranked visible card's immutable template version. It does not normally prepare that card's complete document unless it is promoted, searched for, or unread. Broadening document preparation is still useful, but should build on the existing prose warming.
- The plans quote different bundle baselines. Raw static import closure size is useful evidence about dependencies, but is not a measurement of compressed network transfer, hydration time, or production latency.

### The current geometry cache keys contain prose

[`prepare.ts`](../../../src/lib/document/pagination/prepare.ts) builds `geometryFingerprint` using `JSON.stringify`, and its token geometry includes `token.value`. That fingerprint is a content-bearing string, not an opaque hash.

The current cache normalizes its values to geometry fields. Persisting those values under the current keys would nevertheless persist document wording in the keys. A geometry-only persistent cache needs a real opaque digest at its persistence boundary.

### Audience switching currently relies on separate ownership

[`TemplateWorkspace`](../../../src/lib/templates/components/TemplateWorkspace.svelte) captures audience, copy, authoring session, and resource choice during initialization. [`TemplateEditorHost`](../../../src/lib/workspace/components/TemplateEditorHost.svelte)'s alternate-audience warm lease retains authoring reads.

Sharing one document viewer is a good destination. Removing the keyed component alone would leave captured audience state wrong. Deleting the warm lease indiscriminately could also remove useful annotation/instruction prefetching, even after duplicate document preparation is gone.

## Early-cards plan: strengths

1. **It targets a visible bottleneck directly.** Authenticated server data should not wait for unrelated browser SDK initialization merely to assist read-only card display.
2. **It treats continuity as part of performance.** Preserving the real search input, keyed cards, setup placement, and header is more useful than shaving milliseconds while replacing their DOM.
3. **Its permission boundary is appropriately narrow.** Early cards can display and navigate; mutations, initialization, and other workspace routes retain live admission.
4. **Its card-specific changes are well motivated.** Removing the temporary card renderer, using CSS for the initial grid cap, reserving action geometry, and mounting activity panels on demand address concrete sources of churn.
5. **It has a useful failure-state model.** Session mismatch, auth failure, deletion, onboarding, and route transitions are considered explicitly.

## Early-cards plan: weaknesses and changes I recommend

### 1. Finish the shared ownership design

The persistent frame needs access to the shared presentation tracker, current admission state, and the live document-warming capability. Put Convex-free presentation ownership above both sibling trees, and expose live capabilities with explicit lifetimes. Do not recreate a second workspace owner in the layout.

Resolve account rejection publication through shared ancestor state or an explicit callback. The proposed optional account-context check in the startup provider cannot work through descendant context lookup.

### 2. Bridge presence must not mean permission to act

A live handle may remain present while the session is blocked, signing out, recovering, or displaying an error. Moving cards outside `RequireAccount` also moves them outside its `hidden` and `inert` wrappers.

Keep early read-only eligibility separate from live action eligibility. Each mutation, live query, popover, and warming request must preserve the session, generation, membership, deletion, and rejection checks that currently protect it. Authoritative live rejection or membership loss must prevent old startup content from resurfacing after the bridge clears.

### 3. A stable parent is insufficient to guarantee stable descendants

One header element does not preserve its avatar if the preview avatar branch is replaced by an account-menu branch. Likewise, one grid component does not preserve cards if its rendering branch or keys change.

Specify continuity for the actual input, avatar, and card nodes. Scope the zero-jump guarantee to an unchanged logical snapshot. A genuinely changed live list or setup state may legitimately update the screen.

### 4. Avoid speculative geometry fallbacks

The CSS grid cap is sound. Using `window.innerWidth` as a fallback for a container-dependent Show more decision can still be wrong. Prefer the same container-based policy for both cards and controls, or settle that control without changing the card layout.

The plan also cannot guarantee cards at 200–400ms merely because the stream arrives then: cards still need the client entry to hydrate. Bundle slimming and early display belong in the same effort.

## Loading-speed plan: strengths

1. **It follows the entire critical path.** Network, imports, auth, storage, composition, profiling, pagination, and mounting all matter.
2. **It separates acquisition from live synchronization.** Authorized SSR payloads can start useful work while live transports connect.
3. **It preserves valuable rendering guarantees.** Exact closed pages, Help before heavy construction, retained DOM, warm object identity, and paced later pages are explicitly protected.
4. **It identifies real reuse opportunities.** Immutable prose can be shared across versions; geometry can be reused for matching rendered blocks; audience-specific tools need not imply duplicate document pages.
5. **It recognizes authorization and retirement boundaries.** Buyer caches require an authorized current version, and private workspace caches must retire with their owner.

## Loading-speed plan: proposals I disagree with as written

### 1. The font rules contradict the early-cards plan

Early-cards Phase 1 preloads Newsreader on document routes. Loading-speed Phase 1 omits it there because document prose uses system fonts.

Use one policy based on what the initial visible surface actually renders. Preload Inter for workspace chrome/cards where appropriate; preload Newsreader where it is actually needed above the fold. Do not add a document-font prerequisite or blindly copy either route condition.

### 2. A short canary does not prove exact persistent geometry

I disagree with the assertion that one short text measurement plus device pixel ratio prevents every browser/font/layout mismatch. It cannot prove all fallback glyphs, styles, table metrics, and wrapping behavior. Measuring once also does not handle later environment changes by itself.

Separate the live mounted-surface epoch, which protects in-flight work, from a persistent environment signature. Hash content-bearing keys, validate stored profiles, cover the relevant layout environment, and invalidate when that environment changes. If compatibility cannot be established, measure fresh geometry before reveal. Persistence must not weaken exact-page correctness.

### 3. Keep Vitest detection out of production scheduling

`MessageChannel` is a reasonable transport to evaluate. Checking for `vi`, timer function names, or fake-timer implementation properties inside production scheduling is not a clean design.

Use a small injected scheduling transport for controlled tests. Preserve cancellation of obsolete dispatches, priority promotion, owner destruction, bounded work, and post-reveal pacing. A posted message is not canceled like a timeout, so dispatch identity and port cleanup need explicit treatment.

### 4. “First result wins” needs an authority rule

An SSR payload can resolve after a newer live result, including a live unavailable result. An older bootstrap must never overwrite it or resurrect a withdrawn document.

Define precedence explicitly: accepted live state supersedes startup state; rejection/unavailability suppresses stale fallback; obsolete owners and attempts cannot publish. Reconcile using the complete display/source identity, including the buyer's actual `displayIdentity`, rather than a partial comparison of version and selections.

### 5. Cache hints need recovery, and shared storage alone does not remove downloads

A cookie or localStorage manifest can be stale after eviction, another tab, a failed write, or changed scope. Treat it only as an optimization hint. A hinted IDB miss must promptly recover through an authorized fetch, and retirement must fence delayed writes as well as clear the hints.

Splitting the browser's prose and metadata stores is useful, but calling the existing full `frozenContent` query still transfers prose. Achieving zero prose re-download across playbook-only versions requires the server response to support metadata plus only the missing immutable content.

JSON-string records may help, but are not universally faster. Server `snapshotBytes`, UTF-8 payload bytes, and JavaScript string-memory estimates are different quantities. Preserve a clear byte-budget definition rather than substituting them interchangeably.

### 6. Warming one contract does not prepare every card

Contracts may use historical versions, different substitutions or concessions, and different content near the opening pages. Shared source prose gives reuse opportunities; it does not guarantee identical rendered block geometry or a 100% cache hit rate.

Warm the most likely target within a bounded budget. Reuse only matching shapes and identities. The existing Home prose warming should remain part of one coordinated warming policy, not become a second competing system.

### 7. Fixed large profiling batches and unconditional offscreen skipping are not settled wins

Batch profiling and lazy preparation are promising. A fixed 16–32-block batch can still be a long task when blocks contain large tables or many tokens. Bound work by actual cost and preserve cooperative yielding. Tokenless measurement needs demonstrable equivalence for eligible content and an exact fallback for unsupported shapes.

`content-visibility: auto` should follow the geometry-read lifecycle. Applying it to every page while highlights, selection, or search measure offscreen content can erase its benefit or produce incorrect observations. Keep it conditional on those requirements.

Viewport-fit reveal is sensible, but should use displayed page dimensions, scale, header offset, and restored position rather than just a hard viewport-height threshold. Earlier reveal must still support immediate scrolling into subsequent pages.

### 8. The impact estimates are hypotheses

I would remove unconditional “zero architectural risk,” “3–5×,” “100% hit rate,” and fixed latency savings from acceptance criteria. Existing controlled tests can verify ordering, work counts, identity, and cancellation. They cannot establish production network speed or exact native-browser layout.

## How to combine them properly

### Establish one authority model first

| Surface | Startup assistance | Display/action authority |
| --- | --- | --- |
| `/contracts` | Coherent server viewer/cards/setup snapshot | Early read-only preview is permitted for the matching initial session. Live actions require current live admission. |
| `/contracts/[id]` | Viewer, preferences, route state/version, and separately settling immutable content | Keep existing live account admission. Startup data can remove subsequent read waits. Preserve the Help decision before heavy construction. |
| `/template` | Authorized viewer/structure/source identity and source content | Keep live account and template permission admission. Startup data assists the admitted editor. |
| Buyer links | Authorized token-scoped opening state/content plus SSR audience classification | Public reading can begin before the WebSocket; current access withdrawal wins. Seller controls retain verified seller authority. |

Keep common session/scope validation reusable while keeping route-specific payloads explicit. Do not force every route into the current Home-specific startup type. Server data assistance must not globally turn the account gate into a preview gate.

### Recommended sequence

1. **Shared startup and lightweight shell.** Design identity/invalidation once. Hoist persistent chrome, interactions, copy feedback, and presentation tracking into the correct shared owner. Move route-specific skeleton imports out of the global entry. Resolve the font policy and startup registration/preload gaps together.
2. **Complete the early-cards path.** Build one persistent frame and keyed card renderer. Preserve the atomic Home snapshot, local provisional filtering, setup placement, actual DOM continuity, and separate live-action guards. Keep document warming dynamically loaded and explicitly supplied with its live dependencies.
3. **Add route startup acquisition.** Enrich the existing saved bootstrap and add template/buyer assistance. Deliver identity/preferences/state without unnecessarily waiting for large prose payloads. Admit content only when its version/source identity matches. Keep shared deadlines, cancellation, and private/no-store behavior. Buyer opening reads can overlap header classification, but the current calm header requirement still bounds buyer TTFB.
4. **Improve foreground document rendering.** Fix hidden pre-reveal pacing, evaluate the injected immediate scheduler, split secondary viewer code without losing early interactions, and compute one reveal target shared by renderer and mount loop. Then introduce bounded profiling and lazy preparation while preserving warm checkpoint reuse.
5. **Build coherent immutable storage.** Separate shared prose from version-specific metadata, implement prompt readonly reads and recoverable hints, and preserve scope retirement and late-write fences. Stabilize rendering and fingerprint semantics before adding persistent geometry reuse; keep fresh measurement when environment compatibility is uncertain.
6. **Finish retained navigation and warming.** Share document pages across audiences while keeping correct separate tool/read lifetimes. Consolidate Home, hover, focus, and pointer intent into one bounded policy. Start optional preparation after the visible surface has painted and live authority permits it; pause for typing, scrolling, navigation, and retirement.

This sequence prioritizes shared ownership and acquisition before the more speculative rendering/cache changes. It also avoids refactoring the same layout, startup provider, and warming code independently under two plans.

## Verification and remaining uncertainty

No automated or browser checks were run for this review.

For implementation, maintain existing guarantees and affected fixtures without adding tests unless separately requested. Run the required performance suite when scheduling/caching/saving changes, and complete the applicable type/build/bundle checks. Report precisely which existing assertions cover the revised behavior.

Native paint continuity, physical font/layout equivalence, deployed stream timing, cache eviction/multi-tab behavior, selection/search with offscreen skipping, and production latency remain manual acceptance items. The existing tests should not be described as proving those properties.

## Decisions still needing evidence during implementation

- Which startup, bundle, storage, and renderer waits dominate each route in the deployed environment?
- What profiling batch budget stays responsive for the largest supported tables and paragraphs?
- Which environment checks are sufficient to admit persisted geometry without weakening exact rendering?
- Which audience-specific read leases remain necessary after sharing the viewer?
- What initial reveal buffer supports scaled/mobile/restored views and immediate scrolling?

These are engineering uncertainties to resolve while implementing authorized work, not reasons to create additional approval steps now.
