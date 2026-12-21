# STRIKE Quantitative Engine V4

Research implementation, **not selectable or qualified for trading**. Source:
[spec, market, economics, engine and journal](../../artifacts/api-server/src/lib/strike/v4).
See the [source audit](../../docs/strike-v4-audit.md) and [verification log](../../docs/strike-v4-verification.md).
No new database objects, financial authority, credentials, scheduler or worker.

## Phase 2 research additions

The settlement baseline remains the adopted probability. Candidates A–G are
scored independently and are not promoted without chronological out-of-sample
gain and a separate review. Same-side scale-in is allowed only while the
research journal is `HELD`, the exit decision is `HOLD`, recorded market risk
already includes the open position, cooldown has elapsed, and the incremental
size independently qualifies. Live catalog selection still admits only C52 and
Warren. `GET /api/strata/me/strike-v4` remains the mixed-rollout status contract.
`GET /api/strata/me/strike-v4/console` is the expanded research console and
always reports selection disabled.

```sh
node research/strike-v4/recorder.mjs <directory> 1
node research/strike-v4/historical.mjs <settled-ticker>
```

The public recorder stores no credentials, submits no orders and writes no
financial ledger. BRTI and model probabilities stay missing unless a licensed
benchmark observation is supplied by a separate authorized process. Public
candles, trades and finalized results cannot validate executable depth.
Raw observation files and BRTI samples are retained for 14 days. Compact
derived market evidence, without raw BRTI prices or book ladders, is retained
for 400 days so 30-day and lifetime reports remain reproducible.
Coinbase BTC-USD is recorded only as read-only KXBTC15M intelligence. Complementary
YES/NO scans, maker-versus-taker models, lead-lag statistics and candidate
A–G regime scores stay research reports and do not submit orders or change a
saved Warren or C52/C53 selection.

## Offline engine

After `pnpm install --frozen-lockfile` use Node 24 from the backend root:

```sh
node research/strike-v4/run.mjs identity
node research/strike-v4/run.mjs test
node research/strike-v4/run.mjs evaluate snapshot.json
node research/strike-v4/run.mjs study plan.json snapshots.json outcomes.json executions.json
node research/strike-v4/run.mjs report public-scenario.json <releaseSha> new-report.json
```

`identity` includes the SHA-256 of canonical config and a separate SHA-256 of the
ordered, LF-normalized source-digest manifest including imported pure V3 dependencies.
Changing either splits studies. The runner rejects imports outside that source set.
`evaluate` takes a single [Snapshot](../../artifacts/api-server/src/lib/strike/v4/engine.ts);
see `fixture()` in the adjacent engine test for a synthetic, nonfinancial example.
Use fresh immutable snapshots per decision. `study` runs that same evaluation on
an array of snapshots before joining outcomes. A malformed input aborts; never carry
an old plan forward. Keep missing scheduled decisions missing. The research study
is one prespecified time per market, not an event-driven fill simulator.

Capture actual terms, status and source/receipt clocks; use native side-price
snapshot and contiguous WS updates (`use_yes_price=false`), integer microdollar
prices, quantities in hundredths, whole entry sizes, residual sells in hundredths.
The fixed tick supplied must describe every retained level. Unsupported ladders,
missing 1 Hz sample coverage, market overrides, missing account precision or
stale evidence refuse evaluation. `officialTermsDigest` and `fees.marketMetadataDigest`
bind the same canonical terms object. `rulesDigest` and `scheduleDigest` refer to
the original external documents. Supply a scoped V3 fee-evidence envelope with its
`feeTermsDigest`, plus receipt time. Integer cash inputs are unsigned decimal
microdollar strings. `cash` is before `reserved`; `allocationRemaining` and
`exchangeRemaining` (contracts) are after other commitments. Separate gross market
and correlated exposure must cover **all** strategies. The caller must retain
the independently captured original bytes. Local digests cannot prove authenticity.

### Contract and assumptions checked 2026-12-19

- [Series](https://external-api.kalshi.com/trade-api/v2/series/KXBTC15M) and
  [finalized market example](https://external-api.kalshi.com/trade-api/v2/markets/KXBTC15M-26DEC191930-30):
  CF Benchmarks BRTI simple average versus official opening target, equality YES,
  two decimal places. Verify each market's actual active state, close, strike and
  rule changes; early closure or a different duration is not authority to trade.
  [BRTI feed](https://docs.kalshi.com/websockets/cfbenchmarks-value): one-second
  observations in `(close−60s,close]`, not 5 Hz signal samples. Reuse V3's
  provisional accumulator, realized volatility and correlated future-level variance.
  Adjust continuous threshold by half a cent; stress the rounding boundary.
  No exact midpoint rule is inferred. Only a finalized official result labels a market.
- The random-walk baseline uses no fitted drift. Momentum, acceleration, displacement
  from recent mean, imbalance and microprice are diagnostics, not assumed alpha.
  Stress width varies with short vs long realized volatility; aligned external
  BTC/USD basis widens the envelope, missing discovery adds a penalty. This is
  a heuristic haircut, not a calibrated confidence interval.
- [Fees](https://kalshi.com/docs/kalshi-fee-schedule.pdf) and
  [rounding](https://docs.kalshi.com/getting_started/fee_rounding): only quadratic
  multiplier 1, no maker surcharge or settlement fee. Taker `0.07 × q × p × (1-p)`;
  round up to microdollars then round signed proceeds down to the verified account
  grid. Assume one match per consumed level, never credit advance rebates.
  Actual per-order accumulator rebates and fragmentation require signed evidence.
  Reserve at the limit with worst centicontract fragmentation and sell buffer.
- [Orders](https://docs.kalshi.com/api-reference/orders/create-order-v2) and
  [cancellation](https://docs.kalshi.com/api-reference/orders/cancel-order-v2):
  scenario prices here are side prices, **not** YES-axis wire prices. Model IOC
  versus a same-side post-only GTC quote using supplied fill fraction, queue
  haircut, latency, adverse selection and cancellation costs per side. These
  scenarios are not empirical fills. Passive is never an eligible engine action.
  The [journal](../../artifacts/api-server/src/lib/strike/v4/lifecycle.md) accepts
  passive fixtures to test cancellation races only. ACK is not finality.
- Rank positive, haircut-adjusted total value on both ladders; require the
  marginal unit to clear the floor too. Bound quarter Kelly by available funds,
  owner limits, concentration, correlated risk, depth and exchange capacity.
  A sell requires full visible depth and net advantage over the upper holding
  estimate. Do not infer fills from these quotes. Settlement and executable exit
  economics are separate. `admit` recomputes a same-tick sweep and journals the
  modeled reserve, deterministic plan and one-use IOC claim. No database reservation
  or POST occurs. Unknown outcomes retain the reserve through final flat proof.

### Status, compatibility and rollback

`GET /api/strata/me/strike-v4` requires AAL2, follows existing DB-selected owner
routing, and identifies the responding build. An old upstream can return unavailable.
Only metadata is returned by default. `report` creates an **operator-reviewed
public research scenario only**: never use a customer's snapshot. The optional
`STRATA_STRIKE_V4_REPORT_FILE` and `STRATA_STRIKE_V4_REPORT_DIGEST` refer to
a bounded JSON file and its byte digest. No release pin or approval is needed for
ordinary operation. A mismatch hides evidence. `calibration` may be populated
only from held-out matched market forecasts (`markets`, `brier`, `logLoss`);
the generator leaves it null. Confirmed fills and realized net always remain
null until a scoped authoritative V4 ledger binding exists.

Before release, require exact-head review and CI, PG16/17, paired auth/router
and two-owner browser verification. Publish compatible research status before
the UI. Roll back by removing the optional snapshot and reverting the UI and
route changes through protected review. No data reverse-migration, consent change
or bot restart is necessary. Use independently verified service images; never
alter running financial sessions to force SHA alignment.

Production is separately blocked on continuous authenticated recording and
walk-forward evidence, independently audited fee/fill parity, account-bound
selection and policy, actual ledger-backed PREPARE/FINAL lease and risk checks,
signed reconciliation, STOP/KILL and recovery integration. Do not connect a
research journal to an exchange. Explicit authorization is required for activation.

## Recorded-market validation

The standalone `cli.mjs` scores already recorded **`strike-quantitative-v4` / `4.0.0`** decisions. It imports no app modules, requests no credentials, and has no database, account, order, release or promotion path. A finalized price series alone cannot establish strategy performance.

## Run from `Strata-Backend`

Node 22.23+ or 24, built-ins only. The tests are synthetic and mock the network.

```powershell
node --test research/strike-v4/validate.test.mjs
node research/strike-v4/cli.mjs plan.json observations.json
node research/strike-v4/cli.mjs plan.json observations.json outcomes.json executions.json
```

The first input is an object; each other file is a JSON array. The final two files are optional, in order. Use `[]` for unavailable evidence. The offline CLI prints the report as JSON to stdout and exits nonzero on malformed evidence. Keep inputs and reports local and outside version control.

Only this optional command uses the network:

```powershell
node research/strike-v4/collect.mjs 100
```

It makes **one** anonymous `GET https://external-api.kalshi.com/trade-api/v2/markets?series_ticker=KXBTC15M&status=settled&limit=100` (default 25, maximum 100; 12 seconds, 2 MiB, no redirects/retries). It keeps only finalized binary YES/NO outcomes and reports the skipped count. It exclusively creates `research/strike-v4/tmp/outcomes-<receivedMs>.json` in the backend's ignored `tmp` directory. This is a recent page, not a complete historical universe. Don't choose the test schedule from its results. The public page cannot supply a decision-time book, observed features, fills, fees or original receipt clocks.

## Parent engine adapter

```js
import { validateStudy, recordHash } from './research/strike-v4/validate.mjs';
const report = validateStudy({ plan, observations, outcomes, executions });
// While preparing a separate execution record for an exact observation:
const decisionHash = recordHash(observation);
```

Pass plain JSON data, with no other fields. Times are positive integer Unix milliseconds. SHA-256 values are 64 lowercase hex digits without a prefix. Prices and cash are **cents**, quantity is contracts, and probabilities are fractions, not percentages. Tags (`kind` on a source, `reason`, `regime`, `exitReason`) use 1–120 characters from letters, digits, `_ . : + / -`; use reason codes, never private text. All tickers must be `KXBTC15M-…`.

1. Both the plan and **every** observation carry `strategyId: "strike-quantitative-v4"`, `version: "4.0.0"`, `parameterHash` (the engine's frozen parameter digest) and `implementationHash` (digest of the exact immutable engine implementation or its build manifest). Never substitute either for the other. A change requires a separate study.
2. Plan adds `markets: [{ticker, decisionMs, closeMs}]` in strictly ascending decision order, `warmupMarkets` and `testMarkets` (positive integer sizes), `purgeMs` (nonnegative integer), and `bankrollCents` (positive stress capital). Optional `datasetKind: "RECORDED" | "SYNTHETIC"` defaults to `UNVERIFIED`; optional `registeredMs` must precede the first decision. Freeze the schedule and archive its `recordHash(plan)` **before** observing results. Use exactly one timestamp per market in `[closeMs - 900000, closeMs)`. The validator enforces the supplied schedule, not independent proof of advance registration.
3. Observation adds `ticker, decisionMs, regime, reason, pYes, action, sources`. `pYes` always forecasts the YES outcome, even for a NO entry. `action` is `"YES" | "NO" | "ABSTAIN"`. For entries also supply `entryCents` (decision-side quoted price, strictly between 0 and 100), `quantity` (positive), `expectedNetCents` (total after-cost expectation for the attempt, or `null` when unavailable). Abstentions omit all three entry fields; preserve their `pYes` when available or explicitly set `null`. Do not replace a missing observation with an abstention.
4. `sources` is a nonempty array of `{kind, sha256, observedMs, receivedMs}`. Include each input's original digest and clocks, including evidence supporting an abstention. Require `observedMs <= receivedMs <= decisionMs`. An observation without this evidence is missing. Don't restamp old data, pass the engine any outcome or execution fields, or select the best of multiple decisions. Preserve the entire scheduled cohort even when evidence is missing.
5. `outcomes` is the separate collector array: `{ticker, status: "finalized", result: "yes" | "no", closeMs, settledMs, receivedMs, sha256, url}`. The digest is of the returned page bytes, not each projection. Settlement must be at or after the exact close and no later than receipt. Unmatched page records are counted, duplicates rejected. No provisional or proxy labels.
6. `executions` is separate and optional. Supply at most one sanitized aggregate per `(ticker, kind)`. Required fields: `ticker, kind, decisionHash, sha256, entryMs, receivedMs, filled, fillCents, feesCents, exit`. `decisionHash` is `recordHash(observation)` (recursively sorted JSON object keys, array order retained). `sha256` uniquely identifies independent execution evidence for this attempt. `entryMs` is the fill/attempt clock, at or after decision and before close. `receivedMs` is receipt of the complete execution evidence, no earlier than the relevant exit or settlement. `filled` is the total filled quantity, at most requested; `fillCents` is volume-weighted side price. `feesCents` is the explicitly evidenced **total** across entry and exit, including applicable settlement costs.

Execution `kind` is `MODELED` for independently modeled attempts or `ACTUAL` only for externally reconciled execution records on a `RECORDED` study. Never infer actuals from quotes, model output, a settlement or an absent execution. Never pass raw account records, keys or identifiers. Exit variants:

- `SETTLEMENT`: hold all filled contracts to the official result.
- `EARLY`: add `exitMs, exitCents, exitReason` for a complete pre-close sale, with volume-weighted cents per contract. Mixed exits or incomplete cost records are unsupported; leave them missing.
- `NO_FILL`: documented attempt only, with `filled: 0, fillCents: null, feesCents: 0`.

The caller retains original evidence. Hashes and clocks establish a reproducible input contract, **not** authenticity, source completeness or live parity. Reused outcome data as decision evidence, repeated execution digests, unknown keys, invalid times and identity drift fail validation. Reports explicitly set `provenanceVerified`, `promotionAuthority` and `executionAuthority` to `false`.

## Cash precision and VWAP

One USD = 1,000,000 micros; one cent = 10,000 micros. Enter `quantity` and `filled` in multiples of 0.01 contracts. `entryCents` is the quoted price, in 0.01-cent ticks from 0.01 through 99.99. `bankrollCents` and `feesCents` must convert to whole micros. The validator rejects excess precision, including on warmup and unsettled fills. The CLI checks original JSON number tokens for lost digits; the library sees the decimal representation of the JS numbers supplied to it. Never round upstream data to get past validation.

For each filled leg use **one** of these representations:

- `fillCents` (or `exitCents` on an early sale) may be a finite decimal VWAP between 0.01 and 99.99. The per-unit average need not be on a tick, but `VWAP × filled × 10000` must equal an integer. For example, 0.02 contracts at 40.005 cents cost 8,001 micros.
- For a repeating average or when the exact total is available, supply `fillCents: null, entryCostMicros: 12001` for e.g. 0.03 contracts; equivalently use `exitCents: null, exitProceedsMicros: 15002` for an early sale. These **exclude** fees. Use evidenced integer totals within the price bounds, not a rounded VWAP. Do not supply a price alongside an aggregate or a cash total for a nonfill.

Cash arithmetic uses integer `BigInt` units. JSON `grossMicros` (pre-fee P&L), `feesMicros`, `netMicros`, `entrySlippageMicros`, `risk.maxDrawdownMicros` and related integer fields are authoritative for the reconstruction. Unsafe integer amounts are refused. `*Cents` views are for display. Forecast expectations, means, rates, confidence bounds and score differences are statistics, not cash postings, and may be fractional.

## Interpreting the report

- `rows` preserves every scheduled market, missing values, abstentions and joined evidence. `fold: null` is warmup. `folds` partitions the remaining schedule chronologically into nonoverlapping tests, including a short last block. For each expanding training window only prior observations with official outcome **receipt strictly before** the first test decision minus `purgeMs` count as available. A newly downloaded historical page cannot retroactively train earlier folds. No refitting or optimization occurs. Zero eligible training markets is reported, not evidence of a fitted walk-forward experiment.
- `test` pools only held-out markets. `forecasts` scores all available `pYes` values with matched outcomes, including abstentions: Brier, natural log loss (realized probability floored at `1e-15`), predicted versus observed rates and 10 equal-width calibration bins (last includes 1). `groups` splits observed rows by regime, direction, decision hour UTC, 10-cent entry band (lower bound) and remaining time. `byExit` is lane-specific.
- `MODELED` and `ACTUAL` never substitute for each other. Fill rates use attempts with evidence. P&L requires both execution and official outcome, including for early exits and no-fills. Net = filled × (side payout or sale price − fill price) − total fees. Positive entry slippage means worse than quoted and is **not deducted twice**. `netExpectancyCents` includes documented nonfills, `netPerFilledMarketCents` excludes them. `expectedVsRealized` matches only attempts with an expectation; error is realized minus expected. These are reconstructions, not ledger balances. Missing data never earns zero P&L; conditional subsets may be biased.
- Risk uses realized-time cumulative net, starting at `bankrollCents`. Drawdown is peak-to-trough in cents; profit factor is summed gains / absolute losses (`null` without losses). `allFillsLose` removes every recorded stake plus fees at fixed size and reports first depletion and terminal capital; it is a stress scenario, not a ruin probability or a funding simulation. No intratrade marks, compounding, account rounding or concurrent capital constraints are modeled.
- Brier and per-lane net expectancy have deterministic 95% percentile intervals from 2,000 whole-market bootstrap draws (seed 400, `null` below two scored markets). They assume exchangeable markets; serial dependence, missingness, small samples and repeated comparisons can make them misleading. No claim of profitability, approval or deployment follows from this report.

### Historical calibration comparison

Each fold freezes `calibrationTraining` before its first decision. Only prior forecasts with an official label received **strictly before** that fold's purge cutoff enter the ten fixed probability bins. An eligible prior abstention with a forecast counts; a missing forecast does not. Within the test forecast's bin, let `n` be the training count and `y` the training YES count. The diagnostic `baselinePYes = (y + 20 × pYes) / (n + 20)` gives history weight `n / (n + 20)` and shrinks sparse bins toward the raw forecast. The 20-observation prior is fixed, not optimized. The fold reports counts, rates and weights per bin.

`forecasts.historicalCalibration` compares raw and baseline Brier and log loss on the **same** held-out markets; negative `baselineMinusRaw` favors the baseline. Empty training bins produce `null` predictions and increment `unsupported` among otherwise scored forecasts. No pairs means null scores, not a tie. The diagnostic never replaces a probability, changes decisions or alters P&L (`adopted: false`).

### Finite-horizon capital stress

`test.MODELED.depletionStress` and `test.ACTUAL.depletionStress` require at least 96 consecutive 15-minute held-out markets, at least 30 filled markets in that lane, complete observations and outcomes, evidence for every attempted entry, and realization by the next decision. Otherwise `score` is `null` with a reason. These are research minimums, not proof of statistical power. Observed abstentions and documented nonfills preserve their zero-cash time slots; missing evidence never becomes zero.

For each of 2,000 deterministic paths (seed 401), sample overlapping eight-market blocks uniformly with replacement from the ordered test history, keeping the order within each block. Starting from `bankrollCents`, apply realized net micros at recorded sizes for at most 96 markets (24 hours). `score` is the fraction of paths hitting equity ≤ 0 at any step. It is a conditional stress score, not a forecast of real-world ruin, a funding check or a promotion criterion. Dependence beyond two hours, changing sizes, future regimes and unobserved losses are not modeled.
