#!/bin/bash
set -euo pipefail
umask 077
test "$NODE_ENV:$STRATA_OFFLINE_ORDERS_DISABLED:$LIVE_EXECUTION_ENABLED:$V13_PRODUCTION_EXECUTION_ENABLED:$FORWARD_TEST_PRODUCTION_WORKER_ENABLED" = test:true:false:false:false
test -z "${DATABASE_URL:-}${PGHOST:-}${PGPASSWORD:-}${PGSERVICE:-}"
postgres --version | grep ' 17\.'
d="$(mktemp -d /tmp/reader-check.XXXXXXXX)"
export PGHOST="$d" PGPORT=49615 PGUSER=v13_test
initdb -D "$d/db" --auth=trust -U v13_test --no-locale -E UTF8 --no-sync --set=shared_buffers=16MB > "$d/initdb.log"
pg_ctl -D "$d/db" -l "$d/run.log" -o "-k $d -h '' -p 49615" -w start
trap 'pg_ctl -D "$d/db" -m fast -w stop' EXIT
psql -X -q -v ON_ERROR_STOP=1 -d postgres -c 'CREATE DATABASE v13_disposable_586;'
psql -X -q -v ON_ERROR_STOP=1 -d v13_disposable_586 -f source/artifacts/api-server/src/direct-review/market-reader/fixtures/readerHostEvidence.disposable.sql
