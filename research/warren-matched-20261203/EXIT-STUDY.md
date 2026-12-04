# Shadow recross study

This is an offline research command, not a service or an order path. Leave the live strategy, personal selections, stake, five-second evidence cutoff, and STOP/KILL unchanged. There is no migration or frontend change to publish.

The entry report has a `matchedStudyComparisons` section with Champion, Champion plus the preregistered Warren variant, a matched PREPARE control, and one reconsideration. The control isolates the effect of changing PREPARE timing from the effect of reconsidering once. All four use the same complete market intersection in each split, latency scenario, and fee mode. Partial/zero fills and losing markets are retained. Empty coverage returns null for economic results. Drawdown is calculated from closed-market net results, not intratrade equity marks.

The independent exit study varies only the wrong-side recross: require two distinct BTC source observations at least two receipt-clock seconds apart while the wrong-side condition persists. Momentum invalidation remains immediate. The current exit and hold-to-official-settlement benchmark share the same frozen fill, cash debit, fee and minimum exit floor. STOP, KILL or an integrity intervention excludes the affected window in all three lanes. The simulator cannot authorize a close or prove a displayed bid would have filled.

## Run on the capture's reviewed commit

Use the capture and fee-export procedures in `README.md`. Store every input and output outside Git. Set the external data directory and use absolute file paths, because the child runner uses the API package directory. Register before capture starts using a verified digest of the baseline entry policy and a JSON array of regression-only market tickers. Keep a timestamped copy of that plan independently; the SHA is a content check, not a trusted timestamp.

```powershell
$runner = 'artifacts/api-server/scripts/run-warren-matched-research.mjs'
node $runner exit-study register $experiment $baselineEntryPolicyDigest $exclusions $plan
# Once the captured journal has closed and independently verified frozen entries are available:
node $runner exit-study seal $experiment $capture $plan $frozenInput $manifest
node $runner exit-study $experiment $capture $plan $manifest $exitReport
node $runner replay $experiment $capture $entryReport
```

The frozen input is a JSON object with `entries` and `controls` arrays. Its exact contract is `FrozenEntry`/`EntryManifest` in `exitStudyPolicy.ts`. Freeze a complete baseline cohort independently of exit outcomes. Record held side, filled quantity in contract hundredths, fill and availability times, gross cost, fee, actual cash debit (integer microdollars), approved protective floor (price ticks of $0.0001), receipt and policy digests, and source provenance. Do not infer order fills from signals or bids, create fee receipts from today's terms, or infer absence of hard controls from an incomplete export. This implementation accepts one frozen position per market; do not aggregate independent positions or multiple partial entries with different availability times to make them fit. Retain excluded cases in the external cohort accounting. The seal binds the original captured bytes, the registered plan and normalized manifest. It is not an exchange signature.

Study reports contain paired eligibility, reason counts, per-attempt quote age and visible/filled size, fees, classified later winners/losers, upside forgone and losses avoided versus settlement, and closed-trade drawdown. Operationally censored or incomplete trajectories do not get zero-dollar P&L. Do not compare unlike fee/latency cohorts, treat independently seeded fixtures as historical data, or activate either change from this report. Revert the study PR to remove the tool; no account action or database rollback is needed.
