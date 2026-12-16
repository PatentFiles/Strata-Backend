# Warren incident review — 2026-12-16

Source: the owner's 12-hour CSV export ending 13:43:54 UTC.
File SHA-256: cc71bea91090c135cc3ffd775747617d130add7c10a22cc32b32fa7055c29051.
The actual exported observations cover 12:59:34.665–13:39:07.423 UTC: 951 decision
records, zero submitted orders and zero fills. Counts: 934 PASS, 15 ERROR,
one QUALIFIED and one BLOCKED. Historical rows are not rewritten.

## Evidence-supported findings

* One Warren DOWN SCOUT at 52 cents qualified at 13:30:19.915 UTC.
  Its exact source failed readback before PREPARE submitted an order.
  The generic `production_source_not_qualifying_champion` combined a null
  source with strategy qualification; the stored record does not identify
  which readback condition failed. It does not prove Champion misrouting.
  The stored source had Warren identity, correct parameter digest, a valid
  delayed crossing, and 1,181 ms age at rejection; no related intent or
  price-refusal receipt exists. The shared live BRTI publisher's historical
  custody/continuity state was not retained for that read. Do not claim that
  age, other developers or a particular missing check caused the rejection.
* Three quote refusals elapsed the 15-second confirmation window by 41–47 ms.
  Each quoted price was already above its signal cap. These are no-entry
  observations, not failed fills or demonstrated lost profit.
* One fresh near-close book had zero YES levels and 253 NO levels, 5,093 ms
  before close. Missing liquidity is not a malformed order.
* One provider HTTP 429 was followed by ten local-cooldown observations.
  The public reader already withheld extra HTTP reads, but the worker still
  opened a BTC waiter and repeated generic evaluation errors each tick.

## Changes, strictly in the versioned Warren runtime

Keep original admission predicates, reference prices, deadlines, owner scope,
producer seal, ledger and one-use order rules. Do not resubmit the historical
source or reset a consumed source/market to force another order.

* Add allowlisted exact-source readback diagnostics so missing custody,
  altered bytes, expiry, identity mismatch and live-BRTI invalidation do not
  collapse into a misleading Champion label.
* Show elapsed strategy windows and valid missing entry liquidity as PASS,
  preserving original quote times and per-side depth counts. Wrong-market,
  malformed and stale input remains rejected.
* Respect the original provider cooldown using a monotonic per-worker wait.
  Skip redundant BTC subscriptions and public feed attempts during it.
  Resume with new consecutive observations; never cache or redate a price.
  Keep the initial 429 visible and keep reconciliation/protective exits outside
  this new-entry wait.

No Champion runtime, strategy thresholds, stake, database schema, maintenance
controls or financial history is modified. Tests use only disposable native
PostgreSQL and controlled fixtures. They cannot guarantee provider uptime or
prove the unknown historical source rejection's underlying cause was repaired.

## Qualification / deployment

New incident regressions run in the required Warren PG16/PG17 matrix alongside
the complete existing acceptance, protective-exit and uncertainty tests.
Keep production unchanged until exact-head CI passes, and immediately recheck
all workers, positions and pending financial operations before deployment.
Record the exact main and deployed SHAs separately. For rollback, return to
the previous verified image with matching release pins; this change has no
database migration and no customer-state rewrite.
