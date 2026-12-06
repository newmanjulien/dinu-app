# Backend function paths

Convex endpoints follow `src/convex/<domain>/<module>.ts`, with pure helpers in `lib/`.
Moving endpoint files changes their deployed function names. No deployment or scheduled-job migration was performed during the reorganization. Existing scheduled jobs retain their original names; account for pending jobs before deploying these moves. Cron and scheduler references in source use the new names.

## Scheduled targets

This inventory includes direct scheduler targets, cron targets, and recovery probes.

| Before                                             | After                                                    |
| -------------------------------------------------- | -------------------------------------------------------- |
| `accountDeletion:clean`                            | `accounts/deletion:clean`                                |
| `accountDeletion:resume`                           | `accounts/deletion:resume`                               |
| `authoringValidation:certify`                      | `templates/authoringValidation:certify`                  |
| `buyerActivity:expire`                             | `buyer/activity:expire`                                  |
| `buyerActivityQuota:expire`                        | `buyer/activityQuota:expire`                             |
| `clerk:reconcile`                                  | `accounts/clerk:reconcile`                               |
| `clerk:reconcileCompanies`                         | `accounts/clerk:reconcileCompanies`                      |
| `clerk:resolveDeleting`                            | `accounts/clerk:resolveDeleting`                         |
| `companyDeletion:clean`                            | `accounts/companyDeletion:clean`                         |
| `companyDeletion:resume`                           | `accounts/companyDeletion:resume`                        |
| `companyInvitations:expire`                        | `accounts/companyInvitations:expire`                     |
| `contractCleanup:clean`                            | `contracts/cleanup:clean`                                |
| `contractCleanup:resume`                           | `contracts/cleanup:resume`                               |
| `contractEmail:send`                               | `contracts/email:send`                                   |
| `contractExports:expire`                           | `exports/contracts:expire`                               |
| `csmBookings:send`                                 | `csm/bookings:send`                                      |
| `discussionInvalidation:continueDeleteAffected`    | `discussions/invalidation:continueDeleteAffected`        |
| `discussionInvalidation:drainThreadMessages`       | `discussions/invalidation:drainThreadMessages`           |
| `emailDeliveries:recover`                          | `email/deliveries:recover`                               |
| `emailDeliveries:resume`                           | `email/deliveries:resume`                                |
| `hubspotCleanup:expireStates`                      | `hubspot/cleanup:expireStates`                           |
| `hubspotDelivery:pump`                             | `hubspot/delivery:pump`                                  |
| `hubspotQuotes:expire`                             | `hubspot/quotes:expire`                                  |
| `hubspotQuotes:pump`                               | `hubspot/quotes:pump`                                    |
| `hubspotRecipients:refresh`                        | `hubspot/recipients:refresh`                             |
| `hubspotUninstall:progress`                        | `hubspot/uninstall:progress`                             |
| `hubspotUninstall:recoverProvider`                 | `hubspot/uninstall:recoverProvider`                      |
| `hubspotUninstall:removeProvider`                  | `hubspot/uninstall:removeProvider`                       |
| `hubspotUninstall:resume`                          | `hubspot/uninstall:resume`                               |
| `operationReceipts:pruneExpired`                   | `platform/operationReceipts:pruneExpired`                |
| `recovery:sweep`                                   | `platform/recovery:sweep`                                |
| `storageOwnership:cleanOrphanFiles` (removed; I10) | `platform/storageOwnership:expire` (pending claims only) |
| `storageOwnership:discardFile`                     | `platform/storageOwnership:discardFile`                  |
| `templateSetup:expire`                             | `templates/setup:expire`                                 |
| `templateSetup:expirePending`                      | `templates/setup:expirePending`                          |

## Current CSM scheduler targets

The I01/I02 redesign removed the historical CSM scheduler targets listed in old
reorganization inventories. Current targets are all in `csm/bookings`:
`send`, `reconcileInBackground`, `refreshAvailabilityInBackground`,
`expireAvailabilityRefresh` and `completeBooking`. The fresh-database cutover
includes no forwarding wrappers for removed targets. Actual deployed pending
jobs require separate target inspection before release.

Owner recovery also schedules `accounts/deletion:resumeRecoveredCompany` to
release held account cleanups in bounded company-indexed batches. Normal
`accounts/deletion:clean` jobs retain generation ownership of profile erasure.

HubSpot events and Quotes now continue through `hubspot/delivery:completed` and
`hubspot/quotes:completed`; their wake endpoints were removed. OAuth start is
`hubspot/oAuth:start` as a mutation, with reservation in its supporting helper.
Quote diagnostics expire through the row-fenced `hubspot/quotes:expireFailure`;
`hubspot/quotes:expire` retains only its bounded payload pass.

`hubspot/deals:list` owns bounded eligible default browsing (up to five provider
pages), cross-checking each page through `hubspot/deals:pageEligibility`. Clients
capture `expectedConnectionId` and explicitly request any remaining cursor.
`exports/word:generate` and `hubspot/quoteActions:push` share prepared-destination
health preflight; `hubspot/deals:check` retains editor/review health observations.
Approval endpoints remain mutations.
