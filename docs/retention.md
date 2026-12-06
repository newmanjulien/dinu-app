# Contract retention and cleanup

`wordExports`, `hubspotEvents`, `hubspotQuotePushes`, and `operationReceipts` each own bounded operational lifetimes without secondary proof-chunk or compaction layers. See the [data model](data-model.md#email-caches-and-maintenance) for schema ownership.

## Separate clocks and holds

| Owner or obligation                                      | End condition                                                                                                                                                                                          |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `operationReceipts`                                      | Ordinary operations: 24 hours, pruned daily with a fixed cutoff/shared budget. Template creation fences: company lifetime. Both survive individual contract deletion and are wiped on company erasure. |
| Local Word download (`wordExports`)                      | 1 hour from commit plus 15-minute physical read grace (`EXPORT_TTL_MS + EXPORT_READ_GRACE_MS`)                                                                                                         |
| HubSpot Word attachment hold (`hubspotEvents`)           | Up to 30 days from commit (`EXPORT_ATTACHMENT_RETENTION_MS`); positive File upload confirmation ends it early                                                                                          |
| HubSpot Quote private HTML (`hubspotQuotePushes.fileId`) | 30 days from commit (`hubspot/quotes:expire` indexed payload pass); canonical dedup fences and provider facts survive for company lifetime                                                             |
| HubSpot Quote `providerFailure` diagnostics              | 30 days from capture (`hubspot/quotes:expireFailure` row-fenced deadline), retained while push remains unresolved (`unknown`/`dispatched`/`verifying`/`attention`)                                     |
| Buyer activity openings & receipts                       | 30 days from acceptance (`buyerActivity.expire`)                                                                                                                                                       |
| Unadopted storage (`pendingUploads`)                     | Five-minute adoption deadline; fifteen-minute ephemeral expiry discovery, or earlier action failure/company/account cleanup                                                                            |
| Pending template DOCX uploads                            | 90 days from upload (`templateSetup.expirePending`)                                                                                                                                                    |
| Frozen `templateVersions` & source chunks                | Company lifetime (never unfrozen when contracts are deleted)                                                                                                                                           |

## Word export expiry

`exports/contracts:expire` is enqueued by fifteen-minute ephemeral maintenance, paging `wordExports` by `by_expiresAt` (20 rows / 1 MiB per pass). Once a row's local download window and any active HubSpot attachment hold plus 15-minute read grace elapse, expiry clears `fileId` and deletes that owner's exclusive blob from `_storage` atomically (`ctx.storage.delete`). Confirmed HubSpot File uploads call `releaseAttachment`, clearing `hubspotEvents.attachmentUntil` so the blob retires after the local download window and read grace.

## HubSpot Quote payload and diagnostic expiry

`hubspot/quotes:expire` is enqueued by fifteen-minute ephemeral maintenance: its payload pass removes private HTML storage files after 30 days (skipping rows with an active worker lease) while preserving `canonicalKey`, `fingerprint`, `quoteId`, `url`, `state`, and operator recovery evidence for company lifetime. Conclusive transitions (`verified`, `rejected`, or `retired`) schedule `hubspot/quotes:expireFailure` at the diagnostic deadline, or immediately if that deadline has passed. The job checks the row ID, current deadline, conclusive state and absence of active ownership; superseded timers do nothing. Unresolved evidence remains retained, and later conclusion schedules expiry again. There is no diagnostic index or diagnostic scan.

## Contract and company deletion

Logical contract deletion (`contracts.remove`) immediately revokes `buyerLinks.currentView` (`null`), removes the `contractDirectory` row, clears `contractBuyerRefreshes` and deletes `contracts` with its embedded HubSpot association, and creates a generation-fenced `cleanupJobs(kind: contract)` worker.

`platform/cleanup:clean` uses the shared contract-tree drainer to remove child records in bounded phases (`deliveries`, `buyerLinks`, `buyerActivity`, `discussions`, `exports`, `hubspotQuotes`):

- Preserves `wordExports` rows whose HubSpot attachment upload is still pending/working/uncertain/blocked (their bytes expire under `exports/contracts:expire`).
- Cancels queued `hubspotQuotePushes` after any running lease ends; retains already-dispatched/conclusive Quote rows and `hubspotEvents` so canonical provider history survives.
- Cancels and drains `discussionCleanupJobs` before discussion children, then removes `contractCounters`. Empty discussions preserve visitor numbering until this erasure; rate-limiter refill state has no app owner rows or reset-on-delete.
- Preserves `operationReceipts` across single-contract deletion so creation, HubSpot deal, and Quote replay fences remain intact until their 24-hour TTL; template-item creation fences remain for company lifetime.

Company deletion drains in-flight contract jobs before live roots, replaces live roots with child jobs atomically, and erases remaining tenant/provider/history owners, receipts, exports, quote pushes and stored files across bounded shared-budget phases without deleting external records previously written in HubSpot or Cal.

## Invitations and contract email

`invitations` expires after seven days. A bounded fifteen-minute maintenance pass flips pending rows to expired and fails inline sends still sending after five minutes. Expired rows remain available to Team for explicit resend/revoke; resending reuses the row and rotates its hash/generation. Acceptance enforces expiry before maintenance runs. There are no per-row invitation expiry or email recovery jobs, and no durable plaintext token. Company cleanup deletes invitation rows; stale inline outcomes are fenced by missing rows and generations.

Contract-only `emailDeliveries` retains event/outcome history for company lifetime, with current review references and cleanup ownership. Four-worker Workpool completion and indexed due-row recovery replace +60-second heartbeat timers. Native pending/running work remains owned; missing completion after dispatch becomes uncertain. Only provably failed decisions retry automatically (three attempts maximum); uncertain approval retry requires its ten-minute cooldown and explicit user action. Contract/company cleanup holds only live provider dispatches and cancels queued work.

## Discussion invalidation progress

`discussionCleanupJobs` survives until its criterion scan and pending message drains finish. Small invalidations (at most four eligible threads with sufficient headroom) drain inline; larger or budget-limited work owns durable criterion chunks, a content-revision cutoff, cursor, pending thread IDs and generation. Four-thread/native-byte-limited scan pages advance only after every row is evaluated; budget-limited messages retain their durable owner until deletion. Newer comments remain outside the old scan, and empty counters preserve visitor numbering.

Scheduled workers are generation-fenced. The existing ten-minute recovery sweep discovers due jobs through an index and a bounded, fixed-cutoff recovery pass; active native work is preserved, while failed/missing work gets a new generation. Contract/company erasure cancels and removes jobs before messages, threads and counters. There is no extra cron or scheduler-only cleanup payload.

## Maintenance and deletion fences

Four crons own recovery (ten minutes), ephemeral state (fifteen minutes), daily receipts/activity (03:00 UTC) and Clerk account reconciliation (05:00 UTC). Family workers retain their bounded continuations; byte deadlines and admission rules are unchanged. Word bytes may now wait for the next fifteen-minute maintenance pass instead of the former five-minute pass.

Account/company tombstones are permanent and independent of their active `cleanupJobs`. Completed jobs disappear; company-indexed tombstone holds retain unresolved account ownership anchors. Reversible company pauses retain setup, while permanent cleanup or a live successor releases the hold. Local recovery is independent of Clerk configuration and preserves active native work, generations, cursors and fixed due cutoffs. Stale pre-Clerk holds receive targeted checks between daily audits; each provider HTTP request and response read aborts after 25 seconds. R04 source-reviewed this implementation and repaired Clerk list/count handling and email row recovery isolation. T04 passed the existing automated suites and type checks; whole-erasure, native budget and provider behavior remain unverified.

## Pending storage and avatars

All avatar, DOCX-source, seller Word, buyer Word and HubSpot Quote storage writes register company/profile-owned `pendingUploads` claims through one shared helper. Successful commits consume the claim atomically; successful reuse discards only new unadopted bytes; direct buyer Word downloads discard their pending blob once streamed (with the 5-minute TTL fallback if aborted mid-flight). Action failure cleanup is pending-only and catches its own failure, preserving a successful commit after a lost response and the original error. Expiry uses fixed-cutoff 25-row/1 MiB pages with zero-delay continuation and no storage-wide scan. Company/account cleanup drains its indexed claims. Adopted originals retain their 90-day pending-source or company lifetime; Word attachment/download and Quote/provider lease holds are unchanged.

Avatars use authenticated `POST`/`OPTIONS /avatars/upload`, a streaming 2 MiB cap, allowlisted `httpCors` (`APP_URL` + optional `CORS_ALLOWED_ORIGINS`) and JPEG/PNG/WebP/GIF/AVIF signature detection. Fresh commit authorization, pending adoption, avatar replacement and old-file deletion share one transaction. The client bounds token/upload/response waiting to thirty seconds and aborts on route disposal or admission/session retirement.

A process stop between storage creation and pending registration can leave an unregistered blob despite best-effort failure deletion; the registry cannot discover that window. Native crash/expiry/adoption behavior and browser image rendering remain unverified.
