# Production releases

The current backend/client model requires a fresh database and matching frontend. No inventory, reset, re-seed, or deployment was performed during the master-plan implementation. The former preservation cutover and compatibility gates are retired; there is no runtime migration or old-client compatibility path.

The [2026-11-06 reset record](archive/production-data-reconciliation.md) is historical evidence, not proof of current target state. [Current architecture](data-model.md) describes the strict schema. Provision/reset and seed the intended target as part of a separately authorized release, reconcile any external provider work, then publish matching backend/frontend and reload clients.

After the release gates are cleared, push to `main` to release Dinu. Vercel builds the website and deploys Convex from
the same checkout. Automatic deployments from other branches are disabled by
`vercel.json`. Vercel's project-level **Preview Deployments** setting is also
disabled, covering branches that do not yet contain this configuration.
Existing previews remain available. Keep the release configuration on development
branches too; manual production deployments are still possible and should be avoided.

## Production configuration

| Service      | Production target                      |
| ------------ | -------------------------------------- |
| Vercel       | `dinu-app`, production branch `main`   |
| Website      | `https://app.dinu.co`                  |
| Convex       | `befitting-lyrebird-846` in `dinu-app` |
| Clerk        | `ins_3LFqe1zQR22UO50Z6le0kuij55b`      |
| Clerk issuer | `https://clerk.app.dinu.co`            |

Local development selects `dev:disciplined-squid-496` in `.env.local` and uses
Clerk issuer `https://expert-seal-1242.clerk.accounts.dev`. Its deletion webhook is
`https://disciplined-squid-496.convex.site/clerk/webhook`. Keep development and
preview Clerk keys separate from the live production keys.

The target constants in [`scripts/ops/check-deployment.mjs`](../scripts/ops/check-deployment.mjs)
are shared by both release phases. Convex URLs and the Clerk issuer are derived there.

Vercel **Production** needs these variables:

| Variable                       | Value                                                                                    |
| ------------------------------ | ---------------------------------------------------------------------------------------- |
| `CONVEX_DEPLOY_KEY`            | Sensitive deployment-scoped production key; needs deployment and environment-read access |
| `PUBLIC_CONVEX_URL`            | Production Convex URL (`https://befitting-lyrebird-846.convex.cloud`) for runtime reads  |
| `PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk Production publishable key (`pk_live_…`)                                           |
| `CLERK_SECRET_KEY`             | Secret for the configured Clerk Production instance (`sk_live_…`), stored as Sensitive   |
| `CLERK_JWT_KEY`                | PEM public verification key matching the Clerk Production instance JWKS                  |
| `BUYER_LINK_INGEST_SECRET`     | Sensitive random secret matching Convex's `BUYER_LINK_INGEST_SECRET`                     |

SvelteKit reads `PUBLIC_CONVEX_URL` at runtime via `$env/dynamic/public`, so it must be
saved in Vercel Production (not relied on solely from `npx convex deploy --cmd`).
`PUBLIC_CONVEX_SITE_URL` is optional and derived from `PUBLIC_CONVEX_URL`; if set on
Vercel, it must match `https://befitting-lyrebird-846.convex.site`.
Never give Preview or Development the production deployment key.

Create the deployment key in the Convex dashboard for the exact target above and
copy it directly into Vercel. The CLI alternative is
`npx convex deployment token create vercel-production --deployment befitting-lyrebird-846`;
its output is a secret and must not be saved in Git or shared in logs.

Convex Production requires `CLERK_SECRET_KEY`, `CLERK_JWT_ISSUER_DOMAIN`,
`CLERK_WEBHOOK_SIGNING_SECRET`, `APP_URL`, and `BUYER_LINK_INGEST_SECRET` for identity,
webhook, link, and buyer-ingress configuration.
Email activation additionally configures `LOOPS_API_KEY`, `LOOPS_INVITATION_ID`,
`LOOPS_APPROVAL_ID` and `LOOPS_DECISION_ID`; see [email delivery](email-delivery.md).
The Clerk secret belongs to the same production instance as Vercel's key; the two
secrets may differ, allowing independent key rotation. Each distinct key is checked
against the expected instance. The issuer matches the table above, and `APP_URL`
is the website origin. Loops secrets stay in Convex; the sender local part belongs
in the template-publisher environment. The current release checker does not
validate Loops IDs, template publication or delivery. Remove obsolete SMTP and
whole-body-wrapper values during authorized email activation. Required checker values
must have no leading or trailing whitespace; their raw values are never trimmed.

During setup, verify the enabled Clerk `user.deleted` webhook destination is
`https://befitting-lyrebird-846.convex.site/clerk/webhook`, and store its signing
secret in Convex. Enable Clerk's native Convex integration on the instance and map
`email` (`{{user.primary_email_address}}`), `email_verified` (`{{user.email_verified}}`),
and `name` (`{{user.full_name}}`) onto default session tokens, as documented in
[Clerk authentication](clerk-auth.md). Clerk's Backend API does not expose default
session-token claim mappings, so `preflight` verifies `CLERK_JWT_KEY` against the
instance's live JWKS instead of checking a legacy `convex` JWT template.

## What happens on a release

Vercel runs the `buildCommand` in `vercel.json`:

1. `scripts/ops/check-deployment.mjs preflight` runs first against Vercel's own
   Production environment and checks `PUBLIC_CONVEX_URL`, optional `PUBLIC_CONVEX_SITE_URL`,
   production keys, instance, domain, Convex environment, matching `BUYER_LINK_INGEST_SECRET`,
   OpenID discovery, and `CLERK_JWT_KEY` against live Clerk JWKS. It does not call the existing
   webhook endpoint.
2. Convex selects the production backend and runs `npm run build` (Svelte/type checks and
   website build).
3. Convex type-checks and deploys the backend, recording the Git commit SHA.
4. `scripts/ops/check-deployment.mjs smoke` checks the newly deployed webhook endpoint.
5. Vercel publishes the website only after the smoke checks succeed.

Configuration or website build failures stop the release before backend deployment.
Convex deployment or subsequent smoke-check failures prevent website publication.
Each checker phase has a 60-second deadline; each request has a 15-second timeout
covering response reading. Independent reads run concurrently and outstanding
requests are cancelled when a check fails. Network failures, timeouts, HTTP 429,
and HTTP 5xx receive at most two retries. `Retry-After` is honored when present;
if its delay cannot fit within the remaining phase deadline, the check fails.
Other HTTP failures and invalid JSON are not retried.

Each phase that needs Convex settings reads them once through the documented
[deployment environment API](https://docs.convex.dev/deployment-api/list-environment-variables).
Missing required values, including secrets, fail the check. Clerk checks use direct
HTTP requests. Diagnostics identify the operation and failure category or HTTP
status; credential values and raw API responses or exceptions are never printed.

The smoke phase sends three `configuration.check` events: one without signature
headers (HTTP 400), one with a well-formed signature for different body bytes
(HTTP 400), and one with the correct signature (HTTP 204). These inert events do
not change application data. Moving them after deployment lets a release repair
a broken endpoint and checks the new code before website publication. The checks
do not inspect Clerk's configured destination or prove delivery from Clerk.
The release does not change Clerk dashboard settings.

Vercel's ordinary Git build queue processes a branch sequentially; intervening
queued commits may be skipped in favor of the latest. Avoid simultaneous manual
production deployments or deploying Convex separately.

## Failures and recovery

The [backend function path inventory](backend-function-paths.md) records endpoint moves and scheduled targets affected by the codebase reorganization. Existing queued jobs retain their original function names.

The authored backend mounts a dedicated `emailPool` Workpool (four workers, automatic action retries disabled) alongside `hubspotInteractivePool`, `hubspotBackgroundPool`, and the native rate limiter (`@convex-dev/rate-limiter`). Invitations run inline in V8 and use the `invitations` schema/API. Convex HTTP endpoints (`/template-setup/upload`, `/avatars/upload`, `/buyer/download`) enforce allowlisted CORS via `env.APP_URL` + optional `env.CORS_ALLOWED_ORIGINS` (`httpCors.ts`). Matching component/API declarations are generated by `npx convex codegen`; local source edits do not activate these changes on a deployment.

The deployments are not atomic. Convex can update before Vercel publishes, and
open browser tabs can still use older frontend code. This incompatible release needs a fresh target and matching clients. Confirm the target and provider/scheduler state before publishing; routine build checks do not establish database readiness.

If preflight fails, fix the named production setting or retry after a transient
service failure, then redeploy the same commit. Do not bypass the checker.
If smoke fails, the log explicitly reports that Convex has already deployed and
Vercel publication is blocked. The previous website is still serving against the
updated backend. Repair the endpoint or configuration and rerun the complete
release. The same recovery applies if Vercel fails to publish after smoke succeeds.

A rollback requires matching code, clients, database, files, and components. Reconcile scheduled work and external provider outcomes before restoring or complete the release forward. Reverting source does not reverse a provider effect.

Local `npm run dev` and `npm run build` are unchanged. Local development continues
to use its existing configuration rather than the production release checker.

Integration content ships with the website from `src/lib/integrations/catalog.ts`; no catalog initialization is required. Before the first static-catalog publication on a target, compare its stored editorial content with the shared code snapshot. Before deploying removal of the former catalog APIs, establish that supported served/open clients no longer need them. If clients remain or their status is uncertain, first publish the static frontend while retaining the old catalog backend/schema, then remove those APIs after client retirement. Legacy stored records need no cleanup for the application to work. See [integration catalog](integrations.md) for the transition and content maintenance.

<a id="backend-ownership-conversion"></a>

## Clean Playbook-only schema and client cutover

The local model stores flat Playbook `concessions[]` and single `review` state directly on `contracts`, auto-syncs `buyerLinks.currentView`, stores anchored buyer-link comments in `discussionThreads`/`discussionMessages`, and uses 2-step `prepare`/`commit` for `wordExports` and `hubspotQuotePushes` with flat 24-hour `operationReceipts`. Materialized contract documents, native change chains, buyer change proposals, `approvalRequests`, `contractOutputs`, and download-acknowledgement journals are removed with no backwards compatibility; deploying to an existing environment requires a clean database reset/re-seed and client reload. Browser storage uses immutable-only disposable caches `dinu:v10` (IndexedDB 21), `dinu:workspace-read:v3` (IndexedDB 10), and `dinu:buyer-content:v2` (IndexedDB 3), plus tab-scoped draft journal `dinu:drafts:v7` (envelope version 1) and bounded `dinu_layout_v1` / `dinu_content_v1` hint cookies. Public Convex APIs standardize on `status` discriminants, `contractId`/`templateVersionId` args, normalized `id`/`createdAt` DTOs, and uniform structured `apiError(code, message)`. See [invariants](invariants.md) for load-bearing cross-layer contracts.

Manual acceptance after database reset and re-seed includes: creating a contract, applying/removing Playbook concessions via `Apply option` / `Remove option`, requesting approval as a rep, approving/declining from left-margin `ReviewTags` as an admin, verifying buyer link auto-sync on zero pending/rejected concessions and contract rename, posting/replying/deleting comments on base text and applied concession text, confirming overlapping concessions silently remove affected comments while unrelated comments survive renumbering, Word download (seller + buyer), and HubSpot Quotes push. Local type/build/tests cannot certify visual/native provider behavior or browser rendering.

Template authoring stores required `authoringGeneration`, `structuralGeneration`, and `validation` directly on `templateVersions`, with `currentTemplate` as a pure `{ companyId, versionId }` pointer; legacy `authoringMigrations` and pointer-clock fallbacks are removed. External integration maintenance retains its own live procedures:

- The CSM redesign now uses `csmBookings` and singleton `calAvailabilityCache`,
  with matching client APIs and a fresh-database cutover. Old Cal attempt,
  appointment, evidence, preparation and erasure-guard tables, historical
  normalization/review endpoints and scheduled drain wrappers have been removed.
  Existing scheduled jobs retain their original names; reconcile the actual
  target before publishing. No compatibility migration or live operation was
  performed during local implementation/review.
- Cal requires actual numeric `CAL_EVENT_TYPE_ID` and `CAL_ORGANIZER_ID`,
  `CAL_API_KEY`, dedicated `CAL_METADATA_SIGNING_SECRET`, and matching delivery-only
  `CAL_WEBHOOK_SECRET`. Setup/support share exactly one native Google Meet
  integration location. Split conferencing and legacy metadata keys are not
  supported. Changing metadata keys or scope changes verification of existing
  associations; rotation continuity is not implemented.
- The sender makes one POST with no slots preflight or conferencing PATCH.
  Ambiguous outcomes stay blocked and use bounded GET-only recovery. The UTC
  server cache fetches configuration before slots and fences concurrent refreshes.
  Signed webhook commits validate numeric scope, strict instants and association;
  local revision/UID/provider-time fences reject stale facts. Completed setup
  qualification and pending uploads survive the end of a call. Release cannot
  be reversed by later cancellation. See [the CSM contract](delegation.md) and
  [pending-template release procedure](assisted-template-setup.md).
- Native Cal configuration, live webhook fields/metadata propagation, scheduler
  behavior, SaaS error timing and browser acceptance remain separate evidence.
  Review completion does not imply automated verification, provider acceptance
  or deployment authorization; use [the architecture ledger](architecture-redesign-plan.md).

Removed contract/receipt migration endpoints are also unavailable: do not invoke
`contracts/lib/state:normalizeBatch`, `contractDefinitions:backfillProposals` or
`platform/operationReceipts:migrateLegacy` from historical procedures. Other
external-delivery release procedures retain their own target and authorization
requirements.

## Verification

Before release, run `node --check scripts/ops/check-deployment.mjs`,
`npm run verify` and `npx tsc --noEmit -p src/convex/tsconfig.json`.
These verify script syntax, the existing lifecycle/performance/integration checks,
frontend/backend type checks and the production build. They do not automatically
exercise release-checker retry, deadline or configuration-failure paths, or native
resource/provider/browser acceptance.

After the first release, verify the Vercel production commit matches the Convex
deployment message and the build log reports both `Production preflight checks
passed.` and `Production smoke checks passed.` in the documented order.
Confirm a subsequent branch push produces no automatic preview deployment.
Manually check login and one backend operation at the production website.
These checks do not certify email delivery, end-to-end Clerk webhook delivery,
or compatibility of every future API change.
