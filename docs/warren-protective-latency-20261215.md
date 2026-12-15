# Warren protective exit: critical-path repair

## Incident and root cause

The December 15 09:17 UTC Warren position entered successfully but its later
protective exits repeatedly expired or failed the final exact-row fence. An
exchange acknowledgement is not a fill, and historical no-send attempts must
not be resent or erased. This change repairs future execution, not history.

The protective RESERVE and MARK advisories each called the full cash/history
reader even though their predicates use only positions, orders and exact fees.
Those unused balance requests entered the real member-wide 1.2-second balance
quota. The original BRTI observation has only three seconds of life. Sequential
book, cash, database setup and custody round trips spent that budget before
signing. Reconciliation's separate five-second economic proof could also expire
while an independent public book/fee read was unnecessarily serialized behind it.
A valid worker could age its five-second heartbeat while doing this real work.

## Runtime scope

Only `src/lib/warren-runtime/v1` changes financial/execution behavior. Champion's
executor, exit sender, ledger, strategy and policy files are unchanged. A typed
inventory-only reader performs all six current/archive groups, all pagination,
fill-before-order ordering, scope checks and bounded cancellation. It has no
cash field and cannot be converted into a financial snapshot at runtime.
Cash reconciliation and financial preparation still read and prove actual cash.

Fresh exact book/fee evidence runs concurrently with account reconciliation;
both drain, and reconciliation must succeed before capturing the new held
thesis. Held BRTI/market and its exact orderbook are fresh independent peers.
Each original observation timestamp survives unchanged. Fee authorization's
independent FINAL capture overlaps MARK but is consumed only after a confirmed
marker and a fresh locked approval with the original authority fingerprint.

Read-only SQL setup commands are batched with checked command tags. Ordinary
held MVCC observations avoid empty transactions; locking reads and immutable
journal writes retain their bounded dedicated transactions. Held custody joins
the same exact lease/credential, owned position and sealed journal predicates
under the original locks, with HMAC/canonical/quantity checks unchanged.

Inside financial preparation, Warren may record genuine progress on its exact
still-current lease. It first acquires that lease NOWAIT, then checks the old
heartbeat against database time in a SECOND statement. Expired, released,
foreign, changed, killed or contested leases cannot be revived. STOP stays
STOP. Failure rolls this heartbeat back with preparation. No source, quote,
fee or economic-proof timestamp changes; no freshness limit increases.

Venue read tickets and concurrency are shared platform custody, not strategies.
The fork now imports the exact pinned quota and lane modules used by the shared
Kalshi signer instead of creating incompatible AsyncLocalStorage/WeakMap stores.
The shared source files themselves are unchanged. The manifest pins these two
bridges, and regression tests prove a single prepaid debit, fresh identity
checks, six one-use credits and a shared concurrency limit.

## Qualification

The native fixture uses a fresh disposable PostgreSQL instance, credential-
stripped processes and loopback-only egress. It emits authenticated synthetic
BRTI events, verifies RSA order signatures, observes the actual raw transport,
and applies real elapsed GET/SQL delay without changing evidence timestamps.
It exercises the complete original UNKNOWN-economic-discharge history, new
Warren entry, one reduce-only IOC exit, real ledger reconciliation and restart.
No production orders or transfers are part of these tests.

Required matrix (PostgreSQL 16 and 17): 100ms GET/25ms SQL for both monetary
policy modes; 200ms GET/25ms SQL; 100ms GET/40ms SQL; and forced 3100ms scheduling
stall after financial PREPARE COMMIT. The stall must submit zero exit orders,
retain the actual position and produce audited no-send cleanup. Valid cases
must reach signed transport while their original BRTI age remains below 3000ms.
A measured pass is not a promise that arbitrary venue/database latency will fit:
longer delays still refuse transmission rather than weaken freshness controls.

Additional tests cover incomplete archives, malformed/repeated cursors, foreign
scope, rate limits/no retry, cash/inventory type separation, cancellation,
transaction setup tags, STOP preservation, exact lease contention and real
expiry AFTER a row lock. Existing partial-fill, no-send, ambiguous transport,
owner selection, uncertainty, accounting and restart cases remain mandatory.

## Deployment and rollback

No schema/data migration, frontend API change, owner approval, stake change,
credential update or historical accounting mutation is required. Deploy the
merged backend image with existing platform release pins set to the verified
merge SHA through the normal reviewed release procedure. Preserve independently
configured Warren read-optimization flags. Keep automatic startup and automatic
transfers off unless separately authorized by their existing protocols.

Before release, confirm stopped/flat accounts and completed CI on the exact
candidate. After release, verify compiled SHA, health and all release pins.
Owner ARM/START and any live-order observation remain separate from this change.

Rollback: stop new entries using normal owner controls, reconcile any exposure,
and restore the prior qualified image and its matching release pins. Never
reset UNKNOWN markers, delete events, clear reserves by hand, or retry a possibly
submitted order. The old image retains the latency defect and is not a fallback
that qualifies Warren for unattended operation.
