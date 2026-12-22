# Shared session limits for review

Off by default. The existing connection limit remains 15. The only candidate
profile is STRATA_SHARED_SESSION_BUDGET=serialized-v1, limited to one instance
each of the CHAMPION, WARREN and ROUTER API roles plus the standalone
cryptoMain entry with no execution role. Every process must supply a valid
Railway replica identity. Other consumers, extra replicas, an active heartbeat,
a legacy unbounded incumbent, missing inventory or concurrent replacements
invalidate this plan. Do not turn off telemetry to make the numbers fit.

| Service | Primary cap | Independent advisory writers |
|---|---:|---:|
| Champion | 3 | 1 |
| Warren and STRIKE | 2 | 2 |
| Router | 2 | 0 |
| Crypto | 1 | 0 |

The primary caps are enforced per process. The fleet calculator cannot see
provider replicas, other clients or a concurrent deployment. Require an
independent inventory and serialized release control before enabling the
profile. A first transition from uncapped instances requires a controlled
drain and verified removal of the old sessions. Do not roll into that fleet
on the basis of this calculation. Retain all existing replacement guards.

1. Verify all 11 steady slots, counting idle sessions too. Also verify that
   no other service uses that same database, role and session mode.
2. Run just one bounded, staggered preflight (12 peak), then verify the
   connection is closed. No SQL retries or changes to TLS or timeouts.
3. Replace one instance only, peaking at 15, 15, 13 or 12 respectively.
   Wait for its predecessor and all side connections to drain before the
   next preflight. Do not overlap preflight with replacement.
4. Check sanitized per-replica primary counts, independent writer counts,
   timeouts, queue pressure, history 429s, control latency and reconciliation.
   Stop on missing evidence or regression. A rollback to unbounded defaults
   also requires drain and new sizing review.

The disposable test requires a non-root PostgreSQL 17 toolchain and a clean
test environment with STRATA_TEST_ISOLATED_POOL and STRATA_OFFLINE_ORDERS_DISABLED
true, all three execution switches false, and NODE_ENV=test. Run
`node --test scripts/shared-session-budget.test.mjs`. Its synthetic held clients
exercise driver queuing and the actual role limit. It cannot attest provider
routing, live transaction latency, or independent worker safety under load.
