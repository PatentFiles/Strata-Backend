#!/bin/bash
set -euo pipefail
# WORKDIR is already /q. A redundant cd exports OLDPWD before the guard.
test "$(pwd -P)" = /q
umask 077
node guard.mjs fixture
node --test guard.test.mjs | tail -8
export PATH="/usr/lib/postgresql/17/bin:$PATH"
postgres --version | grep ' 17\.'
function fixture {
  env -i HOME=/home/node PATH="$PATH" TZ=UTC PGTZ=UTC LANG=C NODE_ENV=test STRATA_OFFLINE_ORDERS_DISABLED=true LIVE_EXECUTION_ENABLED=false V13_PRODUCTION_EXECUTION_ENABLED=false FORWARD_TEST_PRODUCTION_WORKER_ENABLED=false bash "$@"
}
echo 'STRATA_STEP unix'
fixture -c 'timeout 8 node unix-preflight.mjs'
echo 'STRATA_STEP build'
fixture build-status.sh
echo 'STRATA_STEP identity'
fixture verify-draft.sh
echo 'STRATA_STEP pair'
fixture pair.sh
echo 'STRATA_STEP gap'
fixture native.sh gap
echo 'STRATA_STEP reader'
for p in cold rollover gap stale; do
  fixture run-market-pg.sh "$p" > "$p-reader.log" 2>&1 || { echo "READER_FAILED $p" >&2; exit 1; }
  grep '^{' "$p-reader.log"
  grep -q '^server stopped' "$p-reader.log"
done
echo 'STRATA_STEP recross'
for fee in durable reviewed; do
  fixture native.sh "$fee" > "$fee.log" 2>&1 || { echo "NATIVE_FAILED $fee" >&2; exit 1; }
  node verify-native.mjs "$fee"
done
test -z "$(git -C source status --porcelain)"
echo 'ISOLATED_COMPONENT_TESTS_ONLY NO_EXECUTION_AUTHORITY'
echo 'STRATA_STEP refusal'
node gate.mjs && exit 33 || result=$?
test "$result" = 78
test -s blocked.json
