# STRIKE 4.3.0 | KXBTC15M execution review

## What changes

- After a clean pass within one cent of the cost-adjusted gate, the single-account worker can shorten one idle interval from 1,000 ms to as little as 250 ms. At most one shortened wait per ten seconds, with at least one second between cycle starts. The timer carries no market, side, price, probability or order forward. A new cycle checks account selection, recovery, book, BRTI, fees, cash and all execution gates. No extra submission attempt. Multi-account polling and error backoff are unchanged.
- Compare each qualifying IOC size at its full limit and at the observed sweep. Rank by the smaller expected net amount and prefer a cheaper limit on ties. For example, a cheap ten-contract level can beat an eleven-contract sweep with one expensive marginal contract. This protects against losing the cheap level before arrival, but may reduce quantity. Fragmented custody cash remains a separate ceiling.
- Record signed top-of-book shortfall per side in micros, eligibility for the earlier check and the stressed net estimate on entries. Positive shortfall means insufficient edge. Eligibility records a decision property, not a completed recheck.
- Preserve probability, uncertainty, 67% model target, 1 cent minimum net edge, stake and half-Kelly ceilings, re-entry guard, exits, STOP, owner authorization, reconciliation and one-shot dispatch. No changes to Champion, the saved bot identity or account settings.

## Price study

Run `python -B research/strike-v4/quote_study.py PATH_TO_ARCHIVE` on the read-only archive produced by archive.py. Optional `--context PATH_TO_BARS` adds completed Coinbase BTC-USD five-minute candles for a direction check. Run `python -B -m unittest discover -s research/strike-v4 -p "test_*.py"`. The study requires no account access. Primary sources include [Kalshi historical and current endpoints](https://docs.kalshi.com/getting_started/historical_data) and [Coinbase candles](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-candles).

Snapshot through 2026-12-30 02:00 UTC. Of 35,990 settled markets and 537,450 minute bars, retain 33,113 markets with verifiable terms and label. Exclude 358 term or clock mismatches, 2,518 missing values and one inconsistent settlement. Require an aligned, noncrossed two-sided candle at the decision, with no forward fill. Choose the favorite by midpoint and use its ask, complementing the YES bid for NO. Only settlement scoring sees the outcome. Later prices are separate diagnostics. Model direct taker cost at 0.07 times price times (1 minus price), rounded up to 0.0001 dollars, plus 0.45 cents friction. This is a fixed cost scenario across the archive. A historical fee schedule for each account cannot be established from candles.

Five minutes left, favorite ask from 67 cents inclusive to 95 cents exclusive. Columns show average settlement payout minus modeled quote cost per contract and its UTC-day clustered standard error.

| UTC opening period | Eligible markets | Quotes in band | Win rate | Cost in cents | Difference in cents | SE in cents |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Jan 13 to Jul 31 | 18,783 | 9,679 | 83.573% | 85.047 | -1.475 | 0.346 |
| Aug 1 to Oct 31 | 8,722 | 4,913 | 82.821% | 84.672 | -1.850 | 0.518 |
| Nov 1 to Dec 30 holdout | 5,608 | 2,992 | 82.453% | 84.340 | -1.887 | 0.676 |

In the holdout the same band at ten and two minutes remaining showed -2.109 and -1.785 cents. Even the 85 to under 95 cent subset at five minutes remaining won 89.156% against 91.293 cents cost. In the broader five-minute group the original side became at least a cent cheaper one minute later in 1,084 cases and at least a cent dearer in 1,757. Alignment with the last completed five-minute Coinbase move still gave -1.592 cents across 2,069 quotes. No spot feed or fitted probability change is promoted. The chronological holdout is internal to this study. Selection, dependence across days and overlapping previous research limit inference.

## Timing evidence and limits

The read-only near_edge.sql reproduces a separate aggregate price screen on 40,885 recorded V4 observations in 116 markets. Reapply the V4.2 target, uncertainty haircut, economic fee, friction and 90% fill assumption. Of 710 observations within one cent below the gate, the next priced observation within four seconds cleared the same-side screen in 76 cases across 22 markets. A lower ask contributed in 33 cases. Observations repeat within contracts. All 76 were on earlier versions. V4.2 alone supplied 277 priced observations across just two markets, with no near misses.

Neither study measures the causal gain from polling earlier. Minute candles cannot reconstruct subsecond queues, BRTI paths, executable depth, wallet eligibility, fills or realized P&L. A faster cycle may catch a better or worse quote. The release makes no trade count, calibration or profitability claim. Compare future independently recorded markets, net settled returns after actual costs, drawdown, failed reads, duplicate attempts, stale quote rates and fill slippage by version. Keep the existing release review and owner activation procedure. For rollback revert this change through the same checks, preserve prior records and reconcile outstanding obligations before any restart.
