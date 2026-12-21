set -eu
root="$PWD"
cd source
test "$(git rev-parse HEAD)" = "2c7929fc256515415dd68e06ffc694a7b1e2a764"
test "$(git rev-parse HEAD^{tree})" = "f46e336e09aca5835bd961e2cb3dfe82ac34e2d8"
test -z "$(git status --porcelain)"
export TZ=UTC PGTZ=UTC STRATA_OFFLINE_ORDERS_DISABLED=true LIVE_EXECUTION_ENABLED=false V13_PRODUCTION_EXECUTION_ENABLED=false FORWARD_TEST_PRODUCTION_WORKER_ENABLED=false NODE_ENV=test
postgres --version
cd artifacts/api-server
export NODE_PATH="$PWD/node_modules"
r=./src/direct-review/market-reader
bundle() {
  node_modules/.bin/esbuild "$root/reader-market-probe.ts" --bundle --platform=node --format=esm --external:pg-native --external:pg --external:express --external:pino --external:jose --banner:js='import {createRequire as req} from "node:module";const require=req(import.meta.url);' --outfile=dist/marketPG.mjs
}
bundle
d=$(mktemp -d "$root/r.XXXXXX")
export PGHOST=$d PGPORT=48828 PGDATABASE=v13_disposable_586
initdb -D "$d/db" -U v13_test --auth=trust --no-locale --encoding=UTF8 --no-sync --set=shared_buffers=16MB > "$d/initdb.log"
pg_ctl -D "$d/db" -l "$d/run.log" -o "-k $d -h '' -p $PGPORT" -w start
trap 'pg_ctl -D "$d/db" -m fast -w stop' EXIT
export NODE_OPTIONS="--require=$root/localonly.cjs"
node -e 'const c=new(require("pg").Client)({database:"postgres",user:"v13_test"});c.connect().then(()=>c.query("CREATE DATABASE v13_disposable_586")).finally(()=>c.end())'
node dist/marketPG.mjs "$1"
test -z "$(git status --porcelain)"
