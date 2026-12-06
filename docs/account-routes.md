# Account entry and workspace routes

Updated November 30, 2026. This describes the current route and session architecture. Route groups do not change public URLs. The [local data architecture](local-first-architecture.md) explains the storage split and remaining acceptance limits.

## Route ownership

Library paths below are relative to `src/lib/`. Auth components live in `auth/components/` and reactive account/session owners in `auth/state/`; pure auth helpers remain at the domain root. Workspace uses `workspace/components/` and `workspace/state/`, preserving `chrome/` and `company-setup/` within those layers. Pure chrome and setup policy stays in its concern folder. Data puts `StartupDataProvider` in `data/components/`, rune-based read/connection/loader owners in `data/state/`, and acquisition/preparation helpers in `data/startup/`. Onboarding remains a small flat domain.

`workspace/destination-code.ts` owns shared dynamic document imports; `auth/account-preload.ts` orchestrates account and route-code preloads. Shared form presentation is `ui/FormButton.svelte` and `ui/FormTextInput.svelte`, wrapping the existing UI primitives. Contract-settings field copy, guide article layout and team invitation UI live beside their respective routes.

| Layer                 | Owns                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Root layout           | Route metadata, Clerk readiness, persistent session controller, startup preparation, lazy authenticated account host     |
| Authenticated account | Convex transport, live account viewer, missing-profile initialization, recovery, account and membership cache identity   |
| `(entry)`             | Shared entry presentation for `/login`, `/create-account`, and `/invitation`; signed-in identity and account switching   |
| `(onboarding)`        | Grey full-page presentation for `/onboarding`; account authentication without workspace chrome                           |
| `(workspace)`         | Persistent presentation/header, membership admission, scoped live bridge, document/editor resources and workspace routes |

Account authentication and company membership are separate requirements. The root does not render an app header. Login and invitation screens use the same responsive shell whether the visitor is signed out or already authenticated. Onboarding has its own presentation and uses the same root account/session providers. These screens do not import the workspace to hide its chrome.

The authenticated account host mounts after Clerk supplies an identity. It remains mounted when moving between invitation/onboarding and workspace routes for the same session. Switching sessions destroys the old account host. The root session controller persists across those route changes and coordinates recovery, logout, account deletion, and registered editor/resources without importing workspace caches into the initial login graph.

`AccountGate` owns the live `accounts.viewer` subscription. After backend authentication, an eligible initialized server startup viewer can assist first admission while the live read is pending. The assistance is fenced by user/session/generation and cannot re-admit recovery or return after a live result/rejection. Only confirmed live missing state permits `profiles.initialize`, once per transport generation. Account readiness admits signed-in entry screens; membership is not required. Same-scope connection uncertainty retains save owners while blocking interaction; delivered rejection hides private display, and confirmed identity/membership replacement retires the old scope.

`AccountGate` sets cache identity from the admitted account result before workspace children mount, with live revalidation continuing. Account or membership replacement releases the old snapshot cache and retires its persistent namespace. The root session owns identity/exit cleanup independently of mounted workspace resources; membership replacement and departure share captured retirement, while account deletion remains user-wide; persisted inventory finds historical scopes. Ordinary teardown closes local owners without a session-wide disk purge. Navigation to entry screens preserves confirmed snapshots. Opening history is not persisted; prepared-resource reuse belongs to the bounded workspace document owner.

`AccountSession` owns shared workspace presentation hints for loading. A bounded,
versioned cookie stores membership/company IDs, role, template readiness,
and instructions readiness. It expires after 24 hours
and is scoped to the Convex deployment, user, and session. The workspace server
layout reads it only after its existing authentication check and returns matching
hints as page data, without a backend query. Initial server rendering and hydration
use the same hints while Clerk connects; the initial seed is retired once Clerk
loads or the session closes and cannot return for a later identity. Unknown,
expired, malformed, or mismatched hints retain the common skeleton. The cookie is
JavaScript-writable and deliberately carries no authority: hints never admit
private content or grant permissions.

Once Clerk identifies the user, any available account result (including matching
server startup assistance) takes precedence. Otherwise the hint owner reads the
cookie and matching session/membership/company-scoped local display fields (names
and avatar URLs, bounded to 16 KiB and 24 hours). Layout facts live only in the
cookie; larger display fields never enter request headers. If no layout hints are
available, the common skeleton remains until the existing startup or live viewer
provides the role. This path does not start a separate role query. Confirmed
membership updates persistence after rendering. Confirmed absence and
successful session exit remove both the cookie and matching display records,
including pending writes; removal uses ownership fields even when hints expired.
AuthBridge performs persisted retirement independently of mounted hint owners,
including on an initially signed-out reload. Identity replacement preserves the
new session's records. Successful company departure captures the initiating owner lifetimes, membership and session
so late cleanup preserves another membership in the same session or a newer session; account deletion targets all
hints for the affected user. Ordinary teardown, canceled/failed sign-out, and
transient same-session recovery retain persistence. Deferred callbacks cannot
rewrite storage after cancellation or replacement. Storage failure leaves in-memory
hints usable and cleanup can retry at later identity/retirement opportunities.
The same retirement pass removes this deployment's obsolete `dinu:v9` localStorage
`:cards`/`:openings` keys without reading history values. Other deployments, draft
journals, registry metadata, and IndexedDB snapshots are outside this removal.
Cookie/localStorage cleanup is best-effort rather than atomic across tabs; runtime
acceptance remains unverified in the [final evidence record](archive/local-first-baseline.md#acceptance-limits).

`WorkspaceSkeleton` consumes these hints and the shared route policy at the account loading boundary. Each non-Home workspace route imports its local `Loading.svelte` in universal `+page.ts` and supplies a `workspaceLoading` component with its route ID. The skeleton renders it only for the matching current route and permitted presentation, passing role, profile/company presentation and existing setup/member-management facts as explicit props. Guide Markdown parsing, integration content and specialist frames belong to their route modules rather than the global layout's static imports. Universal loads recreate the component reference during hydration; server loads return only serializable data and streams.

`/template/setup` retains `TemplateSetupLayout` / `TemplateSetupBookingFrame` and the calendar skeleton; saved/template routes retain their document placeholder. Creation retains disabled document tools and its naming dialog, with account recovery passed inside the dialog. Other route recovery stays in the shared floating surface. Home uses the persistent `ContractsFrame`, including its one search input and quiet creation button, instead. These loading frames do not admit private operations or start backend reads. Unknown roles never default to admin. A stale matching hint can briefly choose an outdated placeholder until live account data corrects it; missing or mismatched frame selection uses the common skeleton and preserves recovery.

The mounted Contracts page reads buyer-link presence from Convex. A flagged directory
row confirms presence; after the directory backfill completes, no flagged row
confirms absence. Until then, the result remains unknown and buyer-link browsing
continues so older links remain visible. The buyer-link column appears for confirmed
presence or rows found while presence is unknown. The sidebar keeps its 450px
desktop column and stacks below contracts on smaller screens. Buyer-link loading
never gates the contract list. Skeletons do not fetch or read storage.

`WorkspaceBoundary` requires an admitted account profile, membership, and company, with current backend authentication and live revalidation. Eligible startup assistance is limited to first admission. `WorkspaceScope` is keyed by profile and membership and supplies viewer context plus contract editing sessions that survive route changes. Each workspace captures its own cache instance, cancels its pending reads, and destroys its document resources on teardown; an old workspace cannot cancel a replacement's cache. Confirmed null/profile/member/company replacement clears the previous account user’s journals, including historical/unmounted contracts, and removes the old workspace. Role changes preserve its identity and mounted drafts.

AuthBridge clears draft journals synchronously for the departing user after successful save-or-discard logout, on identity replacement, after successful company departure, and on account deletion. AccountLifecycle captures the old user before clearing its fields; AccountGate retains the previous account's owning user for confirmed membership loss. With one membership per profile, all matching user journals share one cleanup path. Normal teardown, same-user transport/auth recovery, company holds, failed/canceled exit, and role-only changes retain unconfirmed intent. Each editor has one readonly journal; retired owners cannot recreate intent or release a fresh owner's registration, and returning users can draft again. Company exit captures its draft owner before asynchronous work and cannot clear a replacement after earlier cleanup. SessionStorage removal snapshots matching keys and isolates failures. Failed cleanup suppresses old physical records for this page lifetime while allowing fresh memory-backed intent, with retry at later user cleanup; erasure/suppression after reload and sibling-tab cleanup are not promised. Envelope/save behavior stays unchanged; physical cleanup acceptance remains unverified in the [final evidence record](archive/local-first-baseline.md#acceptance-limits).

`WorkspacePresentation` mounts above `RequireAccount` in the workspace layout. It owns the header, stable avatar button, interaction dispatcher, copy feedback, header registration and primary presentation tracker through initial authentication and recovery. The header reads presentation hints or the eligible initial Home viewer without enabling account operations; the live account menu attaches to the existing trigger. Its one ResizeObserver measures the full header including notice bars. `WorkspaceSkeleton` renders quiet bodies without a second header. `WorkspaceShell` stays inside admission and publishes live notices and save/integration status through the scoped bridge, while support remains dynamically admitted by the shared primary-paint tracker. Document chrome contributes its search and status content through the persistent registration; live contributions are withheld when their handle is no longer current and remain inert during blocked/error recovery. `workspace/routes.ts` supplies titles, navigation selection, template source requirements, and document classification to both mounted routes and URL-only preload/performance callers. The root is the only title writer; entry flows can register a title override scoped to the current route. Titles therefore update at navigation commit even when an editor cannot mount, which also gives SvelteKit's navigation announcer the destination title.

`Workspace` evaluates the shared `resolveWorkspaceRoute` policy from `workspace/admission.ts` against `workspace/routes.ts` (`permission`, `template`, `requiresInstructions`, `availableDuringHold`) and redirects unauthorized or unready visits through `WorkspaceRedirect` without loading document or editor bundles. `TemplateEditorHost` owns the persistent template editor lifecycle and Settings detour independently of `Workspace`. The contracts layout delays initial mounting during a company deletion hold so its skeletons and naming dialog only mount when unpaused; each editor still waits for the host. The persistent template editor owner mounts after both its own module and the host are ready. Once mounted, a company deletion hold hides and disables the body while retaining its state. Document resources remain mounted with preparation paused; contract persistence pauses new saves, and document reads stop. Already dispatched writes keep their existing outcome semantics. Settings stays available to finish or cancel deletion, and the contract naming dialog leaves the browser's modal layer during the hold without clearing its input.

`ContractsLive` and the Team live body unmount during a hold, releasing their scoped queries and controls. The lightweight Home frame, its local search input/typing shortcut, route metadata and shared navigation remain mounted. Home's one input is bound to the layout-owned session outside bridge/result branches; the 500 ms debounce and Enter settlement carry the requested term into live browse. Local filtering of bounded Home rows cannot establish an empty search result. A complete unfiltered empty page may show “No contracts yet.” Creation uses its current live capability independently of search/results. P10 is implemented, with physical input/focus/caret behavior pending V01 and user browser acceptance. The route catalog marks Settings as available during the hold.

The workspace retains an admitted template editor owner through a reversible hold and its Settings detour. Returning to Template reuses the same authoring session, draft, and frozen unresolved operation. Normal departure still checks unresolved work and confirms abandonment; actual workspace teardown destroys the owner. Saved-contract selections use their existing membership-scoped draft journal when taking the Settings recovery detour. No visibility change initiates a template save.

Deferred template editor and saved-contract navigation captures SvelteKit's intended destination scroll before commit and applies it once the current document is visible and fully prepared. Fragments wait for that DOM as well. New navigation or user input cancels a pending restoration, and focus changes only if it is still on the body. The creation handoff retains `noScroll`/`keepFocus`, and `?review=1` links keep their existing review-specific focus handling.

## Entry presentation and onboarding

`(entry)/+layout.svelte` owns the shared `AuthEntryShell` and signed-in footer for log in, account creation, and invitation. The shell owns the responsive card, content width, footer placement, and testimonial background.

`(onboarding)/+layout.svelte` owns onboarding's full-page grey background and blue button variables. The public URL remains `/onboarding`; its server authentication guard and private, uncached responses are preserved. The flow supplies the centered content, create-step Back action, and signed-in footer with Log out disabled during a pending action or blocked session. `OnboardingStepFrame` supplies the shared heading and description spacing. Selection uses two illustrated white cards side by side on desktop and stacked on mobile. Create uses a narrow centered form; join uses white invitation cards and an empty-inbox invitation box, followed by Create a company instead. Shared entry inputs and buttons remain reusable, without return badges.

`/onboarding` requires an admitted account and mounts `onboarding/OnboardingFlow.svelte`. The flow owns the current step, retained company-name draft, mutation state, stale-session protection, and workspace completion navigation. `ChooseCompanyStep` and `CreateCompanyStep` render their fields and actions through callbacks. `JoinCompanyStep` owns its live `accounts/invitations.inbox` subscription, read deadline, retry UI and local expiry display clock, so those resources exist only while that step is mounted. The inbox returns `expiresAt`; expiry hides cards at their deadline without a network request, and the clock resyncs on focus/visibility. Acceptance also checks expiry atomically.

Confirmed live membership triggers completion after any pending mutation settles and while the session is ready. Each mounted flow attempts workspace navigation once; cancellation or failure does not trigger automatic retries. Mutation and navigation errors from blocked or replaced sessions are ignored.

Today, creating or joining a company completes onboarding. Future setup steps, such as template upload, belong in this flow and can reuse the onboarding presentation. When a step must continue after membership is established, extend the flow's completion rule and the workspace admission rule together so reloads and direct workspace visits preserve that requirement. Template upload and persisted progress are not part of this change.

## Navigation

- Signed-out workspace requests redirect to `/login` with a safe local `returnTo`.
- Signed-in accounts without a company go to `/onboarding`, preserving the requested workspace destination.
- Company creation or explicit invitation acceptance establishes membership, then opens the workspace.
- Members visiting onboarding return to the requested workspace destination.
- `/invitation?invitation=…` stays in the entry shell for all account and membership states. Signed-out invitees verify the fixed invited email without choosing log in or create account. Switching accounts returns directly to the invitation.
- A member who needs to leave a different company can open Team with an invitation return destination. Leaving the company returns to the invitation.

Server guards preserve the pathname and query; browser navigation can also preserve fragments. Return destinations reject external URLs, malformed paths, and authentication loops. Entry responses and protected redirects use `Cache-Control: private, no-store`. Invitation pages set a no-referrer policy.

## Invitation states

The server loads a minimal anonymous preview using the random invitation token. An active link reveals only the company name, invited email, and expiry; terminal or unknown links return only their status. The lookup uses an indexed token hash and has a 15-second deadline. The page offers retry after a failed lookup and stops anonymous verification when the preview expires.

The invitation shows the company context, then offers **Email me a code** to send a verification code to the invited email. Clerk logs into an existing account or transfers the verified email into a new account automatically. Both paths remain on the invitation and require a separate **Join [Company]** confirmation before entering the workspace. The CAPTCHA container remains mounted during verification and account creation. Authentication does not accept the invitation or open company setup.

Authenticated resolution returns available, wrong-email, other-company, already-member, accepted, expired, revoked, or unavailable states. Matching the verified email is required before invitation IDs, delivery generation, or authenticated company details are returned. Invitations send through the V8 `accounts/invitations.send` action with synchronous per-address results; there is no invitation email job. Acceptance is an explicit mutation using that resolved generation; rotated invitations cannot be accepted through an older resolution.

Link resolution has a 15-second read deadline. Token changes, account changes, membership changes, transport replacement, and teardown invalidate old attempts. Anonymous preview, signed-in resolution and onboarding share `auth/invitation-clock.svelte.ts`: one boundary timer, focus/visibility resync and teardown cleanup. Expired previews stop verification; expired signed-in available/other-company resolutions show the expired state and offer no Join action while server maintenance catches up. Existing membership remains usable. Acceptance tracks its own write attempt so stale completion cannot navigate another account or invitation. Writes have no new cancellation or timeout semantics; connection interruption does not cancel a server mutation.

Onboarding offers company creation and a live invitation inbox. The inbox subscription and read deadline run only while a companyless account is viewing the join step. The index selects at most 100 pending invitations; rows whose deadline has passed can remain pending until maintenance, so the shared local clock hides them immediately. Maintenance materializes expired status and removes those rows from the subscription. Acceptance checks the deadline atomically, independent of the device clock. Inbox reads have a separate deadline and retry. Authentication does not automatically accept an invitation or create a company.

## Loading and recovery

Initial login HTML contains the email form. Anonymous invitation HTML contains a public pending frame; its bounded server preview streams company context, the invited email, and Continue after validation. The anonymous preview uses a server-only Convex HTTP client. The initial static login and anonymous invitation graphs exclude the Convex transport and workspace document/cache modules. Authenticated invitation resolution code loads only for a signed-in account. During email verification, startup preparation warms an unused Convex connection and preloads the authenticated account host plus the requested route's code. Direct protected workspace loads start those independent downloads while Clerk connects. Workspace destinations preload their route code and admitted account host; saved-contract destinations also preload the document host. The persistent Contracts renderer is already in the workspace layout and needs no separate results-module preload. Routes requiring a template source leave editor and renderer loading to Workspace's template source-readiness guards. Entry destinations avoid those workspace imports. Preloading does not mount components or start authenticated queries; a verified session takes ownership of the warmed connection once.

Connection preparation follows the actual account driver's ability to mount, so downloading its component before Clerk is ready cannot skip warming. Failed authentication/imports, ending sessions and owner teardown cancel unused preparation; the existing generation fence ignores stale imports after cancellation or `take()`. A connection already transferred to `SessionScope` stays with that scope. Signed-in restored entry sessions also preload their validated destination. Anonymous entry keeps its existing explicit verification-triggered preparation.

Email navigation, account code warming and startup read registration share `accountDestination()`. Login uses validated `returnTo` (defaulting to Contracts); create-account uses onboarding, and invitation remains on its current invitation. Once a session exists, `SessionScope` registers the requested route's stable reads even while navigation is still on login. It replaces temporary registrations when the destination, current client or allowed session lifetime changes. A saved immutable-version registration additionally requires the same contract, user, session and initial transport generation. The existing 1.5-second release grace starts only after the actual workspace route mounts and is admitted; it cannot expire while login navigation is pending. Retirement is terminal for this session's startup reads, and existing query-error/retry eviction still releases them early. This P07 behavior awaits V01; existing fixtures do not certify every chunk/Clerk order or slow-login handoff.

Ordinary account creation preloads and opens onboarding, preserving any requested workspace destination for joining an existing company. After onboarding paints, it preloads `/template/setup` without speculatively loading Contracts. Creating a company opens `/template/setup`; its completion destination survives temporary blocking of the same session, while navigation waits for readiness. Joining keeps the requested workspace destination. The template editor and renderer load only after the company's template source is ready.

Account admission, workspace admission, and destination readiness are distinct. AccountSession keeps the public route children in one position and runs AuthenticatedAccount as a sibling driver. AccountContentScope installs its shared client only for admitted content; RepWorkspace reads the one application backend-auth publisher. WorkspaceFrame and lightweight presentation persist around account admission. A delivered viewer rejection hides private display while retaining save owners; a confirmed identity/membership/company replacement tears down the old scope. Persistent header presentation uses eligible assistance, while live contributions and operations require the current admitted handle. Contracts controls do not wait for contract-list results, and document routes load their renderer on demand. Account, workspace, invitation, and deferred workspace component imports share one bounded loader with stale-result protection. Template editor code downloads alongside the document host without admitting the editor early. Saved-contract code loads for direct saved routes or when creation is submitted, overlapping the creation mutation and snapshot preparation; a new visit keeps its creation dialog in a lightweight shell while creation code loads. Optional preview imports, reads, and rendering recover through local retry controls. A session retry clears the account read failure and restarts failed imports through the transport generation. Recovery replaces the transport while retaining admitted editors; logout and leaving a company retain the existing save, cancel, and explicit discard guards.

The workspace layout places `ContractsFrame` above its single `RequireAccount`. The frame owns the Home landmark, width, accessible title, setup presentation and one statically imported keyed `Contracts` renderer. It keeps the admitted runtime in one position as route presentation changes. `useStartupPreview` supplies the initial server-authorized viewer/cards/setup snapshot before Clerk; exact identity/lifetime, initialized profile/membership/company, deletion and Home/setup scope checks fence that display. Current live Home delivery takes precedence synchronously, including empty results. Rejection and retained read receipts prevent startup cards returning when a live read or service handle clears. The result heading remains mounted; only a compact loading wheel appears after 600 ms of unresolved results. Home account loading contributes recovery only; other routes preserve their existing bodies and dialog recovery. Quiet and live toolbars remain separate until P10, so actual input continuity is still pending.

`AuthBridge` installs the shared `AccountContext` above `StartupDataProvider` and `AccountSession`. Its startup authority uses the workspace layout's verified user/session identity and the existing lifecycle's generation. Live viewer acceptance and startup withdrawal are retained independently of live service cleanup, including rejection, membership loss and deletion. The initial Home request exposes atomic read-only preview assistance before Clerk through `useStartupPreview`; the persistent Home renderer consumes that accessor under the [combined loading plan](archive/work/contract-loading-combined-plan.md). Existing admitted consumers still require matching browser identity. `WorkspaceScope` now publishes an identity-fenced live bridge into this same owner, with separate Home/setup read receipts, live capabilities, guarded action access and a runtime-owned warming callback. Heavy document resources remain in `Workspace`. Ordinary teardown clears only its current handle; authoritative withdrawal and small read receipts survive. P01–P10 are implemented with automated verification pending V01.

Invitation preview and resolution run in Convex's default runtime using Web Crypto
for SHA-256; invitation email uses Node for random-token creation, while contract
email uses the default runtime and Loops HTTP. When the server skips anonymous preview,
the route uses the shared account-loading recovery while Clerk initializes, so a
failed initialization exposes the existing retry control.

Document Help uses a shared session owned by `RepWorkspace` or the buyer-link
`BuyerContract`, so renderer, version, and preview changes retain the opening
decision. Rep and normal seller buyer-link views automatically open Help once per
opening unless hidden; the two independent preferences live on the authenticated
profile and follow the account across links, browsers, and devices. Actual buyers
use a fresh browser-local `dinu:help:anonymous-buyer-link:<token hash>` key for each
link. Templates and seller View as buyer preview only open Help from the rail and
have no preference checkbox. Entering preview closes Help and consumes its automatic
opening decision; returning to seller view does not reopen it. Manual Help is
available as soon as the document is ready, even if preference readiness is still
pending, and consumes any pending automatic decision. Checkbox changes wait for
persistence, retain the confirmed value on failure, and expose an inline retryable
error. Seller writes use the authenticated account transport; public buyer reads
remain anonymous.
Loading, missing-contract, and failed-opening views cannot mount the guide. During
creation, `ContractRoute` admits the prepared saved workspace only after the naming
dialog completes its opening handoff; background recovery after a failed attempt
does not bypass the retry dialog. The shell has no route-driven help context or
modal hold counter.

Admins book the required setup call inline on `/template/setup`, before optional
intake and upload. Provider confirmation qualifies setup; completed calls remain
qualified, and cancellation before release permits rebooking while retaining the
pending file. Template release opens the normal editor reactively and never
auto-opens support.

`WorkspaceShell` lazily mounts an admin-only `CsmWidget` after primary paint on
Contracts cards, new-contract and Integrations routes, once the template is
released. Saved-contract/template editors, buyer routes, Settings and team
management have no support widget. An admitted dialog freezes its request and
loads the separate booking body. Route, role, session or transport withdrawal
closes it; optional warming cannot bypass admission.

The time list uses application controls and server-owned Cal APIs. A private live
query publishes receipt state; mutation acknowledgements only bind IDs. Setup
uses merged `templates.setup.status`, while support uses `csm.bookings.current`.
Confirmed success remains until Close and restores focus on dismissal. Cal's
invitations own cancellation/rescheduling and native Google Meet links. Support
videos use an app-controlled poster; an external player loads only after Play.
There is no embedded calendar SDK or external booking fallback.

Current availability uses the singleton UTC backend cache and a temporary bridge
to the existing display owners. Final picker-owned UTC SWR remains in `I33`.
See [CSM booking](delegation.md) for the implemented loading, recovery, ownership
and provider contracts. No booking, upload, onboarding or ordinary route visit
auto-opens a modal.

## Public buyer routes

`/[token=buyerCode]` displays the contract's current approved document directly, beneath the
buyer header at the existing navigation height. Codes are 13 case-sensitive ASCII
base62 characters with about 77.4 bits of entropy. The canonical URL is `/<code>`;
old buyer route aliases are removed. The route lives in the shared `(buyer)` layout.
These routes bypass full account/workspace initialization and own an anonymous
Convex client for the approved document. Existing dashboard sessions are recognised
separately: a session-cookie hint may load the existing Clerk session, then a private
Convex transport subscribes to the token-scoped `buyerLinks.sellerContext`. Only a
verified member of the contract's company gets seller controls. Missing profiles,
unrelated-company accounts and signed-out visitors get the buyer presentation.
There is no sign-in flow on the link; sellers sign in through the dashboard.
Responses use no-store, no-referrer and noindex.
There is no buyer form, autosave, readiness submission, or dirty-departure prompt.

On full page requests, the buyer server layout starts token-authorized `buyerBootstrap` before waiting for account credential classification and registers dependent `buyerContent` immediately. The required `pageContext` query still decides the initial audience/header/title; it alone receives the verified account credential. Both optional reads share that layout's five-second request budget and cancellation. Each backend query checks the actual token/current pointer/company gate and frozen version. Content publishes only when its complete display state and source/version/count/byte identity match the opening metadata. Metadata contains approved overlays but no prose chunks or raw explanation bodies; content contains blocks and buyer explanations. Non-current classification and data requests return null assists. P20 implements acquisition; P21 connects owned hydration and live precedence.

P21 connects the original buyer token and both initial stream handles through BuyerShell's existing BuyerContract. Handles are rejection-observed immediately; replacement, retry, release or the first actual currentState result/error terminally retire assistance. Token/company, all eight frozen source facts and the full display projection must match before streamed content joins the existing version-keyed template read. Blocks pass the existing domain validator; buyer explanation bodies remain the backend-validated subset. Earlier live template outcomes are retained as compact version receipts. Streamed acceptance keeps the losing live query bounded and cancellable; later rejection removes assisted content/display/download state, and queued publication rechecks its exact accepted cache entry. Matching live frozen-version delivery promotes accepted prose in place using the existing immutable-version gate, without inventing source facts absent from the live API. Equal complete display state preserves the same document object. Actual BuyerSeller account/classification and discussion authority remain separate from startup reading assistance. The redundant scheduler hop before host readiness is removed; current access/source/code and header/Help still gate the profile host, and profiler/renderer scheduling and font readiness remain independent. V02 passed the selected existing runtime/performance checks, whole types, production build and loading boundaries; dedicated full-witness/stream-race and native paint guarantees remain unverified. See the combined plan for exact coverage and corrections.

P22 separates buyer activity browser contracts from backend intake. `tracking.ts` owns plain request types, the eight-event batch constant and lightweight browser/UUID helpers, with no imports. `activity-validators.ts` owns the existing Convex schemas and semantic checks; Convex mutations use it directly. The bounded `activity-transport.ts` HTTP decoder serves both SvelteKit and Convex intake, so neither shared module uses SvelteKit server-only imports. The browser activity controller imports constants/types from tracking rather than the decoder. The server and browser derive `BuyerPageContext` from the neutral startup module through type-only imports. V03 will check the new backend/application types and fresh emitted boundaries; no current byte reduction or direct activity-validation/batch runtime result is established by this source split.

P23 keeps basic document selection, mounted-revision checks and gesture activation in the first-page viewer. Review controls load for real tags/navigation; discussion panels load for existing threads, composer/recovery/preview content or eligible native selection. Buyer discussion session code loads at active first-page availability to discover existing comments without holding page reveal. Lightweight owners retain selection and session/policy/render-fenced activation while code arrives; dismissed or retired intent cannot replay. They hand listeners to the loaded panel, including an ongoing pointer drag. Buyer/review menu triggers remain mounted while their implementation loads, and source-selection eligibility stays in its existing controller. Pending surfaces use the app's dismissal owner, connected-anchor cleanup and selection-preserving Retry. The original bounded component loader is unchanged. V03 owns runtime/type/build/import verification and required performance checks; native selection/focus/paint and fresh bundle savings remain unverified.

The dashboard contract workspace contains private rep instructions, concessions and
admin approvals. Shared buyer explanations and comments live on the buyer link.
The dashboard's **Open buyer collaboration** action prepares the same permanent URL
as copying, preserving saved-state/deal gates without emitting copy feedback.
Seller view adds an avatar linking to the dashboard, a blue underlined
**View as buyer** button and the shared support widget.
Buyer preview hides the avatar and shows muted **You are in buyer view.** text with a
blue underlined **Back to your view** button, matching the company setup prompts.
It uses the same
buyer document and public discussions below it in read-only mode. Stored author
names replace the seller-relative “You”; authoring and seller actions are hidden.
Mode transitions prevent delayed auth/bootstrap/write work from dispatching in preview
or becoming valid again after a quick return. Already-dispatched requests settle
without reopening editors or moving preview focus. Public reading,
navigation and downloads remain available. The header's return button restores
seller view, and seller visits remain excluded from buyer analytics.
Actual buyers see the original header/layout and no support widget.

Each contract has one permanent buyer link. Its live `currentView` pointer
auto-syncs approved concessions, title and buyer name whenever the contract is saved
or approved with zero pending and zero rejected concessions. See the
[buyer-link model](data-model.md#buyer-links-and-shared-discussions). Pending acquisition is canceled on
exit. Public status is `current` or `unavailable`; losing access discards the document,
and recovering access reacquires it. Seller activity refreshes while its panel is open.

Public content and Word downloads independently check access. Downloads also require
connection and recheck `displayIdentity` (hashing template version, title and sorted
concessions) so an outdated document cannot be released after approved wording or
title changes. Activity delivery is independent of document access. A separate cookie
preserves anonymous discussion ownership.
[cleanup procedure](archive/buyer-form-removal.md).

The route catalog explicitly classifies loading presentations, including integration details and buyer destinations. Region subscriptions retain accepted data only for the same arguments, fence obsolete callbacks and expose local deadlines/retry. HubSpotDeals owns coalesced request deadlines so Retry can replace a hung shared request. Buyer AnonymousProvider lives in the buyer layout; compatible document opening retries preserve the accepted resource and scheduler. Basic public/Contracts graphs exclude document construction, profiling and authoring-controller implementations; `verify:loading-bundles` checks emitted source-module closures after build.

## Contract-card link activity

The anchored panel beside Copy link shows recorded openings and distinct-clause
activity from the newest ten eligible visits, with five measured rows before
scrolling. It uses an authorized trusted-clock mutation while open, refreshes every
30 seconds and removes expired rows locally. No city or account tags are collected.
Visitor numbers are contract-local approximate browsers, not people.
Page openings from the same browser share a visit until 30 minutes without
meaningful activity. Refreshes and extra tabs within that window add no opening
row. Scrolling, direct interaction and clause clicks update the inactivity clock;
background polling and visibility changes do not. Only a new page opening after
the gap records a return; inactivity never invents an opening. Outside click,
focus leaving and Escape retain existing dismissal and focus behavior.

Buyer activity records openings and clause clicks automatically. Browser recognition
is contract-scoped; event history stays on the server. Reading, downloads and
discussions are independent of activity delivery. See [activity storage](cookies-and-activity.md).

## Contracts routes

`/contracts` is the contracts list and the default workspace destination. `/` redirects to it, preserving query parameters. Login and onboarding normalize old root return destinations to `/contracts` while retaining requested contract URLs.

P15 gives authenticated Home/saved full loads a request-local `WorkspaceRequest`: one verified user/session identity and one lazy Convex token promise, including retained acquisition failure. `ServerReadOwner` bounds token, metadata and dependent content work against the same absolute five-second deadline and incoming request signal. Every read owns its abortable no-store transport and releases its timer/listeners independently. Home still returns its atomic viewer/cards/setup promise immediately; data requests skip the assist. Saved still awaits the authorized title read. P16 enriches that same `routeBootstrap` with viewer/UI preferences and frozen source/version facts, while returning large `routeContent` separately. The content query freshly authorizes the current contract, and its actual scope/state/source/version witness must match the bootstrap before publication. Data requests skip both saved assists. P17 consumes the saved viewer through the existing startup account authority after browser identity and backend authentication. Scoped preferences assist the same live preference owner. Existing temporary subscriptions publish compact generation-fenced receipts so earlier live outcomes survive cleanup. The admitted route fences metadata/content by complete identity and its opening token, races streamed content with live recovery, and uses canonical saved validation/persistence. A route-owned construction hold preserves Help paint before queued document preparation, including cache notifications. Buyer classification and its required `pageContext` use the same read-owner facility and budget, retaining the audience/title decision and account-error states. Private/no-store response ownership remains with the workspace layout and buyer hook. P18 extends the same request owner to `/template`: separate unawaited templateBootstrap/templateContent promises reuse the live rep structure/viewer builders and freshly authorize prose. Their actual scope/audience/current-version/source/clock/count/byte witnesses must all match before content publication. Ready:false bootstrap has identity:null and starts no prose query. Initial template acquisition requests rep only; buyer structure retains manageTemplate. P19 captures both original template promise handles in the same initial startup authority. Template viewer assistance requires matching loaded browser identity and authenticated transport; only Home permits pre-auth preview. Startup queues the rep currentStructure witness and chooses source acquisition once from the scoped cache opportunity: known misses start full authoringSource content early; possible disk hits use authoringObservation with a bounded lookup. The acquisition owner retains useful full content for the admitted source owner and keeps rejection/source-change observations alive under separate producer and consumer leases. Compact and hinted live responses preserve complete backend source validation before projecting out prose; this reduces transfer, with no backend CPU or measured-speed gain claimed. Template-ready identity-scoped hints warm the existing shared code loaders only. The shared TemplateSource races eligible streamed prose with bounded storage/live recovery, compares all server witnesses plus request identity and validates blocks before immutable acceptance. Earlier live source delivery suppresses stream adoption; matching later delivery preserves accepted prose, while rejection, source/clock/scope/role changes, route/handle replacement, retry or transport retirement withdraw assistance. Losing live recovery shares the same bounded cancellable attempt. Prose can render before authoring admission; both audience sessions require actual live viewer manageTemplate and current live structure/readiness plus their independent detail contentRevision/renderKey checks for editing. SSR installs no rule bodies or observed live structure. P39/P40 audience/resource restructuring remains pending. P20 adds buyer server acquisition; P21 connects owned hydration and live precedence. Clerk's SDK token call has no abort input here: waiting is bounded and late results cannot start downstream reads, but SDK transport cancellation is unverified. V02 completed the selected existing checks for P15–P21; exact coverage, fixes and remaining race/native limits are recorded in the combined plan.

The workspace layout owns the persistent `ContractsFrame` and its single keyed renderer. The Home page mounts `ContractsLive`, a scoped contributor for browse reads, creation-button/card-action capabilities, save/deletion feedback and the dynamically loaded warming coordinator; it renders no second card body. `WorkspaceLive.home` publishes explicit snippets and callbacks. Persistent link/activity triggers receive explicit captured capabilities; only the authorized open activity content uses a scoped snippet and client, without assuming descendant provider context. Setup is a pure presentation component; its link controller remains in the contributor. Before live admission, eligible existing-token copying is available, while activity and setup link creation stay disabled. P12 implements lazy card operations and settlement fences, P13 implements setup read/completion/link-operation gating and formatter reuse, and P14 implements dynamic warming with explicit scoped resources. There is no separate opening renderer, first-visit card hold or deferred results loader. New and saved contracts retain their persistent document layout and naming-dialog handoff; settings remains outside it. Authenticated Home full loads still return one unawaited, five-second-bounded bootstrap with viewer, cards and setup together. Data-request navigation skips that assist. P09–P14 await V01; physical card/avatar/input continuity, emitted graph and browser timing remain unverified.

P11 keeps every loaded card in the existing keyed renderer and forwards inline container visibility classes to its article. The measured result div is the CSS container for the grid and Show more. The initial four-row cap uses one through six columns at 600/900/1200/1500/1800 px; Show more follows the same ranges and native continuation metadata. Neither depends on an initial width measurement or viewport fallback. Measurement supplies only the live pagination window. Show more adds four rows locally, including before live admission; settled unfiltered expansion beyond the 24-card Home page carries into the current guarded contributor when measurement/admission arrives or the container resizes. Actual refill retains its existing query/current-attempt/admission checks. CSS-hidden cards remain mounted. P12 now supplies lazy action controllers/panels, and P14 checks actual layout/intersection when warming attaches or the observer is unavailable. P11 awaits V01; emitted CSS, native layout/intersection, expanded/refill counts and node/avatar continuity are unverified.

P12 keeps one Copy buyer link button and one activity trigger in each persistent card, without a preview/live branch or generation key around them. The unread pill and two-action geometry are reserved from first render; absent metadata remains invisible and activity stays disabled before live authority. Known eligible startup tokens copy directly to the clipboard without a Convex client or editor. Preview settlement rechecks its snapshot, generation and card eligibility; current live reads or contribution arrival retire that authority. Live copy captures the exact bridge/generation and uses its `withActions` for services and feedback. Controllers allocate only for a click requiring live preparation and remain available for uncertain-operation retries; retirement destroys them. First-link publication may precede the action response, so the controller checks the returned token against current metadata before clipboard work and feedback. Activity content, read effects, expiry clock, row measurement and panel surface mount only while the captured authorized opening is current. Subscription/result/error/cache delivery is fenced, and the existing retry/eviction client is preserved. Standard tooltips retain their existing implementation. P12 awaits V01; native clipboard, card/trigger/focus geometry, panel positioning, exhaustive races and measured mount/read costs remain unverified.

P13 uses one lightweight setup-progress resolver in the persistent frame and scoped setup owner. The frame passes the same validated atomic startup snapshot used for cards; the separate startup-setup context is removed. Current live setup data wins immediately. Its rejection and retained setup receipt prevent startup progress returning after the read or handle clears; Home outcomes remain independent. Accepted live display can remain during a pending retry, while mutation eligibility requires current live hints. Setup navigation links remain available from eligible presentation, but link creation requires the current live buyer-link step and contract. Completion detection stays scoped, invokes captured-handle `withActions`, and fences settlement by handle, generation, membership, role and checklist lifetime; observed retirement cannot revive an old completion. The lazy setup-link controller uses the same guarded service factory as card copying and retains uncertain-operation retry state. Before dispatch it rechecks the live target; a dispatched operation may finish through normal later checklist steps, including their intentionally absent contract ID, while rejection, earlier steps, another buyer-link target and scope retirement suppress stale work/feedback. Returned-token checks use available current Home metadata without an extra read. Card dates share one formatter with the existing locale/options/local time-zone policy. P13 awaits V01; native clipboard, date/hydration behavior, setup geometry, exact mutation counts and exhaustive progress/retry/response ordering remain unverified.

P14 dynamically imports Home warming after current admitted read readiness and the shared primary paint. The contributor passes its scoped cache/resources and captured handle explicitly to a disposable coordinator; the loaded implementation performs no context lookup or component mount registration. Observation refreshes when the coordinator arrives or its handle changes, preserving the existing articles, input and action triggers. Read readiness publishes even before width measurement; unknown width remains unknown for pagination. Home's existing primary reporter includes admission/read/query/retry revision, so preview success cannot admit stale preparation. The coordinator uses that paint signal plus its existing idle policy, current scope, visibility and interaction guards. Real intersections and client rects reject hidden/disconnected/zero-size/offscreen cards; the no-IntersectionObserver fallback checks layout and viewport rather than treating registration as visibility. Resize and viewport notifications reconcile stationary hover/focus and remove stale promotion. Download/preparation bounds, shared frozen-template warming and the no-idle-per-card-read rule remain. Saved-route help preferences subscribe immediately; other preferences attach for actual support demand, while shared integration status remains early for creation and saved tools. beforeunload is registered only with pending editor/authoring intent. P14 awaits V01; import/order/count/cleanup guarantees and native layout/paint/intersection/intent remain unverified.

The scoped Home browse contributor uses the paginated read’s current input/retry/generation witness before treating search as authoritative or refilling the current visible window. Refills wait for settled text; warming tracks navigation and admission independently so canceled navigation can resume eligible work. These P09 source changes await V01, including the required performance checks; no new tests or measured timing were added.

Bootstrap and live Home/browse directory reads reuse the authorized company record for creator fallback names. Each distinct creator has one request-local profile/enrichment promise, with name and avatar work started together after the profile read. The 24-card Home bound and atomic viewer/cards/setup payload remain intact; this backend change does not implement early-card rendering. P08 awaits V01, and no deployed timing or creator lookup-count guarantee has been checked.
