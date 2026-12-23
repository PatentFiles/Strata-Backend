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
