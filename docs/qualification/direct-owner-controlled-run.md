# Owner Direct approval for one controlled run

Review only. This change is off by default. It requires the optional SQL below, a private service and one release pin on each service. The older owner time box still applies without the upgrade. No existing approval changes meaning.

## What is authorized

The private issuer verifies the AAL2 subject, confirmed account owner, retained signed diagnostic, two current credential records, exact issuer build and technical custody. The worker must be on the same full SHA. Only the account reproducing the retained diagnostic qualifies. The ordinary runtime cannot write approvals or execute either gate.

Prepare ARM first. ARM advances the control epoch. While its 15-minute READY is current, obtain a private preview, check the request, epoch, build, stake and routing digest, then explicitly choose **Approve Direct rounding for this run**. The preview lasts at most two minutes. START is separate. The database serializes confirmation, revocation and STOP against the account lock used for dispatch. Only one owner decision can approve this request. Its audit includes the diagnostic, current credential identities, policy, fee digest, build, terms, request and epoch.

Prepared START checks the grant, then performs the existing cash and startup checks. A durable claim observation is appended in the transaction that claims the worker lease. An entry also requires STARTED, a matching claim, a current lease and current signed evidence. A crash between claim and STARTED leaves no entry authority. Inspect actual scheduling, reconcile and perform authenticated STOP before preparing another run. Never replay an ambiguous START. A higher fencing token alone cannot create a run. Losing the receipt cache requires new signed reads.

**Revoke my approval** makes a new audited generation and closes entries. A completed STOP, DISARM or KILL advances the account epoch even if the original registry row remains APPROVED. Never infer eligibility from that row alone. An unavailable or expired issuer binding blocks private actions, including private revocation. Owner STOP remains available independently. A blocked decision never excuses delayed reconciliation, settlement or protective handling of existing exposure. No grant can cancel an order already transmitted.

## Time gates and qualification limits

| Gate | Behavior |
|---|---|
| Owner decision | V2 uses an immutable run binding and a PostgreSQL infinity marker rejected by the V1 two-hour predicate. The decision ends with its scope. STARTING is limited to three minutes. The prepared deadline does not renew consent or end an already STARTED run. |
| Lease and account | The normal worker reconciles about every 2.5 s and heartbeats under holder and token. General lease TTL is 30 s. Standing entry and the V2 reader require a heartbeat within 15 s. Signed account proof must be current. No heartbeat can restore revoked authority. |
| Technical release | `personalStartupAuthority.ts` and `continuousExecutionAuthorization.ts` require the current standing grant, exact reviewed release, protective exits and policy. Committed signed reconciliation renews the five-minute technical lease near the 120 s margin. The restricted deferred check still requires over 20 s. No automatic human release renewal. A legacy timeboxed protective release alone does not qualify for a continuous run. |
| Venue | `directRoundingRuntime.ts` refreshes from ordinary reconciliation with a 10 s throttle. The two signed GETs have a maximum 15 s evidence window. Scope is checked again at locked read and the one-use wire fence. Five-second quote and original source limits, fresh authenticated BRTI, Champion, $15 all-in, $45 capital, hold to settlement and terminal zero evidence remain mandatory. |
| Durable fee mode | `durableFeeReleaseBinding.ts`, `durableFeeConsumers.ts` and `guardedDurableFeeWire.ts` require current model, owner, policy, source, release and fresh market verification. No recurring owner clock was found for the approved durable model. Release or terms changes require new authorization. |
| Reviewed API fee mode | `apiFeeStandingDelegation.ts` renews only a 15-minute observation lease. Owner delegation and reviewed model have separate real valid-until limits of at most 30 days. Both must have over 12 s remaining. This path still needs review when those limits expire. The separate 24-hour owner-standing source in `ownerStandingFeeAuthorization.ts` is outside the two tested modes. |

## Exact review checks

Use a clean checkout, locked dependencies, Node, isolated Playwright Chromium and disposable PG17 with pgcrypto. Do not supply exchange keys, browser profiles or a database URL. Run sequentially. The harness refuses external network and blocks mutating order transport. Use the actual Git revision and require the matching tree and zero local changes before and after.

```sh
REVISION=$(git rev-parse HEAD)
git rev-parse 'HEAD^{tree}'
git status --porcelain
runner=artifacts/api-server/scripts/run-v13-disposable-postgres.mjs
node "$runner" src/direct-review/provision.postgres.test.ts "$REVISION" controlled-run
node "$runner" src/direct-review/ownerClient.test.ts controlled-run
for fee in reviewed durable
do
  node "$runner" src/lib/strata/directNativeCombined.postgres.test.ts "$fee" "$REVISION" controlled-run
done
```

For the elapsed-time profile use a separate temporary PostgreSQL **test build only**. Verify the official PostgreSQL 17.11 tar.bz2 SHA-256 `dd27f2b3c59e73ed14aa3324901242bf69a032a6347805f274e6260322d42979`. In that extracted source apply [the isolated clock patch](pg17-disposable-clock.patch) with `patch -p1`. Build with a private prefix and pgcrypto. Never package this build with either service. Prepend its bin directory to PATH for the two native commands above and append `eight-hours` to each. The runner advances SQL wall-clock functions and JavaScript Date together once. Internal timeouts, system clock, lease rows and approval rows are untouched by the clock. It refuses inconsistent clocks. This is an eight-hour jump with an intervening stale interval, not a real-time soak.

Require both STRATA_RUN_HORIZON_PASS and STRATA_DIRECT_NATIVE_PASS per mode. Compare the same ARM, worker, generation and technical renewal, new signed evidence timestamps, new 15-minute market, distinct BRTI crossing after verified zero fill, one recross at $14.84, no duplicate and zero transport mutations. The second response remains UNKNOWN locally. The tests use synthetic MFA, credentials and signed GET responses. The prepared START coordinator is real with a simulated route cash adapter. Full dashboard ARM preparation, production credentials, hosted networking and live execution are outside this proof.

## Controlled rollout after an independently verified stop

1. Recheck main, active changes, deployment history and backend-only pending changes. A different commit or merge needs qualification of that revision. Require stopped, disarmed, reconciled, flat, zero reserve, no unknown or pending exposure and no other active accounts affected. Keep old workers drained.
2. With the isolated issuer offline, verify V1 installation and ARM schema, then use the controlled migration role once for [the transactional upgrade](direct-review-controlled-run.sql). Its SHA-256 is `34032b65c84f79ada1c73cd8441509aec867d2e5f42d0e7a446b74144669539a`. It changes only issuer privileges and schema. No backfill, new login, key or decision. Run [existing inventory](direct-native-worker-preflight.sql) and [V2 inventory](direct-run-worker-preflight.sql) as the actual worker in READ ONLY transactions. Every output must be true.
3. Follow [issuer provisioning](direct-review-provisioning.md). Replace any superseded technical custody slot through the controlled operator process before binding a new one. The binder refuses an outstanding unrevoked slot, including one past its deadline. Verify the exact revision and source digest, existing sealed service login, trusted direct TLS, private transport and one-shot preflight. Only the separate private build can serve the owner page. No public route.
4. Pin `STRATA_DIRECT_OWNER_RUN_SHA` on issuer and backend to the same 40-character SHA. Requalify existing Direct, native recross, authenticated 5 Hz BRTI, independent entry, protective release, standing authority, exact fee and technical release pins. No unrelated account or bot change. Verify Railway deployment SHA and runtime build independently. While stopped verify flatness with **Verify signed exchange evidence (read only)**. V2 entries must still be closed before authorization.
5. Only the owner prepares ARM, confirms the exact run on the private page and chooses START. Recheck the actual epoch, original claim, renewal, both selectors and first fresh signed evidence without sending a test order. Any expired or conflicting scope requires a new qualifying owner action. Never renew on behalf of the owner.

## Rollback

Before commit, roll back the migration transaction on any refusal. After commit retain the additive schema, immutable history and downgrade guard. Revoke the current run if available, complete authenticated STOP, confirm epoch advancement, drain exposure and verify all safety checks before any binary rollback. Take the private issuer offline and withdraw the technical binding under normal change control. Do not reuse a V1 owner grant, delete audit rows, drop the new column or restore V1 execution privileges. A pin withdrawal on the upgraded worker holds enrolled entries. An older binary cannot enforce all V2 conditions, so keep execution stopped on rollback until a compatible release is separately qualified.
