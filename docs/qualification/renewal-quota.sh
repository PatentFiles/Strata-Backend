#!/bin/sh
set -eu
umask 077
root="$PWD"
node="$1"
pg="$2"
scratch=$(mktemp -d /private/tmp/renewal-quota-local.XXXXXXXX)
profile="(version 1)(allow default)(deny network*)(allow network* (local unix-socket (subpath \"$scratch\")))(allow network* (remote unix-socket (subpath \"$scratch\")))"
offline(){
 env -i HOME="$scratch" PATH=/usr/bin:/bin TZ=UTC LC_ALL=C NODE_PATH="$root/artifacts/api-server/node_modules" \
 NODE_ENV=production STRATA_OFFLINE_ORDERS_DISABLED=true LIVE_EXECUTION_ENABLED=false V13_PRODUCTION_EXECUTION_ENABLED=false \
 FORWARD_TEST_PRODUCTION_WORKER_ENABLED=false /usr/bin/sandbox-exec -p "$profile" "$@"
}
cleanup(){
  if test -f "$scratch/data/postmaster.pid"; then offline "$pg/pg_ctl" -D "$scratch/data" -m fast -w stop >/dev/null; fi
  test ! -f "$scratch/data/postmaster.pid" && /usr/bin/python3 -c 'import os,sys,shutil,re;p=sys.argv[1];assert re.fullmatch(r"/private/tmp/renewal-quota-local\.[a-zA-Z0-9]{8}",p) and os.path.realpath(p)==p;shutil.rmtree(p)' "$scratch"
}
trap cleanup EXIT
cp docs/qualification/owner-maintenance.fixture.sql "$scratch/account-fixture.sql"
ln -s "$root/artifacts/api-server/node_modules" "$scratch/node_modules"
offline /usr/bin/python3 - <<'CHECK'
import socket,errno
for family,host in ((socket.AF_INET,'127.0.0.1'),(socket.AF_INET6,'::1')):
 try:
  with socket.socket(family,socket.SOCK_STREAM) as s: s.connect((host,9))
 except OSError as exc: assert exc.errno==errno.EPERM
 else: raise ValueError('network available')
print('TCP v4/v6 denied')
CHECK
offline "$node" --input-type=module - "$scratch" <<'BUILD'
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
const require=createRequire(import.meta.url),es=require('esbuild');
const scratch=process.argv[2];
import {isolatedDatabase} from './docs/qualification/renewal-isolation.mjs';
const plugin=isolatedDatabase(process.cwd(),true);
await es.build({entryPoints:['docs/qualification/renewal-quota.fixture.ts'],bundle:true,format:'esm',platform:'node',
 target:'node24',external:['pg','pg-native'],banner:{js:'import {createRequire as req} from "node:module";const require=req(import.meta.url);globalThis.fetch=()=>{throw Error("no external transport")};globalThis.WebSocket=undefined;'},
 outfile:resolve(scratch,'check.mjs'),plugins:[plugin]});
BUILD
cd "$scratch"
offline "$pg/initdb" -D "$scratch/data" --no-locale --encoding=UTF8 --no-sync --auth-host=reject --auth-local=trust -U supabase_admin > "$scratch/init.log"
offline "$pg/pg_ctl" -D "$scratch/data" -l "$scratch/pg.log" -o "-p 48659 -h '' -k $scratch -c unix_socket_permissions=0700 -c cluster_name=isolated_quota_617 -c jit=off -c log_min_error_statement=panic" -w start > /dev/null
offline "$node" "$scratch/check.mjs" > "$scratch/proof.log" 2>&1 || {
 grep -E '^(Error|TypeError|SyntaxError|ReferenceError|AssertionError|error:|    at .*check.mjs|.*Expected|.*actual:|.*message:|.*reason:|\{")' "$scratch/proof.log" | cut -c1-160 | head -15
 exit 1
}
grep '^{"' "$scratch/proof.log"
