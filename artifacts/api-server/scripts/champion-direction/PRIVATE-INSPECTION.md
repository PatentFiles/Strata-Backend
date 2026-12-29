# Stopped direction comparison in the private issuer

This is an orders-disabled integration proposal on top of the owner direction preference. It cannot create a run approval, edit an amount, set a duration or send an order. Never deploy the fixture or install the fragment as a migration.

## Scope

The API binds the current stopped choice, confirmation evidence and unchanged held amount inside the existing authenticated account transaction. The extra response field is a commitment. A private comparison needs the internal record and a separately authenticated, still-open AAL2 request for the same subject and session. Neither a client-supplied record nor the commitment by itself confers authority.

The candidate asks a restricted database function to load the latest choice under the original V1 custody verifier. The V1 decision is always null. The transaction is read-only and ends with rollback. Its result is point-in-time evidence with a maximum five-second lifetime, never reusable at ARM, START or dispatch. The service cannot substitute a matching amount from another policy or a differently selected build. Changing stake or changing back to Original invalidates the old comparison.

## Verification

Use a network-isolated disposable host, Node 24, frozen workspace dependencies and an empty PostgreSQL 17 cluster listening only on a dedicated private Unix socket. Run from the repository root with no inherited application or database variables. The fixture expects the socket directory name to match /private/tmp/strata-direction-fixture.XXXXXXXX with eight alphanumeric suffix characters. Its temporary postgres administrator is for fixture setup only. Run each amount against an independent cluster. Do not point this script at a persistent database.

```sh
mkdir -p .local-proof
artifacts/api-server/node_modules/.bin/esbuild artifacts/api-server/scripts/champion-direction/private-compare.pg17.ts --platform=node --target=node24 --format=cjs --bundle --conditions=workspace --alias:@workspace/v13-strategy=./lib/v13-strategy/src/index.ts --alias:@workspace/db/pool-checkout-timing=./lib/db/src/poolCheckoutTiming.ts --alias:@workspace/db=./artifacts/api-server/scripts/champion-direction/noDatabase.ts --alias:@workspace/api-zod=./lib/api-zod/src/index.ts --outfile=.local-proof/private-compare.cjs --metafile=.local-proof/private-compare-meta.json --log-level=error --alias:pg=./artifacts/api-server/node_modules/pg --external:pg-native --alias:express=./artifacts/api-server/node_modules/express --alias:jose=./artifacts/api-server/node_modules/jose
env -i PATH="$PATH" SOCKET="$socket" STRATA_OFFLINE_ORDERS_DISABLED=true node .local-proof/private-compare.cjs 500
```

Use 500, 1500, 2000 and 2001 cents. Confirm the unchanged amount and stake revision on switch-back, two inert choices, zero run approvals and zero intents. The test uses the checked-in V1 verifier body, generated synthetic MFA signatures, a synthetic flatness view and synthetic credential metadata. The disposable writer has fixture read grants. This does not attest managed role compatibility or a venue response.

## Release boundaries

* Keep the existing role checks, accepted digests, class controls, ARM and START guards and live refusal intact. The existing issuer catalog will reject an additional callable procedure. This proposal contains no installer and no extra runtime grants.
* Before mounting anything, review the complete schema, exact permissions and digests together. Verify the private build, matched custody, encrypted owner transport, authentic independent flat proof and the live database roles on the exact release. Do not treat a stale class approval as a new decision.
* A separate run contract must bind explicit owner consent to the saved direction revision and stake, the current class and policy, release, credentials, epoch, lease, one-use request, expiration and revocation. Recheck in the authoritative write transactions and validate intent, recross, worker and final send guards together. Nothing in this proposal permits an order or selects a direction for an owner.
