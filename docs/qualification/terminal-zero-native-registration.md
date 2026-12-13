# Native terminal-zero recross candidate

Based on [the previous review head](https://github.com/PatentFiles/Strata-Backend/commit/ae23c0e3ac0474494095305c926fc7d4fb15b1f3). The existing rehearsal sources, no-wire intent shapes and dispatch refusal remain ineligible. The new path needs no rehearsal schema. It does not read, copy or upgrade any of those records.

## How the worker reaches the native ledger

* The owned supervisor binds this path only for the approved champion, an independently admitted direct worker and the authenticated BRTI release. The additional selector is disabled by default. It requires both `STRATA_NATIVE_ZERO_RECROSS_ENABLED=true` and `STRATA_NATIVE_ZERO_RECROSS_SHA` matching the actual deployed SHA. Neither value is configured here. Normal account ownership, current fee authority, arm, technical release, holder, credential, fencing token, STOP, KILL and protective holds remain in force.
* Only successful native signed reconciliations can populate the executor's two in-memory proofs. They must identify the same single terminal zero-fill BUY IOC. The earlier commit must precede **both** samples of a new crossing. The previous event was current when observed and must still match the publisher's retained event on the same session and continuity. The new event must remain current at each fence. The ordinary three-second BRTI and five-second source limits still apply. Restart loses the in-memory proofs and source seal.
* The first intent must have a real `:first` generation-one direct source, immutable decision and capability digest, same account, owner, credential, policy, target, close and release. Price-refusal replacements, unknown or partial orders, missing history, other live exposure, unresolved entries and a spent market fail closed. A canceled response alone is insufficient.
* The producer stages a new signed source in memory. The existing PREPARE code rechecks it under the account lock and runs normal market, fee, policy, price, stake, exposure and conservation checks. Only the $15 all-in, $45 capital and hold-to-settlement scope is eligible. Source insertion and exact readback, the ordinary direct-source FK, native intent, zero-quantity position and reserve commit together. Duplicate preparation cannot reopen a committed source.
* The [review-only SQL](terminal-zero-native-registration.sql) adds one disjoint key, `:brti-zero:1`, to the native source check. It requires the original guarded schema, a unique source per account and market, a valid locked original and an atomic native intent at commit. It preserves the existing financial uniqueness index, immutable source, price-refusal trigger and ordinary one-use capability. The SQL includes no grants, data backfill or default activation. It needs independent database review before installation.
* Dispatch checks the producing worker's seal, slot, live selector and owned lease before taking the ordinary claim. FINAL must find the same zero-fill order in fresh signed history and pass the worker's post-snapshot release verification. The final clock and existing wire fences remain mandatory. A spent slot stays consumed after expiry or an ambiguous outcome. Keep every review row permanently inert.

## Orders-off qualification

The two new commands use the same isolated runner. Run one at a time from the repository root with PostgreSQL 17 available.

```sh
node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs src/lib/strata/nativeTerminalZero.postgres.test.ts reviewed
node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs src/lib/strata/nativeTerminalZero.postgres.test.ts durable
```

The disposable database installs the repository's runtime permissions and uses a non-superuser worker login. Only synthetic account and fee inputs exist. The exchange submit and cancel implementations are replaced before startup. The stub exercises the executor's real FINAL callback and last clock check. It cannot call the order signer or send a mutation. An independent HTTP fence rejects every non-GET, with external networking blocked. Only mock signed history reports the first canceled IOC. The later claim stays UNKNOWN with its reserve held until the disposable cluster is destroyed.

| Mode | Node tests | Native later attempts | Orphan source refused | Changed release refused before dispatch | Held reserve | Transport mutations |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Reviewed | 2 passed | 1 | 1 | 1 | $15 | 0 |
| Durable | 2 passed | 1 | 1 | 1 | $15 | 0 |

Both modes rechecked signed balance, orders, fills and positions. Both rejected duplicate preparation and dispatch. The tests establish the new worker and database boundaries through FINAL. They do not establish real exchange outcomes, Direct membership, live release permission or a running service.

## Integration and remaining custody

The only shared file with [the confirmation candidate](https://github.com/PatentFiles/Strata-Backend/commit/ccde205b9a5f76bf47cf4c1936291278c1e5433a) since the sizing base is the disposable runner. Keep both Direct test paths, the existing recross restart cases and the new two-mode case. The issuer remains separately deployed and disabled until its own custody requirements are satisfied.

Before a short review window starts, verify the actual direct database hostname's A and AAAA answers from the intended issuer environment, TCP reachability on 5432, trusted CA chain and TLS hostname verification. Supabase direct connections normally use IPv6 and the IPv4 add-on changes the address family. [Supabase connections](https://supabase.com/docs/guides/database/connecting-to-postgres) and [TLS verification](https://supabase.com/docs/guides/platform/ssl-enforcement). If the actual endpoint is IPv6-only, verify outbound IPv6 on that exact Railway service. Enabling it requires a separate staged deployment change. [Railway outbound networking](https://docs.railway.com/networking/outbound-networking). No production checks or configuration changes were made here. Do not substitute a pooled identity or disable TLS checks.

Independently authorize the exact combined release and qualify the stopped worker with real Direct custody when ready. Keep the review validity window unstarted during infrastructure preparation. No issuer approval, order permission, deployment, ARM or START follows from this branch.
