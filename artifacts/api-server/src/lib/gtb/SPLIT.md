# GTB 2.0 test plan

Baseline backend 6c63f819 and frontend 0bdb0a3. Existing GTB limits balanced quotes by the smaller one-sided quarter-Kelly estimate. Change only GTB, its selection terms, history compatibility and its displayed allocation. Compare against this baseline. No live activation, account writes, risk policy changes or production migration.

The test version gives each side half the saved market stake in whole cents including the existing per-contract cost allowance. Unused cents and unused room stay unallocated. Independent contract counts can leave a position even when both orders fill. The rule changes quantity, never the fair-value limit price. Unmatched inventory may buy only the missing side, capped by the whole gap. Use the same verified fee schedule, cash, book, risk, stop and unknown-order controls. Never reuse matched collateral. Account-scoped gross spend must survive restarts and re-pricing.

Reject a release on any overrun, incorrect partial netting, duplicate dispatch, stale approval reuse, missing history, or an unverified trading edge. Verify isolated unit, browser and disposable PostgreSQL behavior. Keep this out of live builds pending evidence. Roll back by reverting the change with the existing release selected. If ever deployed, stop and reconcile first, retain compatible history readers and both identities, and disable new split selections before reverting order sizing. Never rewrite past grants or fills.

## Side-by-side verification

The read-only comparison shows the candidate on the dashboard. The existing automatic release remains the default for selection and orders. Build with esbuild --define:GTB_EQUAL_CASH_TEST_BUILD=true only in the isolated test deployment with both migrations. Re-run the native suite both with and without that value. Neither migration changes account selection. The new identity requires the existing owner save flow. An older grant can only be used to reconcile an old trade on the new release.
