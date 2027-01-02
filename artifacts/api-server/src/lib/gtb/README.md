# GTB · Get the Bag

The 2.0 equal-cash change is a test candidate. See [sizing checks and rollback](SPLIT.md).

GTB is an independent owner selection for Kalshi KXBTC15M. The dashboard opts into the extended catalogue with `gtb=1`. Select GTB, save the maximum stake including fees, then save the bot. Review the owner account and use ARM and START separately. Changing the release or policy requires saving GTB again. Nothing about merging, deployment, the comparison budget or viewing the page starts trading.

## Execution and evidence

The authenticated GET /api/strata/me/gtb?budgetCents=... describes a flat-inventory quote using the live benchmark and public book. Only the selected worker has access to account inventory, balances and maker order submission. The original standalone journal and order examples are outside this path.

- The owner review explicitly covers short-lived post-only orders and automatic sizing. Server checks bind it to the policy, release, selection revision, account and strategy fingerprint. There is no fallback to another bot.
- The planner combines BRTI, strike, remaining time, book depth and uncertainty. For balanced inventory, allocate half the saved stake per side in whole cents and size each leg independently. Include the cost allowance on each contract and leave any odd cent unused. Both orders can fill at different quantities, exposing the residual to settlement. No automatic upgrade of prior sizing consent. For an imbalance only bid for the missing side, rounded down. Skip if the bound, age, fee terms or whole-contract check fails.
- The cumulative gross purchases plus fees in one market, including pending orders, must fit the stake and risk limits. Returning matched collateral does not refill this budget. It resets in another market. Losses across markets can exceed a single stake.
- Reserve both sides in one production ledger transaction. Each dispatch is claimed before sending. Check the fence, account, evidence and one-use permit at submission. Orders expire at the venue within eight seconds. An uncertain acknowledgment stays unresolved until signed records reconcile. A new worker may only recover, cancel and settle stale work.
- Opposite fills release collateral at one dollar per matched contract. Signed cash and net positions must agree. A remaining leg can lose its cost and fees.

The model, timing, allowance and sizing are hypotheses. On-chain fills do not disclose private quoting logic or cancellations. No profitability or exact replication claim follows from the tests.

## Verification and rollback

Baseline at implementation was Strata-Backend a82ebed8 and TradingApp d638b0a. Reject a rollout that changes existing bot identities, permits an unowned order, duplicates a claim, exceeds the saved budget or loses ledger conservation. Confirm both Railway roles report the same commit and the benchmark buffer is current.

For an isolated test, create an empty local PostgreSQL 17 database named gtb_automatic_local on 127.0.0.1 port 55921 with local user gtb_local. Load fixture.local.sql using psql with ON_ERROR_STOP, then supabase/migrations/20270101202042_gtb_owner_selection_and_quotes.sql and supabase/migrations/20270102181500_gtb_split_stake.sql, in order. The fixture has no user records or production credentials. From artifacts/api-server with Node 24 and dependencies installed, run the following only with DATABASE_URL pointed to this disposable database and NODE_ENV set to test.

```sh
pnpm exec esbuild src/lib/gtb/live.postgres.test.ts --bundle --platform=node --format=cjs --external:pino --external:pino-pretty --external:pg --external:express --outfile=dist/gtb-auto-test.cjs
GTB_LOCAL_POSTGRES_TEST=1 node --test dist/gtb-auto-test.cjs
```

For rollback, stop and reconcile any selected GTB accounts first. Preserve all evidence and financial rows. Revert the paired changes, keeping a compatible reader for recorded activity. Use rollback-unused.sql only if no GTB data exists. With any GTB activity, retain the additive schema and roll forward.
