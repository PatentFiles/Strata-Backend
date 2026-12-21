#!/bin/bash
set -euo pipefail
cd /q
umask 077
node guard.mjs fixture
node --test guard.test.mjs | tail -8
export PATH="/usr/lib/postgresql/17/bin:$PATH"
postgres --version | grep ' 17\.'
function fixture {
  env -i HOME=/home/node PATH="$PATH" TZ=UTC PGTZ=UTC LANG=C NODE_ENV=test STRATA_OFFLINE_ORDERS_DISABLED=true LIVE_EXECUTION_ENABLED=false V13_PRODUCTION_EXECUTION_ENABLED=false FORWARD_TEST_PRODUCTION_WORKER_ENABLED=false bash "$@"
}
fixture build-status.sh
fixture verify-draft.sh
fixture pair.sh
fixture native.sh gap
for p in cold rollover gap stale; do
  fixture run-market-pg.sh "$p" > "$p-reader.log" 2>&1 || { echo "READER_FAILED $p" >&2; exit 1; }
  grep '^{' "$p-reader.log"
  grep -q '^server stopped' "$p-reader.log"
done
for fee in durable reviewed; do
  fixture native.sh "$fee" > "$fee.log" 2>&1 || { echo "NATIVE_FAILED $fee" >&2; exit 1; }
  node verify-native.mjs "$fee"
done
test -z "$(git -C source status --porcelain)"
echo 'ISOLATED_COMPONENT_TESTS_ONLY NO_EXECUTION_AUTHORITY'
node gate.mjs && exit 33 || result=$?
test "$result" = 78
test -s blocked.json
