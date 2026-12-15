# Warren runtime isolation V1

## Implemented boundary
Warren is a reviewed source fork of backend baseline 3d2be1a4a820cf80c633be7d72a7525e1a7edf49,
under artifacts/api-server/src/lib/warren-runtime/v1. It owns its supervisor,
executor, protective-exit sender and recovery code, account ledger implementation,
price/fee/cash-risk calculations, entry and exit classifier, and in-process state.
Champion continues on its existing implementation. Warren compatibility exports
point into the fork, not to Champion's live parameter object.

The trusted router loads the selected bot from the exact authenticated owner and
execution account. Neither request JSON nor a client-provided bot ID selects an
engine. Both factories recheck this route before signer use and before lease
claim. Open positions must belong to that bot's immutable entry. STOP targets
the actual running worker even if selection changed. START cannot race STOP,
shutdown, or another engine's pending start for the same account.

## Accounting and custody
No money or financial history is copied. One real Kalshi subaccount has one
canonical cash ledger, database row locks, original intent IDs, and exchange
receipts. Warren's accounting CODE is separate; account conservation and global
emergency controls are not duplicated or bypassed. Selection remains stopped-and-flat.
Simultaneous strategies sharing that same exchange position are not enabled.

## Shared platform boundary
The manifest explicitly names and hashes authenticated BRTI publication, venue
credential/rate-limit adapters, owner cancellation context, deployed identity,
logger, and database pool configuration. These are platform trust/input services,
not shared strategy implementations. Dependency upgrades, database migrations,
shared infrastructure changes and releases still require BOTH-engine regression
qualification. This is source/module/state isolation, NOT separate machines or
independent availability guarantees.

## Future edits
Edit only the intended engine. Never regenerate Warren during a build. The
freeze script requires an explicit baseline and refuses to overwrite a snapshot.
Warren changes require reviewing the diff and updating the manifest's fork hashes;
original source hashes remain immutable provenance. Shared-boundary drift fails
CI, requiring an explicit dual-engine review rather than silently changing Warren.
The required Backend release gate includes the frozen-runtime PG16/PG17 matrix.

## Deployment
The six optional execution read-optimization flags have independent
STRATA_WARREN_* names in sharedPersonalTradingControls.ts. Before deployment,
copy the verified current boolean settings into those names if preserving those
optimizations; never inherit future Champion flags implicitly. All existing
release pins and owner consent remain mandatory. This patch submits no orders,
starts no workers, grants no approval and performs no schema migration.

## Qualification and rollback
Local tests cover owner selection, STOP/start races, unknowns, foreign/mixed
positions, frozen imports, signed no-send/ambiguous transport, partial exit and
cash reconciliation, duplicate events, settlement and restart. Run:

    pnpm --filter @workspace/api-server test:warren-buffett
    node scripts/run-v13-disposable-postgres.mjs --warren-runtime-isolation ledger

Run every CI matrix case before production. To roll back, stop and reconcile each
affected account, restore the prior reviewed backend commit and matching release
configuration. Do not delete ledger records, change reserves by hand, or replay
an uncertain order. This refactor does NOT certify the previously observed live
BRTI protective-exit latency defect as fixed; that requires a separate measured,
production-shaped qualification.

The subsequent critical-path repair is specified and qualified separately in
`warren-protective-latency-20261215.md`; it preserves this isolation boundary.
