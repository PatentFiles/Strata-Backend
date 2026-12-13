# Warren Buffett V2 ? settlement-aware valuation

This change adds a deterministic probability and fee-aware valuation library and
Warren-only live observation diagnostics. The existing bot's execution decisions
remain V1 and C52/C53's classifier, shared price ceilings, ledger, order transport,
approved policies and selection fingerprints are unchanged. V2 is not qualified
to submit orders. The model has no signer, database or exchange dependency.

## Formula and evidence

Kalshi's crypto market help describes the 15-minute opening/closing benchmark
averages: https://help.kalshi.com/en/articles/13823838-crypto-markets .
Confirm the applicable contract and official one-second sample convention
before using the model for execution.

Let T be the target, n observed closing samples, r=60-n, S the observed sum,
and P the last one-second benchmark observation. The remaining average needed
to tie is (60*T-S)/r. Under a provisional zero-drift arithmetic random walk with
per-second innovation standard deviation sigma, the conditional closing mean is
(S+r*P)/60 and its standard deviation is
sigma*sqrt(r*r*g+r*(r+1)*(2*r+1)/6)/60, where g is the number of complete
seconds before the first future closing observation excluding its innovation.
The normal CDF gives an uncalibrated continuous-outcome YES probability.
No estimate claims an official settlement, certainty or a verified equality rule.

Kalshi's documented quarter-hour accumulator is (close - 60 seconds, close],
with the starting boundary excluded and the closing tick included:
https://docs.kalshi.com/websockets/cfbenchmarks-value#averaging-semantics .
The exact-second reference evaluator follows this convention. The Warren worker
uses the existing authenticated one-second publisher's accumulated average
and sample count, matching the current market close, index value, source and
receipt timestamps. It refuses missing, stale, mismatched or incomplete
accumulation. Volatility uses actual observed timestamps; no fabricated
seconds or historical revisions are accepted. This is an observational
forecast, not verified settlement or an order decision. No additional network
requests are made. The existing 5 Hz entry source and C52/C53 are untouched.

## Entry economics and sizing

The pure quote comparator accepts integer microdollars for price, fee, slippage
and separately verified worst-case debit. EV per contract for HOLD is p-cost.
A provisional 5 percentage point haircut and 3 percentage point minimum net
edge are evaluation assumptions, not calibrated confidence or approved limits.
Fractional Kelly uses 0.25*(p_lower-cost)/(1-cost), capped at 5% of bankroll.
Theoretical whole-contract quantity is additionally bounded by spendable cash,
approved entry budget, remaining loss and exposure limits, worst-case debit and
executable depth. No amount is transmitted or approved by this module.
Live observation telemetry records gross edge only because exact current
account-specific fee and rounding evidence is not available at that stage.

## Qualification to change actual orders

1. Collect complete authenticated one-second observations, contemporaneous
   order book depth, official outcomes and verified fee/rounding evidence;
   measure actual quote-to-dispatch latency.
2. Compare unchanged Warren V1 and V2 on nonoverlapping unseen market windows;
   report calibration, coverage, net EV, actual costs, slippage and drawdown.
   Check both HOLD and active exits independently; the current EV math is HOLD.
3. Version the live bot identity and source proof; wire the verified account
   fee model, sizing, depth, final-send checks and one-position/market fences.
   No wider price limit or allocation becomes effective by changing telemetry.
4. Require exact-build qualification and explicit owner strategy/risk approval.
   Rollback by deploying the previous qualified build while stopped. Never
   delete trading history, replay uncertain orders or bypass account controls.

## Direct rounding integration (separate from Warren strategy)

Default-off STRATA_DIRECT_PRECISION_ENABLED and exact
STRATA_DIRECT_PRECISION_RELEASE_SHA are platform qualification controls.
At owner START the worker reads its actual current reviewed registry, scoped
by the authenticated owner and account. No account-specific environment
variables or synthetic approvals are supported. A missing approved scope
retains existing conservative sizing at selection; once selected, missing,
revoked, changed or expired evidence blocks new entries. The original
transaction receipt's deadline cannot be extended by a refresh. The dedicated
Direct Review provisioning and genuine owner approval are separate prerequisites;
this change does not enable them or grant order authority.
