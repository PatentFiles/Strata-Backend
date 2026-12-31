# STRIKE BTC 15-minute historical comparison

This experiment cannot place orders or change any account. No V5 variant qualified.
The strongest nominal result (Extreme Reversal) failed capital, uncertainty, payout
frequency and trade-volume checks. The isolated classifier in the API source tree
is used only by this replay. The existing V5 calibration, owner approval, custody
and actual fill requirements still apply independently.

## Public archive snapshot

Inventory through 2026-12-31 13:45 UTC, beginning in December 2025. Across 36,125
binary outcomes and 539,475 Kalshi minute candles, 358 markets failed terms or
clock checks, one had contradictory numeric settlement information and 150 more
had no aligned, usable observations. The remaining 35,616 markets can contribute
signals. Short markets contribute only at valid times. Missing numeric fields
use the official result, with a separate verified-metadata subset. Never impute
missing quotes, outcome labels, BRTI history or order-book depth from final prices.

Illustrative reference wallet $50, constant $15 all-in ceiling, 100% allocation.
These amounts are runtime inputs. Each market restarts with the same budget for
comparability. Totals assume replenishment and cannot be earned by a wallet that
runs out of capital. The report tracks a second balance that stops at the first
breach of the next stake. This overlay does not compound or resize.

| Policy | Positions | Wins | Fees ($) | Full net ($) | Nov-Dec net ($) | Nov-Dec net with extra friction ($) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| V4.1.1 | 15,671 | 10,050 | 5,552.25 | -1,151.70 | -625.67 | -938.33 |
| V4.6 saved allocation | 15,440 | 11,003 | 4,065.63 | -2.39 | 143.59 | -91.60 |
| V4.6 fractional sizing | 15,440 | 11,002 | 1,307.28 | 525.71 | 1.71 | -66.58 |
| V5 Core | 8,049 | 4,071 | 3,769.45 | -2,435.59 | 78.01 | -73.43 |
| V5 Momentum | 6,736 | 1,385 | 4,453.83 | -3,567.16 | 23.34 | -280.97 |
| V5 Extreme Reversal | 586 | 27 | 275.56 | 1,773.08 | 200.02 | 54.27 |

Reversal had 59 consecutive losses at worst. Removing the largest Nov-Dec winner
left -$54.56 in that period. Requiring traded volume at or better than the entry
limit sufficient for the whole order during seconds [1,2) after the boundary left
381 positions, 12 wins and -$232.02 overall. The next second alone gave +$883.00.
Neither trade prints nor candle opens establish queue position, depth or access.

## Model boundaries

* Minute-close decisions use completed Coinbase BTC-USD bars for displacement from
  the pre-open minute and 12 prior returns for volatility. A Gaussian last-minute
  average model approximates fair value. These forecasts, last-tick inputs and
  drift are proxies. Spot basis, partial fills, publication delay, the V5 trained
  calibration, signed fee history and the production tick loop are unavailable
  at this coverage. This is a comparison of hypotheses, not a live P&L record.
* Load original V4 economics, exit logic and reserve functions from the two Git
  release revisions in versions.mjs. Verify release version and implementation
  digest. Both use a 67% forecast screen. A common 20-second cutoff and one
  entry attempt per market limit comparability to full production.
* V5 screen uses both sides, the quoted ask, a quarter-uncertainty deduction,
  direct taker cost and a 0.45-cent per-contract allowance. Core buys 35-65 cents
  at 4+ cents remaining edge. Momentum buys 5 to under 35 cents with accelerating
  displacement, midpoint lift of a cent or more and 1.5+ cents edge. Extreme
  Reversal requires 0.1 to under 5 cents, a directional turn, a 0.1-cent midpoint
  recovery and positive conservative edge. Maximum spreads are 2, 2 and 0.5 cents.
  V5 holds to settlement. These are explicit experimental hypotheses.
* Charge the common direct taker formula (0.07 times size times p times (1-p),
  production 0.0001-dollar precision) on buys and executed sales. No maker credit
  or settlement charge. Reserve for full exit fees. Require a same-or-better
  following minute open and book at the original limit. Depth assumption up to
  10,000 contracts is optimistic. Compare one contract, touch, a full minute
  delay, settlement-only and an additional 0.45 cents per contract per traded
  side. Official Kalshi outcomes determine settlement. Earlier sales use bids.
* At equal sizes ten net wins must cover at least twice two full losses. Test
  this at the V5 price screen and again using actual varying trade sizes across
  overlapping 12-trade blocks. A missing 10-2 sample cannot qualify. In Nov-Dec
  Core passed 38/38, V4.6 saved allocation missed 326/554 and Reversal and
  Momentum had zero matching windows. A good payout ratio alone cannot pay for
  an excess of losses.
* Use dates before August 2026 for development, August-October for validation
  and November onward as a chronological check. History has been inspected.
  This is exploratory and cannot substitute for independent future data.
  Require 80+ positions, 20+ active UTC days, a positive lower 95% day-clustered
  mean approximation, positive stressed and best-day-removed results, available
  capital and the payout checks. Rank on validation net. A later split can veto
  only. Also require superiority to the baselines and positive delayed,
  single-unit and separate recorded-forecast results. None cleared validation.

## Reproduce from a full Git checkout

Use Node 24, Python 3.11+ with requests for collection, and a new private data
directory outside the checkout. Public endpoints roll over and may revise data.
The output names must be unused. From the repository root run

```sh
D=/path/to/private-data
R=research/strike-v5-comparison
python -B research/strike-v4/archive.py "$D" inventory
python -B research/strike-v4/archive.py "$D" candles
python -B "$R/context.py" "$D/archive.sqlite" "$D/context.sqlite"
python -B "$R/bars.py" "$D/archive.sqlite" "$D/context.sqlite" "$D/tape.ndjson"
node "$R/study.mjs" "$D/tape.ndjson" "$D/report.json" 15000000 50000000
python -B "$R/trade_check.py" "$D/report.json" "$D/volumes.jsonl"
python -B -m unittest discover -s "$R" -p 'test_*.py'
node --test "$R/suite.test.mjs"
```

The last two study arguments are the stake ceiling and starting cash in
microdollars. Optional bars.py --observations takes a local JSON array of
[ticker, timestampMs, probabilityYes, uncertainty, btc, target, yesAskMicros,
noAskMicros, yesOfferHundredths, noOfferHundredths, yesDeltaPpm, noDeltaPpm].
Keep private data out of source control. Recorded observations are a separate
sensitivity test. Without them this check cannot pass. Public data sources are
[Kalshi](https://docs.kalshi.com/getting_started/historical_data) and
[Coinbase Exchange](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-candles).
