# Terminal zero-fill recross: orders-disabled qualification

Run the self-contained reference model with `node docs/qualification/terminal-zero-crossing-reference.mjs`. It is not an entry implementation or production test.

## What was reproduced

The first 50¢ IOC had a terminal zero fill. The later, distinct 46¢ YES crossing qualified but never created an intent because the account/market slot was already consumed. No executable book snapshot is available for that attempt. The market settled NO; the case tests admission, not profit or fill probability.

## Required native integration coverage

- Keep the original source, intent, exchange receipt and accounting history immutable. The pre-intent price-refusal generation is not applicable to a prior exchange order. The current source guard and intent uniqueness intentionally reject a second entry; neither should simply be removed.
- A distinct, versioned policy must be opt-in and fail closed. Exercise the source claim, immutable readback and locked PREPARE together in native PostgreSQL. Use existing signed account/order/fill reconciliation for positive terminal zero proof bound to the original order; missing, stale, 404, UNKNOWN, partial fill, outstanding reserve, or any open exposure cannot qualify.
- Replay a different, still-fresh crossing only after valid zero proof. Exercise the actual worker with all order transport intercepted. Verify exactly one second candidate, no third, no duplicate through concurrent observers or restart, no extra send of the original intent, and no change to the stake, fee, limit, HOLD, or freshness checks. Test both fee paths and ensure the existing policy still rejects the same case.
- Keep this separate from #492 sizing and #494 archived EXIT history. No production writes, live integration, or rollout approval are included here.

### Interaction with the existing pre-intent price-refusal path

Add a separate regression in which source generation one produces a price refusal without posting, source generation two produces the first actual IOC, that IOC is independently verified terminal zero, and another crossing arrives. The initial recross release must keep this case blocked unless separately qualified; do not increase the source-generation limit or count source observations as financial intents. The current native baseline test covers the ordinary first-IOC-zero path only.

### Real account lock and rollback controls

The scratch claim serializes contenders on a synthetic approval row; that is not the production account lock. In the actual worker fixture, hold the real account lock in session A and stage a candidate in session B. Commit STOP or a newer signed reconciliation revision with pending exposure before releasing A. B must recheck current lease, account revision and immutable signed evidence against its sealed new crossing after acquiring the lock, refuse without consuming the successor or sending anything, and preserve the existing intent. Inject rollback after tentative admission but before the new immutable intent commits; a later valid contender must not be blocked by an orphan claim. Once an intent commits with UNKNOWN, refuse further attempts. A distinct synthetic identifier alone is not a fresh crossing.
