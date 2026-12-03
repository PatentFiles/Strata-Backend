# Offline telemetry coverage rehearsal (#416 / #242)

Run from the repository root, with no credentials, provider connection or DB:

```sh
node --test artifacts/api-server/scripts/telemetry-replay/owner-coverage-replay.test.mjs
```

The first case kills a real child process after it queues an advisory observation
in RAM. Parent-held synthetic fixtures stand in for rows committed independently
of the child. The surviving source and its exact intent still link. The lost
advisory event is not re-created. This is **not** a PostgreSQL failover test,
filesystem spool test, or proof of complete live history.

## What the model can and cannot report

- A durable qualifying source establishes its recorded qualification only. An
  exact linked entry intent establishes local creation, not a send, fill or P&L.
  Confirm those separately from the order ledger and signed venue evidence.
- Preserve source, intent and committed advisory UUIDs. Re-read is repeatable;
  conflicting facts for the same scoped UUID, mismatched market, an intent
  predating its source, or multiple entry intents for one source are explicit
  inconsistencies, not quietly repaired.
- A surviving qualification without an observation is `DURABLE_SOURCE_ONLY`.
  A surviving dispatch advisory does not stand in for a missing observation.
  A window with no surviving records is still incomplete, not proof that no
  observations, errors, or opportunities happened.
- This rehearsal uses a half-open window (up to one hour) and at most 4,096 rows
  per collection. Every link must match owner, account and exact release. Scope
  supplied to this pure model is not authorization; obtain it separately from
  server-side verified identity and release evidence. Abort for any untrusted
  scope, truncated input, or uncertain release linkage.
- To inspect real data, use existing authorized, bounded, read-only evidence:
  `strata_direct_entry_source`, `v13_production_intent`, and
  `private.strata_live_decision_log_v1`, filtering by owner/account and exact
  release. Claim ownership and release only from their independently recorded
  evidence; do not assign historical rows the current release. Compare exact
  `direct_source_id`, not a nearby ticker/time. This fixture does not connect to
  any DB or materialize replay rows. Keep financial, owner and order fields
  private. A typed no-send price refusal can be read from the existing
  `PROVEN_NOT_POSTED` journal's `entryRefusalAudit` and `diagnostic` when
  present rather than guessing from the generic outer fee/quote reason.

## Remaining before #416 can close

1. Establish an independently durable, private telemetry ingress outside order
   execution: synchronous memory enqueue is a best-effort offer, not a durable
   acknowledgment. Keep stable event IDs and label/measure any pre-ingress or
   overload gap as incomplete. Do not add order-path database/network/disk
   waits, weaken control fences or claim to reconstruct pre-ingress losses.
2. Verify authenticated owner/account attribution, idempotent exact-row
   confirmation, bounds, expiry and deletion/privacy across restarts. Journal
   isolation still needs removing the financial account tuple FK dependency
   safely, not just putting its wait in another pool. Preserve RLS, immutable
   existing history and account-delete constraints. Archived post-journal rows
   are a separate downstream concern.
3. Rehearse the real ingress with PG16/17, two owners, held and UNKNOWN fixtures,
   no live orders, hard crashes before and after ingress/commit, backlog pressure,
   and 1/3/5-second lock attacks. Quantify P50/P95/P99 under the same workloads
   with and without the change. Sign off an additive migration and bounded
   rollback/retention plan before any deployment.
4. #242's actual matched paper/live strategy parity still requires
   representative synchronized depth, fees, and signed execution evidence.
   This replay audits only surviving source/intent/observation linkage.
