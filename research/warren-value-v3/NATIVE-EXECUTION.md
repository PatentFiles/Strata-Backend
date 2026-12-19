# Warren V3 native execution candidate — binding version 1.0.0

## Release boundary

This is an independently versioned, tested **native execution candidate**, not a live V3 release. The value model/specification remains unchanged. No production worker, route, strategy selector or startup imports this candidate. No migration runs automatically; no runtime-role privileges are granted. Starting the existing Warren bot still starts the owner's saved strategy.

Native PostgreSQL tests use a new loopback database, synthetic provider observations and ephemeral RSA keys. They are evidence of software behavior, not recorded-market provenance, a calibrated probability model, real execution performance or profitability.

## Implemented

The coordinator binds the existing V3 event reducer to the existing production account, intent, position and financial-event tables. It does not introduce a second balance. Account locks, immutable source/event records, exact microdollar amounts, quantity-hundredths, conservation checks and scoped relational checks protect each transaction.

Preparation reserves cash atomically with its immutable intent. A submission claim commits before any possible POST. A process-local, nonserializable one-use capability is minted only after an acknowledged commit. An uncertain commit, lost acknowledgment, process exit or restarted process cannot mint it again. This provides at-most-once local submission, not an unsupported promise of exactly-once exchange execution.

A second locked transaction rechecks owner identity, credential fingerprint, worker holder/fence, strategy selection, approved owner financial policy, STOP/KILL, fee terms and mandatory financial qualification. The raw-wire check revalidates the native connection, plan freshness, venue expiration and the exact account/request binding. Server-side RSA-PSS transport signs the fixed official endpoint; redirects and mutation retries are disabled. Keys are never returned or logged.

Cancel acknowledgment never releases money. The trusted reader must supply complete authenticated history, full fill totals, unchanged fill identities, exact positions and the distinction between total settled cash and spendable cash net of resting reserves. Partial fills, cancel/fill races, sell basis, settlements and repeated observations are posted once to the shared ledger. Unspent protection remains reserved while a position exists.

Repeated same-market entries use distinct immutable sources and client IDs. They require terminal evidence, reconciled flatness, no reservations or unresolved orders, the existing cooldown and a fresh decision. STOP blocks entries while allowing independently authorized protective exits. Global/account KILL still prevents new submission; read-only recovery and cancellation do not need entry-model qualification.

Contradictory authenticated history is retained in an observation, never rewritten into a guessed balance. Only that specific financial-evidence refusal may clear automatically after a newer complete matching proof. Unrelated controls are not cleared. Historical late fills outside the current lifecycle require explicit reconciliation support before live qualification.

## Still required before production activation

1. Implement and qualify the production authenticated evidence reader and the mandatory financial-qualification adapter. They must bind original retained market/fee/queue/fill records, the exact strategy implementation, genuine owner-selected V3 terms, current risk capacity and complete account history. Statistical fixtures and self-declared JSON flags cannot substitute.
2. Complete production composition, owner self-service V3 selection, worker scheduling, lease/fence handoff after restart, and mixed historical V3/legacy-account reconciliation. The existing IOC-only readers cannot simply be reused for GTC or fed a V3 plan as a legacy request. Do not widen the selector or copy a legacy policy to bypass these requirements.
3. Stage and verify the additive SQL, least-privilege grants, real-provider read-only fixtures, deployment compatibility and recovery before any live admission. The production schema has not been changed by this release.
4. Supply original recorded-market evidence meeting the existing V3 qualification gates. Synthetic tests do not establish this evidence or an expected profit.

The mandatory adapters deliberately have no permissive production fallback. Missing evidence does not acquire authority by setting an environment variable, finding a claim row, or passing unit tests.

## Validation

From the repository root:

```sh
node scripts/update-warren-native-manifest.mjs --check
node scripts/update-warren-independent-manifest.mjs --check
pnpm run typecheck
node research/warren-value-v3/run.mjs test
cd artifacts/api-server
node --test scripts/warren-native-boundaries.test.mjs scripts/warren-independent-boundaries.test.mjs scripts/warren-runtime-boundaries.test.mjs scripts/champion-warren-nonregression.test.mjs
node scripts/run-v13-disposable-postgres.mjs src/lib/warren-execution/v3/native.postgres.test.ts
node scripts/run-v13-disposable-postgres.mjs src/lib/warren-execution/v3/legacyCompatibility.postgres.test.ts
```

The compatibility harness runs the existing production-ledger acceptance suite with the additive schema installed. The shared full-schema test manifest also applies this staged SQL in disposable databases only. Its concurrency baseline explicitly compares the unchanged legacy 24-field contract rather than treating new strategy metadata returned by SELECT * as a legacy field. It does not claim to qualify switching a live account containing V3 history back to an IOC-only reconciler.

## Deployment and rollback

Before deployment, verify the native manifest, the unchanged independent-core manifest, all exact-head checks, and that the candidate is not present in live worker/startup imports. Verify the deployment SHA separately; a merge is not proof of a successful deployment.

For this dormant code release, revert the code commit without changing any account state. Do not run the SQL at startup. If a later staged installation has any native financial history, retain the schema, claims, fills, settlements and reconciliation path; disable only new V3 admissions and forward-fix. Never delete financial rows, restore an old cash value, clear a reserve manually, resend an uncertain POST or drop the source column as a rollback shortcut.

Official endpoint references verified December 18, 2026:
- https://docs.kalshi.com/api-reference/orders/create-order-v2
- https://docs.kalshi.com/api-reference/orders/cancel-order-v2
