# Cookies and activity

Visible buyer page openings and clause actions are recorded automatically. There
is no consent banner, Allow/Decline control, or tracking-choice storage. Clause
activity is stored in Convex, never in cookies or a persistent client journal.
Browser recognition is approximate, not a person count. Verified members of the
contract's company are included, including while previewing the buyer view, with
You or Colleague tags relative to the person reading Recent activity. Signed-out
sellers cannot be distinguished from buyers.

## App cookies

All app-owned server cookies are managed centrally in `src/lib/server/cookies.ts`:

- `dinu_layout_v1`: a bounded client-readable UI hint cookie (`role`, `templateReady`,
  `setupIncomplete`, no `localStorage` mirror) used strictly to prevent Frame-0
  layout shift on `/contracts` while Clerk/Convex hydrate. It carries zero
  authentication or authorization authority.
- `dinu_content_v1`: a bounded (3,000 encoded bytes, up to 3 scope groups / 24
  records) advisory cookie of opaque source/version cache hints so SSR can omit
  already-cached immutable prose on reload (`P38`). It carries no buyer tokens,
  names, or document text and grants no access authority.
- `dinu_buyer`: a single host-only `HttpOnly` `SameSite=Lax` cookie (`Secure` on
  HTTPS, `Path=/`, 180-day lifetime) storing an opaque 256-bit random token. It
  is minted on SSR when a valid buyer link loads for a buyer audience (not for
  invalid links or same-company seller previews), with an on-demand fallback on
  discussion viewer bootstrap if cleared mid-session. It is never exposed to
  client JS, never accepted from client request bodies, and never stored raw in
  Convex.
- `hubspot_oauth`: a ten-minute `HttpOnly` `SameSite=Lax` cookie (`Secure` on
  HTTPS, `Path=/api/hubspot/callback`) storing `<purpose>:<state>`. Callback
  responses never delete the cookie, avoiding an older response erasing a newer
  attempt. Backend OAuth state stays single-use and fenced to account, company,
  purpose, and installation generation.

Clerk owns authentication cookies (`__session`, `__refresh`, `__client_uat`,
`__clerk_*`). Application code inspects Clerk cookie presence exclusively through
`src/lib/auth/clerk-cookies.ts`, which ignores Clerk's signed-out
`__client_uat=0` marker.

## Buyer identity, activity, and discussions

`/api/buyer/activity`, `/api/buyer/discussions/viewer` (which ensures `dinu_buyer`),
and `/api/buyer/discussions` (writes only, requiring an existing `dinu_buyer` cookie)
share one trusted server ingress boundary (`X-Buyer-Ingest-Secret`, verified in constant
time): client JSON bodies carry untrusted payloads only, while server-verified metadata
(`X-Buyer-Browser`, `Authorization`, `X-Buyer-Device`, `X-Buyer-City`) is forwarded in
headers. Buyer Word downloads bypass SvelteKit and POST directly to Convex HTTP
`/buyer/download` under allowlisted CORS and `wordExportBuyer` rate limiting.

Convex derives independent, contract-scoped SHA-256 keys from `X-Buyer-Browser`
using distinct domain prefixes:

- Activity visitor key: `sha256(['activity', contractId, browserToken])`
- Discussion author key: `sha256(['discussion', contractId, browserToken])`

This isolates activity and discussion identities across contracts and across
tables without storing raw cookie values or bounding the number of contracts in
a cookie.

Both endpoints use the same 3-state Clerk credential resolver
(`anonymous | account | unknown`):

- Same-company members are recognized in activity (`You`/`Colleague`) and
  blocked from commenting from the buyer view.
- Unrelated-company accounts are treated as ordinary browser-scoped buyers in
  both activity and discussions.
- Uncertain account verification (`unknown`) returns retryable HTTP `503` rather
  than silently downgrading a company member to anonymous.

With cookies blocked, activity derives an ephemeral per-opening key
(`sha256(['activity-ephemeral', contractId, openingId])`) so the page's opening
and clause clicks still group into one visit while sharing one per-contract
ephemeral quota bucket (`${contractId}:ephemeral`). Discussion writes require
`dinu_buyer` and return HTTP `409` if cookies are blocked.

Activity groups page openings into visits for the same `visitorKey` and
contract, or the same verified company profile and contract. Internal profiles
never share visits with anonymous browsers or other profiles. Account changes
discard queued deliveries; the backend rejects attempts to change an opening's
company link or recorded profile. An opening within 30 minutes of the last
meaningful activity joins the existing visit; a later opening records a return.
Returning within 30 days of an active visit preserves the visitor number; after
30 days of inactivity, prior rows expire and a new visitor number is allocated.
Refreshes and extra tabs retain separate delivery IDs without adding visible
opening rows. Trusted scroll, pointer, and key events report activity at most
once per minute while visible; clause clicks also update the inactivity clock.
Background polling, visibility changes, and an idle open tab never create
returns or extend activity.

A visit retains the normalized city from its first accepted opening's
`x-vercel-ip-city` request header, forwarded through secret server intake.
Missing or invalid city is omitted; no raw IP address is stored. Receipts
witness distinct clause membership within a visit; repeated events on one clause
count it once. Admission includes unchanged template summaries and released
contract alternatives, while unreleased contract-only alternatives remain
inaccessible. A late clause click cannot invent a return. Display times are
server recording times, not claims about exact action times. The panel shows up
to two rows from the newest ten unexpired visits; an old visit's late clause
action does not move it into that set.

Each visit and its page openings/children expire logically 30 days after the
visit starts; later clicks never extend that deadline. Live seller reads
(`buyer.activity.recent`, filtered client-side against `expiresAt` with a local
display clock) and write admission enforce expiry. Indexed daily cleanup physically
retires expired rows in bounded batches. Contract/company deletion removes all
activity and limiter owners. Current account-linked openings and receipt
children are removed during account deletion even when the company survives.
Discussion content follows its separate ownership policy.

Delivery uses bounded memory only (50 queued events, four attempts, two-minute
age), stable IDs, `429 Retry-After` handling, and a small keepalive departure
flush. Switching links or losing eligibility cancels both the ordinary request
and its retry wait. Short-lived component limits cover visitor/link/company
activity (`activityVisitor`, `activityLink`, `activityCompany`) and separate
discussion budgets (`discussionActor`, `discussionCompany`). Origin checks are
browser CSRF checks, not proof of a human.

Support videos show an app-hosted poster and Play button when the support dialog
opens. The poster preloads after primary content paints. Launcher intent or
modal opening may preconnect to the privacy-enhanced YouTube origin; the iframe
and playback load only after Play is activated. Closing the dialog or
completing a booking destroys the iframe; reopening returns to the poster.

ClerkJS is pinned centrally; browser and direct backend SDK telemetry are
disabled. Set `PUBLIC_CLERK_TELEMETRY_DISABLED=true` for svelte-clerk middleware
in each deployed application environment, including development. Help/widget
dismissals are scoped to membership or buyer contract, with storage-failure
fallbacks.
