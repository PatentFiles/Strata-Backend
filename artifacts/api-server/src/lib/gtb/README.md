# GTB · Get the Bag

The initial release provides an authenticated GET /api/strata/me/gtb?budgetCents=... for KXBTC15M. It runs on the existing benchmark host. It only reads public market data and the verified in-process BRTI buffer. No owner portfolio, new worker, token, signer, account policy or credential is needed by this read. The entered budget is an analysis input and never establishes account authority. No simulated orders, trades, positions or P&L are produced.

The wallet's BTC 15-minute behavior motivates passive two-sided quotes and reducing imbalances. Quote levels, timing, shock response, liquidity assumptions and price cushions are hypotheses. The model reuses the existing price and settlement calculation. The 1 cent cost allowance in the dashboard is a sensitivity assumption. It is not a verified fee or positive return. A resting order can fill on the wrong side of a move or have no fill at all.

## Scope and rollout

Baseline components are the authenticated owner router, common Kalshi public reader and benchmark valuation. GTB never changes the saved bot, release settings, account funds, Warren, Champion or crypto scheduling. The only routing change sends an exact GTB GET to the BRTI host, with owner verification on both sides of the proxy. Other paths keep their prior routing. The paired UI ignores stale, invalid or account-switched responses.

The journal and order adapters are staged separately. Nothing in the serving route constructs a trading client. journal.sql is outside automatic migrations. Its local integration test uses an empty disposable PostgreSQL 17 instance on loopback. The test role owns that database. No production schema or data is written.

A funded implementation still needs owner-scoped ledger and policy bindings, strategy-specific order evidence, current maker fee and tick verification, global STOP and lease integration, a recovery worker for unresolved claims and settlement, and real venue qualification. Do not reuse another strategy ID, consent, or account grant. The order adapter leaves unknown results pending reconciliation and never treats acknowledgement as a fill. The journal must never be used as a separate source of funds. A portfolio cap must include all other positions and orders. No trading can be activated by the analysis HTTP contract.

## Tests and rollback

Run in artifacts/api-server with workspace dependencies installed and Node 24.

    pnpm exec esbuild src/lib/gtb/engine.test.ts --bundle --platform=node --format=cjs --external:express --external:pg --outfile=dist/gtb-engine.test.cjs
    node --test dist/gtb-engine.test.cjs
    pnpm exec tsc --noEmit
    pnpm run build

For the native test use only a disposable loopback database named strata_gtb_isolated on port 55921 owned by gtb_local. It resets only its three local tables. Set GTB_LOCAL_POSTGRES_TEST to 1 for this invocation.

    pnpm exec esbuild src/lib/gtb/journal.postgres.test.ts --bundle --platform=node --format=cjs --external:pg --outfile=dist/gtb-pg.test.cjs
    node --test dist/gtb-pg.test.cjs

Require the tests, protected CI and release health to pass. Revert the frontend panel first, then the server change. No rollback of financial data is necessary for the read-only release. Never represent these tests as evidence of a funded trading edge.
