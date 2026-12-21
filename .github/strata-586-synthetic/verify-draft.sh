#!/bin/bash
set -euo pipefail
node verify-pins.mjs built
node --test identity-negative.mjs
bash check-reader.sh
cd source
STRATA_TEST_ISOLATED_POOL=true node --test scripts/shared-session-budget.test.mjs
node --test --test-name-pattern='admission|stagger|failed close|watchdog' scripts/railway-release.test.mjs
cd artifacts/api-server
node --test scripts/champion-warren-nonregression.test.mjs scripts/runtime-role-matrix.test.mjs
node_modules/.bin/esbuild src/direct-review/market-reader/{reviewedObservation,trustedReaderHost}.test.ts --bundle --platform=node --format=cjs --external:pg-native --outdir=dist/reader-units --out-extension:.js=.cjs
node --test dist/reader-units/*.cjs
