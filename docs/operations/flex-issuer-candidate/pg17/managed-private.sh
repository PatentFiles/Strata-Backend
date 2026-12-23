#!/bin/sh
set -eu
umask 077
node=$1
esbuild=$2
pg=$3
dir=docs/operations/flex-issuer-candidate/pg17
scratch=$(mktemp -d /private/tmp/pgrole615.XXXXXXXX)
profile="(version 1)(allow default)(deny network*)(allow network* (local unix-socket (subpath \"$scratch\")))(allow network* (remote unix-socket (subpath \"$scratch\")))"
offline(){
 env -i HOME="$scratch" PATH=/usr/bin:/bin TZ=UTC LC_ALL=C NODE_PATH="$PWD/artifacts/api-server/node_modules" \
  NODE_ENV=test STRATA_OFFLINE_ORDERS_DISABLED=true LIVE_EXECUTION_ENABLED=false \
  V13_PRODUCTION_EXECUTION_ENABLED=false FORWARD_TEST_PRODUCTION_WORKER_ENABLED=false \
  /usr/bin/sandbox-exec -p "$profile" "$@"
}
stop(){
 if test -f "$scratch/pg/postmaster.pid";then offline "$pg/pg_ctl" -D "$scratch/pg" -m fast -w stop >/dev/null;fi
 test ! -f "$scratch/pg/postmaster.pid" && test -f "$scratch/pg/PG_VERSION" && rm -rf "$scratch"
}
trap stop EXIT
offline /usr/bin/python3 -B - <<'PY'
import errno,socket
for af,ip in [(socket.AF_INET,'127.0.0.1'),(socket.AF_INET6,'::1')]:
 try: socket.socket(af).connect((ip,9))
 except OSError as e: assert e.errno==errno.EPERM
 else: raise Exception("TCP enabled")
print("TCP4+6 denied")
PY
offline "$esbuild" "$dir/managed-private.fixture.ts" --format=cjs --bundle --platform=node --external:pg-native --outfile="$scratch/fixture.cjs"
offline "$pg/initdb" -D "$scratch/pg" --no-locale --encoding=UTF8 --no-sync --auth-host=reject --auth-local=trust -U supabase_admin > "$scratch/init.log"
offline "$pg/pg_ctl" -D "$scratch/pg" -l "$scratch/pg.log" -o "-h '' -k $scratch -c shared_buffers=16MB -c unix_socket_permissions=0700 -c jit=off -c log_min_error_statement=panic" -w start >/dev/null
offline "$node" "$scratch/fixture.cjs" "$scratch"
