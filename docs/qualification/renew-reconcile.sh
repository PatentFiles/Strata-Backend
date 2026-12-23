#!/bin/sh
set -eu
umask 077
root="$PWD"
node="$1"
pg="$2"
scratch=$(mktemp -d /private/tmp/reconcile-synthetic.XXXXXXXX)
profile="(version 1)(allow default)(deny network*)(allow network* (local unix-socket (subpath \"$scratch\")))(allow network* (remote unix-socket (subpath \"$scratch\")))"
offline(){
 env -i HOME="$scratch" PATH=/usr/bin:/bin TZ=UTC LC_ALL=C NODE_PATH="$root/artifacts/api-server/node_modules" \
 NODE_ENV=test STRATA_OFFLINE_ORDERS_DISABLED=true LIVE_EXECUTION_ENABLED=false V13_PRODUCTION_EXECUTION_ENABLED=false \
 FORWARD_TEST_PRODUCTION_WORKER_ENABLED=false /usr/bin/sandbox-exec -p "$profile" "$@"
}
cleanup(){
  if test -f "$scratch/data/postmaster.pid"; then offline "$pg/pg_ctl" -D "$scratch/data" -m fast -w stop >/dev/null; fi
  test ! -f "$scratch/data/postmaster.pid" && /usr/bin/python3 -c 'import os,sys,shutil,re;p=sys.argv[1];assert re.fullmatch(r"/private/tmp/reconcile-synthetic\.[a-zA-Z0-9]{8}",p) and os.path.realpath(p)==p;shutil.rmtree(p)' "$scratch"
}
trap cleanup EXIT
mkdir -p "$scratch/docs/qualification" "$scratch/artifacts/api-server/scripts"
cp docs/qualification/renewal-delivery-role.review.sql docs/qualification/renewal-inbox.review.sql docs/qualification/direct-review-bind.sql docs/qualification/direct-review-install.sql docs/qualification/direct-review-renew.sql "$scratch/docs/qualification/"
cp docs/qualification/direct-rounding-review-audit.sql docs/qualification/direct-rounding-custody.sql docs/qualification/owner-maintenance.fixture.sql docs/qualification/owner-maintenance.sql "$scratch/docs/qualification/"
cp artifacts/api-server/scripts/direct-review-plan.mjs "$scratch/artifacts/api-server/scripts/"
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
source=$(cd artifacts/api-server/src/lib && git rev-parse --show-toplevel)
test -z "$(git --no-optional-locks -C "$source" status --porcelain --untracked-files=no)"
offline "$node" - "$scratch" "$(git -C "$source" rev-parse HEAD)" "$(git -C "$source" rev-parse HEAD^{tree})" <<'BUILD'
const path=require('node:path'),fs=require('node:fs'),scratch=process.argv[2],es=require('esbuild');
const release=JSON.stringify({revision:process.argv[3],tree:process.argv[4],provenance:'git-at-build',dirty:false});
for(const [entry,stem] of [['renew-reconcile','check'],['renewal-observer','collector']])
es.build({entryPoints:['docs/qualification/'+entry+'.fixture.ts'],bundle:true,format:'esm',platform:'node',
 target:'node24',external:['pg','pg-native'],banner:{js:'import {createRequire as req} from "node:module";const require=req(import.meta.url);globalThis.fetch=()=>{throw Error("no external transport")};globalThis.WebSocket=undefined;'},
 define:{__STRATA_DELIVERY_PROFILE__:require('./docs/qualification/renewal-delivery-profile.cjs').deliveryProfile(),__STRATA_SCOPED_RENEWAL_REVIEW__:'true',__STRATA_DISPOSABLE_PG17__:'true',__STRATA_RENEWAL_BUILD__:release},outfile:path.join(scratch,'docs/qualification/'+stem+'.mjs'),
 plugins:[{name:'isolation',setup(build){
   build.onResolve({filter:/^@workspace\/db$/},()=>({path:'closed',namespace:'closed'}));
   build.onLoad({filter:/.*/,namespace:'closed'},()=>({contents:'export const pool=new Proxy({}, {get(){throw Error("ambient_db_forbidden")}});export const db=pool,microLiveFeeVerificationTable=pool,microLiveConfigTable=pool;',loader:'ts'}));
   build.onResolve({filter:/ownerSignedExchangeReleaseProof$/},args=>args.importer.endsWith('/renewal-observer.review.ts')?{path:'exchange',namespace:'synthetic'}:undefined);
   build.onLoad({filter:/.*/,namespace:'synthetic'},()=>({contents:'export const inspectOwnerSignedExchangeReleaseProof=(...args)=>globalThis.__iso_signed(...args)',loader:'ts'}));
 }}]}).catch(()=>process.exitCode=1);
BUILD
cd "$scratch"
offline "$pg/initdb" -D "$scratch/data" --no-locale --encoding=UTF8 --no-sync --auth-host=reject --auth-local=trust -U supabase_admin > "$scratch/init.log"
offline "$pg/pg_ctl" -D "$scratch/data" -l "$scratch/pg.log" -o "-p 48659 -h '' -k $scratch -c unix_socket_permissions=0700 -c cluster_name=isolated_scoped_renewal -c jit=off -c log_min_error_statement=panic" -w start > /dev/null
offline "$node" "$scratch/docs/qualification/check.mjs" > "$scratch/proof.log" 2>&1 || {
 grep -E '^(Error|TypeError|SyntaxError|ReferenceError|AssertionError|error:|    at .*check.mjs|.*Expected|.*actual:|.*message:|.*reason:)' "$scratch/proof.log" | cut -c1-160 | head -15
 exit 1
}
grep '^{"checks"' "$scratch/proof.log"
