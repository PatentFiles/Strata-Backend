# Warren isolation and experiments — 2026-12-17

## Scope
Kalshi KXBTC15M only. The original C52/C53 classifier, parameters, worker, executor, ledger and sizing sources are verified byte-identical to `b5ca99d26b00dde9b715c15fa27502433918ae22` by the 12-file `champion-warren-nonregression` test. Warren changes live in its independently copied runtime. Shared cash and custody remain authoritative; no second ledger, invented fill or historical balance rewrite is created.

## Runtime and deployment boundaries
The existing `Strata-Backend` service remains on its currently running deployment. Its watch patterns now cover `/lib/v13-strategy/**`; deliberate shared-platform deployments must be reviewed separately. This prevents Warren-only merges from restarting a live C52 worker. No maintenance freeze or new third-party approval is introduced.

New service `Strata-Warren` uses role `WARREN`, constructs no C52 engine, and exposes only health and authenticated owner routes for saved Warren accounts. It schedules only the authenticated benchmark feed until an owner explicitly starts their worker; fleet-wide observers, legacy workers, automatic withdrawals and synthetic-accounting writers are not scheduled.

New service `Strata-Router` uses role `ROUTER`, constructs neither engine and schedules no observers. It verifies the owner JWT/AAL2 and server-side saved bot, then forwards exactly once to Warren or the existing backend. Destinations verify the original bearer again. There is no owner-id impersonation, redirect, financial-request retry or fallback from an unavailable Warren service into C52. Documented action/confirmation headers and raw PDF uploads are preserved. Global/admin routes still go through the original backend's existing authentication. Live-history reporting is read-only at the router.

Production endpoints and IDs:
- Original: `9a58fc83-23bb-470a-9b1d-4be1f7931348`, `https://strata-backend-production-e38b.up.railway.app`.
- Warren: `62e2c956-31c9-43bf-a0f2-e7fbc80ec5a8`, `https://strata-warren-production.up.railway.app`.
- Router: `e643252a-4ef0-4c7d-831a-73e9d73b8791`, `https://strata-router-production.up.railway.app`.

The published frontend migrates only its exact legacy production API URL to the router. Local/custom endpoints and preview restrictions are unchanged. The router has no exchange keys. Credential references are reused only server-side; none are copied into source, logs or browser assets. Separate processes do not isolate an exchange outage or shared database/custody failure.

## Experiment selection
Only the authenticated owner of a stopped/disarmed, flat, unreserved Warren account may change profiles. Selection pins profile hash, current policy hash, expected revision and one request UUID. A receipt is appended to the existing observation journal and the owner control epoch is advanced to invalidate prior ARM preparations. Stake, loss limits, cash, execution flags and selected bot remain unchanged. Lost replies use receipt readback, never automatic replay.

Every new ENTRY seals `decision.warrenExperiment`. Held exits must use that original version, not whatever is selected later. A changed risk policy requires renewing the selection. New parameter values must be new profile IDs/hashes, not mutations of an already-published version. Historical entries without profiles keep their original exit behavior.

## Profiles
`baseline_v1`: current delayed-cross entries, 52/53-cent ceilings and original exits.

`persistent_exit_v1`: same entry/risk settings; three distinct fresh adverse observations spanning at least two seconds, with no observation gap exceeding five seconds. Severe wrong-side moves retain an immediate exit at the larger of 24 USD or three modeled settlement standard deviations when available. Native owner, account risk, quantity, price and fee protections remain mandatory. These are provisional experiment assumptions, not optimized profit claims.

`settlement_value_v1`: supported calibrated settlement bounds rather than a fixed price-as-value rule. Four-cent minimum remaining edge after actual costs and a five-percentage-point haircut; 85-cent maximum purchase price; six-cent maximum spread; at least five seconds remaining. Exact cash/fee/depth checks still constrain quantity to the existing approved risk budget. Exit compares executable proceeds with hold-value uncertainty and never subtracts sunk entry cost again. Missing calibration closes new entries; existing exposure retains a conservative legacy exit fallback.

Value mode requires both genuine calibration evidence and the existing independently verified direct-account cash precision authority. `STRATA_WARREN_DIRECT_PRECISION_ENABLED` and its release SHA do not inherit C52 precision or zero-recross flags. No eligibility receipt is fabricated, reserve deleted or account money increased. Value mode is not selectable on the initial rollout because no qualifying real-data artifact has been established.

## Offline calibration and actual performance
Run `pnpm --filter @workspace/api-server warren:evaluate-calibration INPUT.json TRAIN_END_ISO OUTPUT.json`. The CLI imports no database, credentials or order transport. Input is one prespecified recorded prediction per settled market with market, observedAtMs, closeMs, settledAtMs, predictedYes, marketYes, resolvedYes and sourceDigest. It rejects duplicates and future or inconsistent outcomes. Training outcomes must be known before holdout predictions begin. No imaginary fill is assigned to a missing quote.

The provisional gates require 400 training markets over 14 days and 200 validation markets over seven days, better holdout Brier score than the market baseline, bounded calibration error, and sufficient data in the applicable probability/time-remaining cell. Ten probability bins are independently evaluated in four remaining-time ranges; unsupported cells cannot trade. An operator-provisioned artifact is digest checked, fully recomputed and expires after seven days. A passed calibration check is not proof of profitable execution. No qualification artifact is fabricated in this change.

The performance endpoint reports actual closed Warren positions by exact profile and calibration digest. Historical unversioned trades remain separate. Net P&L already contains recorded fees; missing fee evidence remains unavailable. Drawdown is closed-trade-only, excluding unrealized and intratrade losses. No daily-income projection is generated.

## Validation and first test
Run workspace typecheck/build, Warren manifest and C52 preservation tests, experiment unit/auth/router suites, native selection/source/performance tests, original Warren ledger/cycle/partial-fill regression tests, native history tests, frontend offline tests, and actual browser acceptance. Browser fixtures block external requests and cover C52 absence of experiment controls, owner selection, lost-response readback, unavailable calibration, combined deployment and open-position denial.

Deploy only the new services from tested protected main, verify successful health and exact role/SHA, and verify the original C52 deployment ID is unchanged. Publish the paired frontend afterward. The owner may select and confirm Persistent reversal exits while stopped and flat, then ARM and separately START. Deployment itself does none of those actions and does not increase risk.

## Rollback
Do not restore a balance, delete receipts or change the policy of an open position. Stop new Warren entries and reconcile existing exposure before switching releases. Keep the previous Warren implementation available to manage positions it created. Route the frontend back to the old origin only after confirming the new Warren service has no active worker or unresolved exposure; never assume a process-local stop on the old service stops the new worker. C52 remains on its original service throughout. Shared-platform infrastructure and venue limits remain shared dependencies, not separate guaranteed capacity.
