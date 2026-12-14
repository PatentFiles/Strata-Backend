# Direct first-entry BRTI budget

Review based on `427d5d96f5d92008824ed097a42cdfb145221145`, which failed the hosted incident replay on both fee paths. The incident release was `795f301f2c2db5d6b0a66b6d655f664a055ffb29`. No migration or new SQL permissions. Both the read optimization and an extra post-fee BRTI check require `STRATA_DIRECT_FIRST_READ_BATCH_SHA` to equal the actual full backend Git SHA. The active Direct owner-run, native recross, authenticated BRTI, owner and worker pins are still required. No account selector or deployment-specific account identity was added.

## Incident and safety boundaries

For the original 52¢ YES SCOUT, BRTI provider age reached 2,973 ms at the end of signed history and 3,347 ms at the final refusal. The original quote was 3,526 ms old. The original record proves no POST and source refusal. Its generic code cannot distinguish expiry from a concurrent continuity failure. Preserve `production_final_source_changed_or_expired` and its durable no-send handling. The new optional timing field `finalSourceGate` separates invalid continuity or identity, expiry, missing BRTI, an unavailable read and unequal canonical evidence. It never contains event data.

Both PREPARE authority checks remain when the first book is pending. No transaction waits for that pending request while holding the account lock. Each locked authority gate checks the initial facts, proves every economic exit, then reads the remaining IDs and current master and policy facts in one statement. A missing, empty, unproven or over-cap set fails closed. This last read observes master with the remaining IDs, one database round trip earlier than sequential reads. Policy SHARE, account, intent, lease and final monetary locks remain unchanged.

Six first-entry claim and FINAL checks now invoke the same bounded per-receipt SQL verification used by PREPARE. Each invocation uses a new statement. There is no proof cache across calls or across a signed read. With four discharged exits, that removes 24 per-row round trips. Some already overlapped signed history. Never add nested book, fee or history timings to their parent span.

A selected first entry also checks the very same publisher event after asynchronous fee authorization at the synchronous wire clock. A late or invalid event stops there with the existing local wire refusal and the corresponding diagnostic. Neither the three-second BRTI deadline nor the five-second quote deadline changes. Warren, native recross itself, price retry, held exits, order sizing, UNKNOWN handling and settlement have no new permission.

## Reads on the pinned path

The transaction starts with separate ordered PostgreSQL commands in one message. The account lock comes first. The duplicate lookup or intent lock gets the next READ COMMITTED snapshot, including any commit while waiting. Only validated identifiers enter this message. All other values remain bound parameters. FINAL reacquires the claimed intent and rejects a changed state or capability.

Each PREPARE pass checks the held receipt against the same policy it just share-locked. Its bot selection uses that same owner's current rows with the original identity, hash, policy and release checks. A correlated read locks the worker and credential before the source. The capacity check precedes the stake lock. Initial authority and canonical receipts share a statement. A separate recheck still reads the remaining IDs and current master and policy. Each standing-history query takes all its SHARE locks and evaluates eligibility again. Revocation cannot select legacy authority. Plan boundaries constrain join planning without limiting eligible rows.

PREPARE and DISPATCHED still commit separately. Signed account acquisition still begins inside the final locked transaction, after policy, release and uncertainty checks. The account-wide history floor, other uncertain IDs and their receipts share one snapshot here. The post-response account projection and fresh receipts share a different snapshot, followed by another economic proof. No signed data is acquired before reservation or carried from a different claim. No financial write, order term, quote clock, fee threshold, authority duration or owner action changes.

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

For the immediate baseline use a clean `427d5d96` checkout and its full revision. Run both fee modes serially on the same host with the same runner and unchanged fixture. Preserve `STRATA_LATENCY_MEASURED` even on failed assertions. Include all attempts and the minimum time left before the three-second deadline. Compare `STRATA_LATENCY_PASS` and require zero transport mutations. Timing fields are elapsed milliseconds from the immutable consumed provider timestamp. No clock is mocked for these cases.

The incident model starts PREPARE near 259 ms, charges 52 ms for the initial source read, a 506 ms initial book, a 108 ms final book and a 693 ms signed read overlapping it. It adds 23–25 ms of latency per actual transaction query plus transaction boundaries. Local CPU, scheduling, authentication and query execution still cost time. The synthetic run approximates aggregate critical-path delay. Individual network and SQL spans can differ from the observed process. The fixed case holds the signed response to at least 2,973 ms even if acquired earlier. The slow case uses at least 1,383 ms of signed-read time. Both must refuse. The gap case invalidates continuity early. Late delays the fee boundary beyond three seconds. An unrecognized error after FINAL must remain UNKNOWN with the full reserve and no resubmission.

## Controlled rollout and rollback

1. Keep the running release untouched. After an authenticated owner stop, verify every affected account is disarmed and drained, flat with zero reserve and no unresolved intents. Recheck concurrent work, platform pending changes, required CI, exact-head tenant and restart checks. Any changed tree or merge needs its own qualification.
2. Follow the [controlled-run release procedure](direct-owner-controlled-run.md). Verify installed V2 inventory without reinstalling. Require matching private issuer custody and preflight, runtime identity, technical release, fee policy, Direct, owner-run, independent entry, native and BRTI pins. Qualify the exact SHA with order transport disabled before setting the new read pin. Keep Warren unselected and preserve all existing owner and fee scopes.
3. On a separately authorized stopped rollout verify Railway and runtime SHAs independently, the feature pin, stopped selectors, signed exchange evidence using **Verify signed exchange evidence (read only)** and zero exposure. Only the owner may prepare ARM, preview and approve the new run after READY and choose START. Do not transfer a prior decision or replay this crossing.
4. On any refusal, keep entries closed. Use the stopped rollback procedure below.

## Pin withdrawal changes final admission

This caveat first applied to `427d5d96` and remains true here. The links below show where the coupled checks originated. Qualify the full revision under review.

The same selector controls two behaviors on an eligible first Direct entry. [`batchFirstEntryProofs`](https://github.com/PatentFiles/Strata-Backend/blob/427d5d96f5d92008824ed097a42cdfb145221145/artifacts/api-server/src/lib/v13-production/executor.ts#L1080-L1093) requires the read pin to match the running SHA. [`batchEntry`](https://github.com/PatentFiles/Strata-Backend/blob/427d5d96f5d92008824ed097a42cdfb145221145/artifacts/api-server/src/lib/v13-production/executor.ts#L1151-L1152) is determined inside the final locked transaction.

| Pin for an otherwise eligible entry | Claim and FINAL receipt reads | Original BRTI event after asynchronous fee checks |
| --- | --- | --- |
| Matches the exact release | Bounded canonical checks in each statement | [The synchronous wire clock checks identity, continuity and the three-second limit again](https://github.com/PatentFiles/Strata-Backend/blob/427d5d96f5d92008824ed097a42cdfb145221145/artifacts/api-server/src/lib/v13-production/executor.ts#L1412-L1419) |
| Missing or mismatched | Prior sequential scheduling | The added post-fee BRTI check is absent |

Both paths keep [the earlier BRTI check in `readExact`](https://github.com/PatentFiles/Strata-Backend/blob/427d5d96f5d92008824ed097a42cdfb145221145/artifacts/api-server/src/lib/v13-production/directEntrySource.ts#L648-L657) and the pre-existing wire checks, including the five-second original-source and quote limits. A pin-off incident refusal at `readExact` demonstrates only that earlier check. A delay or continuity break **after** it is exactly the case the added check covers.

**Never withdraw, replace or toggle the pin during a run.** A scheduling rollback that retains this additional guard requires a separate implementation and tests for both fee modes. There is no switch to disable the scheduling change alone.

### Stopped rollback

1. Require an authenticated owner stop. Keep execution disarmed, drain affected workers and reconcile all exposure. Require fresh signed flat evidence, zero reserves and no unresolved intents. Preserve audit history, revocations and the no-retry rule for UNKNOWN.
2. Before any pin or build change, review the target's effective final checks. If the extra post-fee BRTI guard is required, stay stopped until a separately qualified design retains it with sequential reads. Never treat pin withdrawal as a performance-only change.
3. Requalify the exact stopped target, pin combination and service bindings under the normal release controls. In isolated PG17 with all order transport disabled, exercise both fee modes. On the review candidate, run the pinned `brti-incident`, `brti-fixed` (response held to at least 2,973 ms) and `brti-late` (post-fee clock expiry) profiles plus `brti-off` (pin mismatch). Preserve the distinction between a generic no-send receipt and its timing diagnostic. Any replacement design must additionally demonstrate the intended wire behavior with sequential reads.
4. Verify actual deployment and runtime identities independently and repeat signed stopped checks before permitting owner action. Never reuse a prior run's authorization. ARM, review and START remain separate owner decisions.
