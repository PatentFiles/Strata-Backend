# Committed recross reservation under worker death

Based on `0d7462029e8b73e78ff0b48d862f4b0c6e37700c`. These tests run against new loopback PostgreSQL clusters, with the existing external network fence and intercepted synthetic exchange. They supply no deployment, review or order authority.

## Regression

The previous replacement-source check looked in both shadow claim tables. A native PREPARED attempt never inserts those claims. A later signed expiry correctly released its reserve and left it BLOCKED. A new worker with another qualifying BRTI crossing could then record a third verified source for that spent market. The durable test reproduced `VERIFIED_SOURCE_ONLY` where `REFUSED` was required. This was an extra source, with no duplicate order.

The locked replacement check now also looks for an ENTRY other than the original on the same account and market, including terminal rows. This preserves replacement after death *before* any attempt and rejects it once the one native attempt has committed. It works with the existing intent schema and does not require promoting or converting any review row.

## Focused Mac runs

From the repository root, run one command at a time with the repository's dependencies and PostgreSQL 17 on PATH.

```sh
node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs src/lib/strata/qualifiedPriceBuffer.postgres.test.ts durable/terminal_zero_v2_native_reserve
node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs src/lib/strata/qualifiedPriceBuffer.postgres.test.ts reviewed/terminal_zero_v2_native_reserve_death
node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs src/lib/strata/qualifiedPriceBuffer.postgres.test.ts durable/terminal_zero_v2_native_reserve_death
```

The durable lifecycle on the base revision exercised rollback, a single $15 reserve, no dispatch, signed expiry and cash conservation. Each death test verifies two real child-process SIGKILL boundaries. The original simulated zero-fill worker dies before a claim. A second process independently reconciles, captures a fresh crossing, rejects UNKNOWN, partial, stale and repeated evidence, and commits exactly one no-wire reservation. It dies before dispatch. A third process reads the committed row and validates its original source clock, position, hold policy, $45 capital limit and $15 all-in limit.

A signed mock poll before the original five-second deadline must retain all $15. A missing signed history after expiry must still retain it. Only a fresh authenticated complete post-expiry reconciliation may release it. The test requires one matching `PROVEN_NOT_POSTED` receipt, unchanged cash and original intent, zero reserve, zero dispatch calls reaching the wire, and no additional release on another reconciliation. A distinct later crossing with a new lease must fail with `v2_replacement_attempt_already_claimed`.

The synthetic fee, signer, release and eligibility fixture does not establish production identity or produce transferable approvals. The review intent is permanently ineligible for dispatch. No live selector, lease, activation or order path is installed.

## Observed results

Mac PostgreSQL 17.11 and Node 24.24.0, with synthetic signer material only.

| Test | Result | Reserve before → after proof | No-post receipts | Recross wire attempts |
| --- | --- | --- | --- | --- |
| Durable lifecycle on `0d746202` | Pass | $15 → $0 | 1 | 0 |
| Reviewed after committed PREPARED | Pass | $15 → $0 | 1 | 0 |
| Durable after committed PREPARED | Pass | $15 → $0 | 1 | 0 |

Both recovery runs logged `STRATA_V2_POST_COMMIT_RECOVERY_PASS` and `STRATA_V2_SPENT_SLOT_PASS`. Each final worker made 35 authenticated mock reads. Each database ended with two immutable source records, one native recross attempt and one terminal BLOCKED row for that attempt. The original mock IOC was intercepted in the first process. No real venue requests or orders occurred.
