# Owner-selected Champion direction

Review candidate only. Execution is disabled. This change never selects an amount, starts a timer, interprets a profit result, starts a worker or enables an order path.

## Wallets contract

The authenticated /api/strata/me/champion-direction routes are available only for explicit owner review when STRATA_CHAMPION_DIRECTION_REVIEW_ENABLED is true. This variable is off by default. No production change is included in the review. A server derives the subject and current MFA session, exact account, bot, release, credential, current non-revoked class receipt and saved stake. Original maps UP to YES and DOWN to NO. Reversed keeps the source unchanged and selects the opposite contract, subject to its own price, executable depth and fee checks.

GET reads the preference. POST /review accepts only mode. POST /confirm accepts mode, reviewId and acknowledged=true. A review expires within 60 seconds. Both write operations require fresh stopped and flat signed evidence. Changing direction advances directionRevision only. A change in owner, release, session, control epoch, preset, bot selection, policy or approved amount invalidates the open review. To undo a choice, review Original and confirm again. Confirmation is an inert preference, never issuer authorization. No stake or policy update is performed by this API.

The private table proposal lives in docs/qualification/champion-direction-review.sql. Install only after separate review. The API runtime can read and append scoped records. It cannot grant execution through those tables. The switch must remain off until coordinated review of the database and both applications. A pending reversal blocks ordinary ARM and START on this candidate even after the review flag is turned off. During rollback keep the table readable and the fence present until preferences and running state are reconciled.

## Independent authorization boundary

The existing class issuer does not attest a direction revision. The current class successor SQL still binds a BUY to the observed direction. A saved choice, an approved stake, a registry change or a new release SHA cannot act as a direction-specific grant. This candidate refuses LIVE binding, reserve, intent and dispatch for reviewed direction entries. No installation, issuer credential or override is included.

A live successor requires independent approval of the exact executor and a restricted versioned issuer and database contract binding the same owner, direction revision, mode, policy hash, preset, amount, stake revision, release, lease and run through final authorization. Preserve disarm, revocation, no-submit and terminal-zero proofs, independent selected-side quotes, single-use wire checks and settlement. Demonstrate on the exact paired build with orders physically disabled before production. The unchanged Champion/Warren safety workflow is expected to reject the executor until independent fingerprint review.

## Reproduction on an isolated host

Use a clean checkout with frozen dependencies, Node 24, no production variables, no external networking and a fresh private temporary directory. From the repository root run the following inside that isolation.

```sh
set -eu
out="$(mktemp -d)"
artifacts/api-server/node_modules/.bin/esbuild artifacts/api-server/src/lib/v13-production/championDirection.test.ts --platform=node --target=node24 --format=cjs --bundle --conditions=workspace --alias:@workspace/v13-strategy=./lib/v13-strategy/src/index.ts --alias:@workspace/db/pool-checkout-timing=./lib/db/src/poolCheckoutTiming.ts --alias:@workspace/db=./artifacts/api-server/scripts/champion-direction/noDatabase.ts --alias:@workspace/api-zod=./lib/api-zod/src/index.ts --outfile="$out/verify.cjs" --log-level=error
env -i PATH="$PATH" STRATA_OFFLINE_ORDERS_DISABLED=true node --permission --allow-fs-read="$out/verify.cjs" --no-addons "$out/verify.cjs"
```

The script uses the actual MFA middleware with temporary synthetic signatures, an in-process router, a synthetic locked state and a rejecting database import. The execution tests use the classifier, class binding, planner, final checks and serialization. They never send. No authenticated exchange response or live fill is simulated as independent evidence.

For PostgreSQL 17 use an empty disposable cluster with IP listeners disabled and a private socket. Run guard-matrix.sql as a SELECT. It compares 1,920 combinations, including 500, 1500, 2000 and 2001 cents. It is not an installation. In owner-direction.pg17.sql replace the marker line -- INSERT_REVIEW_DDL with the exact contents of docs/qualification/champion-direction-review.sql. Run that combined script only on the disposable cluster to test SELECT/INSERT under the restricted runtime role and owner isolation. Single-user standalone mode does not enforce row security. Destroy the temporary cluster after use. None of the test scripts belong in the live schema.
