# Confirmed Up rebound

This V5 signal is independent of the existing sub-five-cent reversal score.
It observes live public data without credentials and has no trading authority.
It does not change the V4 or Champion worker, owner selection, ARM, START or
funded V5 release. The historical results do not support enabling it.

## Observe one real market

From the repository root with Node 24, run

```sh
node research/strike-v5-comparison/reboundMarket.mjs --wait
```

The operator command selects the single active KXBTC15M market. It waits for
the end of minute 14 of that market only. Omit the flag for an immediate
check. The two completed one-minute candles must arrive before three seconds
have elapsed. A delayed or missing bar cannot generate a late signal.

The Up ask must start above 1.7 cents, fall to 1.6 cents or less with a
trade below 1.6 and recover to above 5 and at most 10 cents at the minute
close. After the three-second delay, read the highest NO bid to measure the
Up offer and displayed size. The ceiling is the lower of ten cents and
the observed signal ask plus half a cent. A 9.9-cent ask therefore has a
10-cent maximum even though the next tick above 10 cents is 11.

ASK_OBSERVED means a public quote within the limit. ABOVE_LIMIT means it
moved away. NO_PATTERN denotes an evaluated non-match. Missing, crossed or
late data are separate from a non-match. A local clock or REST receipt cannot
prove exchange freshness, queue access or an actual fill. No signals are
persisted in an account and no orders are simulated on live data.

## Reproduce the historical comparison

Use the existing [archive instructions](README.md) and a private directory.
The first command reads SQLite in read-only mode and queries public trades for
each matching market. Its output must be a new file. The second uses a full
Git checkout to verify and load the V4.6 cost and reserve code.

```sh
D=/path/to/private-data
R=research/strike-v5-comparison
node "$R/reboundTape.mjs" "$D/archive.sqlite" "$D/new-rebounds.json"
node "$R/reboundStudy.mjs" "$D/new-rebounds.json" 50000000 15000000 10000 50
node --test "$R/suite.test.mjs"
```

Amounts are example cash and stake in microdollars, allocation in basis
points and maximum whole-contract test size. Run a continuous balance per
scenario. Check the full stake allocation and available cash including
worst-case buy fragmentation and exit reserve. Skip an unaffordable lot.
Debit the direct 7% quadratic taker fee on a single aggregate purchase and
hold to binary settlement. A reserved exit fee is never booked as profit.
Pricing uses the worst permitted price with either zero or 0.5 cents of
additional room. The volume proxy requires sufficient Up-taker volume at
or below that price during the next second. The stricter initial-price
proxy also rejects any expensive trade in the earliest Up-taker timestamp
group. Both are optimistic about order-book access. Neither uses a future
price to set the limit. No partial fills, calibration or certain execution
can be inferred. December's motivating screenshot is outside this rule.

### Reference run through 31 December 2026, 13:45 UTC

Of 36,125 settled markets, 27,351 passed the metadata and price-grid
checks. 22,291 had usable inputs and 65 matched, including 11 Up results.
The trade check inspected 26,557 prints. This history has already been
examined. These are exploratory comparisons on overlapping observations.

For the example wallet above, 50 contracts, the stricter price check and
half-cent allowance produced these modeled results over about 289 days.

| Delay | Positions | Wins | Net USD | Peak drawdown |
| ---: | ---: | ---: | ---: | ---: |
| 0.5 s | 35 | 3 | 12.01 | 63.4% |
| 1 s | 38 | 5 | 97.07 | 51.6% |
| 2 s | 34 | 3 | 15.69 | 51.1% |
| 3 s | 25 | 1 | -46.20 | 93.6% |
| 4 s | 40 | 3 | -7.36 | 79.8% |

All 12 three-second variants lost money. A favorable delay picked after
looking at the outcomes cannot establish profitability. An independent
test would need actual timestamped depth and verified execution economics,
plus the existing release, custody and owner checks. This module is absent
from order routing. Reverting this change needs no migration or ledger edit.
