# Compare a held Champion approval with a later stopped selection

This is an offline review fixture. No application imports these files. The SQL fragment is a function body for a disposable database only. It does not install a production function or grant any execution permission.

## What changed

The reviewed input names the build on which the owner confirmed a direction. The class policy ID retains the original release. The current V1 comparison checks both against the same release and refuses a mixed pair. The V2 comparison keeps the two identities distinct, checks the current owner and session, and verifies a single recorded replacement of an expired slot with unchanged routing, both credential fingerprints, preset, cents, policy hash and revision. It rejects ambiguous custody, an active predecessor, revocation before expiry, a mismatch between the predecessor revocation time and the replacement configuration time, or a second active slot. The positive fixture intentionally has a day without valid service between expiry and replacement. This check cannot prove uninterrupted service. The existing V1 check remains unchanged.

The restricted reader can compare terms only. The test checks separate database identities, denied access between the reader and the issuer, and a fixed digest of the comparison body. The ordinary pending-direction fence must still refuse a reverse launch.

## Reproduction

Use the frozen workspace dependencies and Node 24 from a clean source checkout. Build with production credentials absent. From the checkout root, in a private, empty output folder designated by OUT, run the following with network disabled.

```sh
set -eu
umask 077
api="$PWD/artifacts/api-server"
node "$api/node_modules/esbuild/bin/esbuild" research/champion-direction-review/held-link/crossRelease.pg17.ts \
  --bundle --platform=node --target=node24 --format=cjs --conditions=workspace \
  --alias:@workspace/v13-strategy="$PWD/lib/v13-strategy/src/index.ts" \
  --alias:@workspace/db/pool-checkout-timing="$PWD/lib/db/src/poolCheckoutTiming.ts" \
  --alias:@workspace/db="$api/scripts/champion-direction/noDatabase.ts" \
  --alias:@workspace/api-zod="$PWD/lib/api-zod/src/index.ts" \
  --alias:pg="$api/node_modules/pg" --external:pg-native \
  --alias:express="$api/node_modules/express" --alias:jose="$api/node_modules/jose" \
  --outfile="$OUT/fixture.cjs"
```

Run only inside a disposable Linux container with no network, no host mounts or mapped sockets, no new privileges, zero capabilities, UID 999, read-only root and private writable temporary storage. Start an empty PostgreSQL 17 cluster inside the container with no IP listener, rejected host connections, and a private mode 0700 Unix socket directory matching `/private/tmp/strata-direction-fixture.XXXXXXXX` with eight letters or digits. From the same working directory as the compiled file, preserve the paths of three source files.

- `docs/qualification/champion-direction-review.sql`
- `docs/qualification/direct-rounding-custody.sql`
- `research/champion-direction-review/held-link/direction-held-compare-v2.fragment.sql`

Use a clean environment for each test. Pass the absolute Node path as NODE and the private directory path as SOCKET. Run once per empty cluster for 500, 1500, 2000 and 2001 cents. Dispose of each cluster after the test.

```sh
env -i TZ=UTC NODE_ENV=test PATH=/usr/bin:/bin HOME="$PWD" SOCKET="$SOCKET" \
  STRATA_OFFLINE_ORDERS_DISABLED=true "$NODE" --no-addons fixture.cjs "$CENTS"
```

## Limits

The fixture uses synthetic identities, credentials, accounting reads, review slots, a simulated run and local books. It checks the authenticated direction handler and PostgreSQL comparison at an unchanged saved stake. It does not edit a live stake. The START, PREPARE and FINAL records use separate selection reads and cloned simulated lease and policy views. They exercise consistency, never a real worker claim. A simulated decision is deliberately unusable as an issuer grant.

A real release still needs independent technical renewal verification and an approved direction-aware issuer, schema, locked worker read and execution review. Do not infer signed renewal, current funds, execution authority, a market outcome or permission to ARM or START from these fixtures.

