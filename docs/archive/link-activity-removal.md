# Current activity model

The strict application retains `buyerActivityOpenings` (keyed by domain-separated `visitorKey`), receipt-backed distinct-clause witnesses, `buyerActivityCounters`, required server `acceptedAt`, verified profile/city attribution, and 30-day expiries. It removes raw link-open/visit/browser/stat tables, historical clause membership, copied-link membership facts, old cleanup phases, former buyer quota names, and the projection callback.

Activity intake commits opening/receipt/count changes atomically. Current limits remain `activityVisitor`, `activityLink`, `activityCompany`, `discussionActor`, and `discussionCompany`. Owner writes are throttled; daily owner expiry waits a half-refill grace to preserve the full refill guarantee. Seller activity is a bounded live query, with display-clock expiry filtering and daily physical cleanup.

A single server-owned `HttpOnly` cookie (`dinu_buyer`) backs both buyer activity and buyer discussions via independent contract-scoped hashes in Convex. See [current policy](../cookies-and-activity.md) and [data model](../data-model.md#buyer-link-activity).

The current release requires a fresh database (or cleared `buyerActivityOpenings` / `buyerActivityQuotaKeys`) and matching backend/frontend. See [deployment](../deployment.md).
