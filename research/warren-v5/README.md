# Warren Buffett V5 — calibrated, fee-aware candidate

**Status:** Independently versioned prototype. No live execution authority. Never enable live money from this package alone.

The existing deployed Warren V4.1 and C52/C53 strategies are unchanged by this implementation. V5 deliberately reuses the established six-decimal fee arithmetic, not V4's fixed 67% eligibility rule, Kelly reductions, or its unmeasured IOC-only assumption.

## Mathematical decision

For each KXBTC15M window (up to 96 per ordinary 24-hour day), score both YES and NO at the **actual** observed price and the applicable signed fee terms.

For an order of n contracts at price c and conservative calibrated win probability p:

    E[net profit] = P(fill) * [n*(p*1_000_000) - all-in-entry-debit - n*(adverse+latency)]
                    - P(no fill) * measured_nonfill_cost

All monetary calculations are microdollars, with the existing production fee function controlling rounding. IOC sizing never exceeds visible best-level order-book depth; passive proposals are strictly noncrossing. The risk budget is bounded by free cash, the owner-approved stake, remaining allocation and provider contract limits. Existing stop, kill, unresolved-order and expired-evidence conditions refuse new entries. When a position exists, a separate exit-vs-hold analysis runs; no additional position is opened until reconciliation. An existing passive order is cancelled or held, rather than duplicated.

Calibration uses independent, point-in-time observations (ONE observation per actually settled market), split **chronologically** 60% training / 20% validation / 20% untouched test. Platt-logistic fitting uses training samples only. Minimum total for consideration: 400 qualified markets (240/80/80), subject to model fit and holdout calibration gates.

The 85% target is a *measurement goal*, NOT a modeled fact or a promised rate. A reported 85/100 wins has a lower Wilson 95% bound below 85%. To claim 85% reliably, count real closed outcomes with independent evidence and a precommitted evaluation policy. Prefer per-market profit net of real fees/slippage, confidence bounds, drawdown and capacity to raw win rate.

## What is built

- \`v5/probability.ts\`: chronological calibration, duplicate and look-ahead rejection, Brier/log-loss/ECE, Wilson observed-rate intervals.
- \`v5/opportunity.ts\`: executable YES/NO comparison, conservative uncertainty, IOC or maker price proposals, stake/depth sizing, held-position exit check, stop/reconciliation and idempotency key.
- \`v5/opportunity.test.ts\`: isolated synthetic tests of core invariants.
- \`research/warren-v5/run.mjs\`: **read-only** qualification on the original STRIKE V4 recorder format, immutable new JSON artifact creation, fixture tests and single-observation candidate evaluation.

This is **not** a new execution worker, venue adapter, DB schema, front-end setting, or live-qualified strategy. \`V5_EXECUTION_AUTHORITY\` remains \`NONE\`. The model must first establish genuine positive net economics; a fabricated fixture passing a test does not satisfy that requirement.

## Reproducible commands

From the backend repository root after \`pnpm install --frozen-lockfile\`:

    node research/warren-v5/run.mjs test
    node research/warren-v5/run.mjs inspect C:/path/to/recorded-original-evidence
    node research/warren-v5/run.mjs calibrate C:/path/to/recorded-original-evidence NEW-CALIBRATION.json
    node research/warren-v5/run.mjs evaluate V5-OBSERVATION.json
    node research/warren-v5/run.mjs validate-history-csv PATH-TO-ORIGINAL-LIVE-HISTORY.csv NEW-RESULTS.json

The existing \`research/strike-v4/qualification.mjs\` parser supplies only independently settled markets with a recorded, prior-to-close model estimate. Missing BRTI probabilities, missing market records and missing settlement results are **not reconstructed**. The source directory is never overwritten; calibration writes the new artifact with exclusive-create semantics.

## Required before live promotion

1. Record several hundred to thousands of independent, matched KXBTC15M markets with genuine BRTI source timestamps, matched Kalshi books, fee schedule identifiers and official finalized settlement results; archive immutable source provenance.
2. Fit and validate the calibration against chronologically later, previously unseen markets. Reject models worse than an appropriate baseline, test by volatility/remaining-time/contract price, and quantify tail losses, sequential dependence and opportunity frequency.
3. Estimate **actual** maker fill odds, adverse selection, cancellation latencies and IOC fill/slippage from original exchange acknowledgments and books. The planner does NOT invent these inputs.
4. Wire V5 into the existing account-scoped ledger, signed fee/consent, reservations, authenticated exchange adapter, idempotent order submission, post-only cancellation, partial-fill recovery, rate limiting, and reconciliation. Do not run V4 and V5 on the same account concurrently.
5. Add native disposable PostgreSQL regression tests for two unrelated owners, reset/redeploy, order fencing, duplicate delivery, stale/unknown acks, partial fills, settlement and kill switches. Then test a fresh exact SHA and deploy with deliberate owner selection and START.
6. Report confirmed live fill and net P&L separately from hypothetical scenario/opportunity metrics. No simulated book depth or assumed wins in the production dashboard.

**Not currently possible to verify:** an 85%+ realized win rate, the ability to trade all 96 windows profitably, guaranteed returns, a completed live venue adapter or profitable maker execution. Never silently lower risk checks to manufacture frequency.

## Real export validation (December 22, 2026)

A 11,374-row user live-history CSV was evaluated using the **predeclared 120-second-before-close horizon**, 5-second admissible timestamp tolerance, and official, public finalized Kalshi market results. Both PASS and BLOCKED valid core probability observations were included to avoid cherry-picking high-confidence outcomes. No local source data was modified or published in this repository.

- 17 independently matched finalized markets (not 11,374 independent trials).
- 16 of 17 correct highest-probability directions (94.1% observed), raw Brier score 0.03810.
- Only 10 markets had positive unadjusted modeled gross price difference before fees.
- **Zero** markets had positive modeled edge after the recorded uncertainty allowance, even before fees, slippage or actual fill costs.
- No executed V5 orders, matched live fill evidence, credible 85% future-win guarantee, or profitable strategy qualification.

This sample is insufficient for the 400-market initial calibration gate and must never be used to activate a real-money V5 strategy. Adjacent markets are serially dependent; a 16/17 directional count does not establish profitable trade expectancy.

The recorded-history CLI uses the authentic CSV facts at a fixed horizon, fetches exact official outcome by market ticker, verifies the contract's close time, and exclusively creates a new JSON result. That result is **recorded-market analysis**, not a paper trading session. Historical Kalshi settlements do not reconstruct unrecorded order-book depth or actual queue position.

## V5 order transport and reconciliation upgrade (2026-12-23)

The new V5 modules add Kalshi V2 order encoding and cancellation math. They are not a production admission path.

- requestBridge.ts binds V5 probability/EV opportunities to deterministic V2 order candidates and rejects decision drift.
- venueOrders.ts implements server-side RSA-PSS signatures for the event-market order POST, scoped DELETE and authenticated GET. Maker orders must be noncrossing post-only GTC and expire before close. IOC orders never have GTC expiration. The transport requires a one-use final check and server-held credentials.
- orderLifecycle.ts is a pure state-transition reducer, NOT a PostgreSQL ledger. It models resting, partial, cancel-claimed, cancel-unknown, terminal-unreconciled and financially reconciled states. It validates owner/account identity, fill quantities, immutable per-fill digests, and chronological snapshots. Neither an HTTP 201 nor 204 releases funds or proves finality.
- The dedicated tests cover maker/IOC YES/NO encoding, expiration, bad quotes, cryptographic signatures, missing and reused fences, partial fills during cancel, inaccurate order history, cross-owner access, restart and financially unreconciled states.

Official V2 API references:
- https://docs.kalshi.com/api-reference/orders/create-order-v2
- https://docs.kalshi.com/api-reference/orders/cancel-order-v2
- https://docs.kalshi.com/api-reference/orders/get-order

### Remaining BLOCKERS before any real-money V5 START

1. The existing V13 order/cash/position ledger only admits IOC requests. Its conservation equation sums reservations from the V13 production-intent table. A separate maker journal alone cannot reserve or release money while maintaining this invariant. Implement a jointly transactional, backward-compatible GTC extension across all order and ledger paths, not an independent balance counter.
2. Persist one-use order and cancellation claims atomically under the genuine account lease and database fencing token BEFORE each network write. Keep the original client-order ID and original fee terms. On ambiguous acknowledgments and crashes recover from full provider history, never automatically resubmit.
3. Reconcile authenticated COMPLETE order, fill, balance and settlement histories with ledger cash and per-intent reservations, including late fills and out-of-order updates, under the same account transaction. No order can start until unresolved prior risk is reconciled.
4. Add separately versioned V5 owner selection, authenticated AAL2 START/STOP, fee/stake consent, kill and protective-exit paths. Prevent simultaneous V4/V5 or C52/C53 execution for the same account. Current Warren START still selects V4.1.
5. Independent calibration remains insufficient: only 17 matched official finalized markets from the provided export, with zero conservative modeled positive edge at the fixed evaluation horizon. The initial gate requires 400 chronologically independent markets and real observed maker fill/slippage data. No 85% long-run success rate or reliable positive net EV is established.
6. Run native disposable PostgreSQL two-owner multi-process, partial-fill/cancel/restart and financial conservation regressions, exact release CI, deployment provenance, final account readback and deliberate user START.

These modules have NO production worker import or exchange order authority and make no changes to live funds, settings, account states, credentials or trading strategies. Merging them independently is safe foundation work, NOT proof that the V5 bot is ready for live funds.

### Authentic V2 fill history and archive guard

The new venueFillHistory.ts and its tests decode authenticated Kalshi portfolio/fills pages with exact six-decimal prices, two-decimal quantities, venue fee_cost, canonical outcome_side/book_side, exchange shard and subaccount, immutable fill ID/digest, and complete cursor traversal. GET requests are RSA-PSS signed on the URL pathname only; each page requires a fresh caller-scoped final read check.

The venue adapter reads historical/cutoff first. If the order predates or is too close to the live trade-fill cutoff, it refuses to claim that the live fills endpoint is complete. This avoids silently discarding an old fill after Kalshi archives records; full historical/fills plus balance/position settlement integration remains necessary before production financial authority. Neither a completed fill cursor nor an order receipt authorizes releasing reserved cash or changing account balances.

Reference: https://docs.kalshi.com/api-reference/portfolio/get-fills and https://docs.kalshi.com/getting_started/historical_data

### Explicit disabled-live transport admission

Although the V5 venue adapter contains a signed order writer for future integration, this candidate has no release authority. POST/DELETE methods now refuse unless invoked inside Node's isolated test context with an injected non-network fetch; a production process cannot issue live V5 orders through this module. The regression suite verifies that even supplying realistic RSA credentials and a final-check callback results in zero production HTTP writes. Full live execution requires a distinct, explicitly qualified and versioned implementation of account-ledger reservations, owner-scoped persistent dispatch/cancel claims, complete balance/fill/settlement reconciliation, and owner START consent.

## Warren V5: shared production custody integration

This version adds schema and original V13 shared-ledger custody for independently qualified Warren V5. It does not change V4.1, C52/C53, selected bot, funds, or credentials.

New components:
- spec.ts: a separately versioned strike-quantitative-v5 identity and policy hash.
- postgresCustody.ts: owner/account/policy/lease/model-bound PostgreSQL reservation, one-use submission and cancellation claims, UNKNOWN holds, and shared V13 cash/positions/settlement reconciliation. STOP/KILL still permits protective cancellation, while a changed worker fence forbids old prepared orders.
- qualification.ts: independent probability calibration, authentic executed-market net profit, and confidence-bound evaluation. It does not assert 85% wins without data.
- originalObservationImport.ts: original already-recorded live V4.1 probability/ask snapshots, including both PASS and BLOCKED evaluations, with one prespecified 120-second observation per market, original record ID/timestamp, immutable digest, and no invented executions or retroactively selected prices.
- New migration 20261223131609_warren_v5_owned_intent_source.sql: separate private append-only original source and privileged model-release tables, owner/account foreign keys, and backward-compatible V13 intent source. Restricted API runtime cannot forge an official settlement result or admit a model.

Reproduction:
  node research/warren-v5/run.mjs test

Native isolated PostgreSQL 16/17 regression (from artifacts/api-server):
  node scripts/run-v13-disposable-postgres.mjs src/lib/strike/v5/postgresCustody.postgres.test.ts

These tests use synthetic exchange fixtures and admitted synthetic model artifacts ONLY inside a disposable PG cluster.

Outstanding before any real-money V5 START:
1. The owner catalog/ARM/START still selects V4.1. V5 has no funded dispatch service; the PR #618 venue writer intentionally refuses production POST/DELETE. Introduce independent, original release-qualified owner runtime and server-vault signer only after live probability validation.
2. Verify Kalshi open resting-collateral behavior, partial fill, cancellation races and archived histories against the actual signed subaccount, not solely test fixtures. An HTTP 204/201 is not settlement evidence.
3. As of Dec 23, 2026, the owner log has only 20 compatible independent 120-second V4.1 market observations. Previously 17 official settlements were matched and zero showed positive conservative modeled edge at that horizon. The release requirement is at least 400 independent markets and chronological calibration, plus authentic signed filled/settled profitability for full-sized execution. An 85% sustainable profitable win rate is NOT established.
4. Ordinary API runtime may append source observations but cannot verify outcomes or create model releases. An independent official outcome attester and user-approved exact-SHA execution release are still required.
5. Do NOT apply this migration or activate V5 production orders before exact-SHA native schema preflight, account-owner readiness, bounded risk and owner START, rollback plan, and authentic market evidence.

Status: isolated infrastructure implementation, NOT a funded live trading release.

## Owner ARM / START for real-market V5 data gathering

The funded V5 strategy is not qualified. It still requires original settled-market probability calibration, verified maker fill/adverse-selection economics, release authorization, and a separately qualified signed production transport. Its order POST/DELETE remains disabled.

A separate owner-selectable **Warren V5 Data Collection (No Orders)** identity, strike-quantitative-v5-data, fills the data-collection gap. It creates no paper trades, mock orders, funded trades or balance/position ledger entries.

After coordinated backend/frontend rollout, STOP/DISARM the existing bot and reconcile open positions. Then explicitly select Warren V5 Data Collection (No Orders), accept the no-order description, and SAVE. Complete existing AAL2 ARM and explicitly START. Only this DATA worker then claims the original owner lease and begins a public Kalshi/BRTI observation loop. Dashboard displays original observations, distinct markets, and latest source diagnostic. STOP/DISARM ends data collection. To return to trading, stop and choose the live-qualified V4 bot, SAVE, ARM and START again.

The data-only worker reads real 1Hz BRTI and real public YES/NO book, captures quote depth, timestamps and the V4 baseline model estimate (uncalibrated). It records original facts in the existing owner-authenticated live decision log, with probabilityCalibrated=false and ordersSubmitted=0. It does not simulate fills, infer win rates, or access exchange credentials. The data-only session uses durable owner START/STOP/lease heartbeat and recovers only truly STARTed, flat and current-release sessions. The owner-only GET endpoints are /api/strata/me/bots/warren-v5/readiness and /api/strata/me/bots/warren-v5/data-status.

The fixed-horizon independent observed-market count comes from the existing live-decision source and includes both valid PASS/BLOCKED V4.1 observations and data-only V5 observations. Observations are not official settlement results; full probability qualification needs chronologically separated, externally verified outcomes, measured fill/slippage economics and risk-adjusted net returns. The last checked record contained only 20 independent V4.1 markets at the prespecified two-minute horizon; 17 prior official settlements matched but none showed conservative positive expected edge. No 85% sustained profitable win rate has been established.

This DATA-mode release does not apply the previous V5 funded migration, modify existing financial data, or enable V5 live trade execution. V4.1 and C52/C53 remain unchanged except owner-explicit selection of a separate no-order data mode.
