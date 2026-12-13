# Direct first-entry BRTI budget

Review against deployed `795f301f2c2db5d6b0a66b6d655f664a055ffb29`. No migration or new SQL permissions. The read optimization is off until the backend has `STRATA_DIRECT_FIRST_READ_BATCH_SHA` equal to its actual full Git SHA. The active Direct owner-run, native recross, authenticated BRTI, owner and worker pins are still required. No account selector or deployment-specific account identity was added.

## Incident and safety boundaries

For the original 52¢ YES SCOUT, BRTI provider age reached 2,973 ms at the end of signed history and 3,347 ms at the final refusal. The original quote was 3,526 ms old. The original record proves no POST and source refusal. Its generic code cannot distinguish expiry from a concurrent continuity failure. Preserve `production_final_source_changed_or_expired` and its durable no-send handling. The new optional timing field `finalSourceGate` separates invalid continuity or identity, expiry, missing BRTI, an unavailable read and unequal canonical evidence. It never contains event data.

Both PREPARE authority checks remain when the first book is pending. No transaction waits for that pending request while holding the account lock. Each locked authority gate checks the initial facts, proves every economic exit, then reads the remaining IDs and current master and policy facts in one statement. A missing, empty, unproven or over-cap set fails closed. This last read observes master with the remaining IDs, one database round trip earlier than sequential reads. Policy SHARE, account, intent, lease and final monetary locks remain unchanged.

Six first-entry claim and FINAL checks now invoke the same bounded per-receipt SQL verification used by PREPARE. Each invocation uses a new statement. There is no proof cache across calls or across a signed read. With four discharged exits, that removes 24 per-row round trips. Some already overlapped signed history. Never add nested book, fee or history timings to their parent span.

A selected first entry also checks the very same publisher event after asynchronous fee authorization at the synchronous wire clock. A late or invalid event stops there with the existing local wire refusal and the corresponding diagnostic. Neither the three-second BRTI deadline nor the five-second quote deadline changes. Warren, native recross itself, price retry, held exits, order sizing, UNKNOWN handling and settlement have no new permission.

## Disposable qualification

Use a clean checkout, locked dependencies, Node and local PostgreSQL 17 with pgcrypto. Use an isolated shell with no credentials or database configuration. The runner creates a new disposable cluster per case, strips ambient configuration, denies external sockets, and sets all three execution switches false. The fixture uses the owner-run and worker entry points with signed synthetic GETs and four settlements and discharges. It intercepts submission before signing. An unsigned in-memory order shape goes through the real fee guards. A mandatory throw at the synchronous clock stops before raw order transport. The fixture separately rejects every non-GET at transport. No case requests a venue order.

```sh
revision=$(git rev-parse HEAD)
runner=artifacts/api-server/scripts/run-v13-disposable-postgres.mjs
testfile=src/lib/strata/directNativeCombined.postgres.test.ts
for fee in durable reviewed
do
  for profile in incident fixed slow gap late fast off price reserve credential lease stop unknown
  do
    node "$runner" "$testfile" "$fee" "$revision" controlled-run "brti-$profile" || exit 1
  done
done
```

For baseline comparison, export the parent tree and copy only the runner and the two modified fixture files over it. Use that parent's full revision and append `baseline` after `brti-incident`. The extra argument changes the assertions only. Run the two modes serially on the same host. Compare `STRATA_LATENCY_PASS` and require zero transport mutations. Timing fields are elapsed milliseconds from the immutable consumed provider timestamp. No clock is mocked for these cases.

The incident model starts PREPARE near 259 ms, charges 52 ms for the initial source read, a 506 ms initial book, a 108 ms final book and a 693 ms signed read overlapping it. It adds 23–25 ms of latency per actual transaction query plus transaction boundaries. Local CPU, scheduling, authentication and query execution still cost time. The synthetic run approximates aggregate critical-path delay. Individual network and SQL spans can differ from the observed process. The fixed case holds the signed response to at least 2,973 ms even if acquired earlier. The slow case uses at least 1,383 ms of signed-read time. Both must refuse. The gap case invalidates continuity early. Late delays the fee boundary beyond three seconds. An unrecognized error after FINAL must remain UNKNOWN with the full reserve and no resubmission.

## Controlled rollout and rollback

1. Keep the running release untouched. After an authenticated owner stop, verify every affected account is disarmed and drained, flat with zero reserve and no unresolved intents. Recheck concurrent work, platform pending changes, required CI, exact-head tenant and restart checks. Any changed tree or merge needs its own qualification.
2. Follow the [controlled-run release procedure](direct-owner-controlled-run.md). Verify installed V2 inventory without reinstalling. Require matching private issuer custody and preflight, runtime identity, technical release, fee policy, Direct, owner-run, independent entry, native and BRTI pins. Qualify the exact SHA with order transport disabled before setting the new read pin. Keep Warren unselected and preserve all existing owner and fee scopes.
3. On a separately authorized stopped rollout verify Railway and runtime SHAs independently, the feature pin, stopped selectors, signed exchange evidence using **Verify signed exchange evidence (read only)** and zero exposure. Only the owner may prepare ARM, preview and approve the new run after READY and choose START. Do not transfer a prior decision or replay this crossing.
4. If a check fails, keep entries closed, reconcile any exposure and drain before a controlled rollback. With the worker stopped withdraw the new pin to restore sequential scheduling or roll back to a separately qualified binary and matching bindings. Preserve all ledger history and revocations. Never retry UNKNOWN or assume that a timely local check implies a venue fill.
