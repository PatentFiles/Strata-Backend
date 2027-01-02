#!/bin/bash
set -eu
umask 077
here=$(cd "$(dirname "$0")" && pwd -P)
cd "$1"
test "$(shasum -a 256 docs/qualification/renew-reconcile.fixture.ts | cut -d\  -f1)" = bff67df253e9c0f7ea24bf28732c5fc558c520240c27610c3df4d2dc4d9665e3
git diff --exit-code HEAD -- docs/qualification artifacts/api-server/scripts/direct-review-plan.mjs >/dev/null
# Reuse the reviewed disposable PG17 guard, cleanup and socket-only sandbox.
test -d "$2" && test -x "$3"
root="$PWD"; pg="$2"; node="$3"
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
mkdir -p "$scratch/docs/qualification" "$scratch/artifacts/api-server/scripts" "$scratch/journal"
cp docs/qualification/direct-review-{bind,install,renew}.sql docs/qualification/direct-rounding-{review-audit,custody}.sql docs/qualification/owner-maintenance{.fixture,}.sql "$scratch/docs/qualification/"
cp docs/qualification/{renewal-host.mjs,stopped-signer-operator.mjs,stopped-prepare-operator.mjs,stopped-signer-plan.mjs,renew-reconcile.review.ts,stopped-signer.review.sql,stopped-prepare.review.sql} "$scratch/docs/qualification/"
mkdir -p "$scratch/docs/qualification/held-cash-candidate"
cp docs/qualification/held-cash-candidate/heldTarget.fragment.sql "$scratch/docs/qualification/held-cash-candidate/"
cp artifacts/api-server/scripts/direct-review-plan.mjs "$scratch/artifacts/api-server/scripts/"
cp "$here/stopped-operator.review.mjs" "$here/stopped-terminal.review.mjs" "$scratch/docs/qualification/"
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
(
 sed -n '1,5p;10,26p' docs/qualification/renew-reconcile.fixture.ts
 echo "const fp=h('isolated execution');"
 sed -n '37p;39,46p' docs/qualification/renew-reconcile.fixture.ts
 cat "$here/stopped-bind.ts.part"
 sed -n '47,83p;109,127p;166,205p' docs/qualification/renew-reconcile.fixture.ts
 cat "$here/stopped-end.ts.part"
) > "$scratch/docs/qualification/integration.ts"
cd "$scratch"
if offline "$node" docs/qualification/stopped-terminal.review.mjs renew /nonexistent < /dev/null > "$scratch/refusal" 2>&1; then exit 1; fi
grep -qx 'private_operator_prerequisites_required' "$scratch/refusal"
echo 'PASS unattended private terminal refused'
offline "$pg/initdb" -D "$scratch/data" --no-locale --encoding=UTF8 --no-sync --auth-host=reject --auth-local=trust -U supabase_admin > "$scratch/init.log"
offline "$pg/pg_ctl" -D "$scratch/data" -l "$scratch/pg.log" -o "-p 48659 -h '' -k $scratch -c unix_socket_permissions=0700 -c cluster_name=isolated_scoped_renewal -c jit=off -c log_min_error_statement=panic" -w start >/dev/null
offline "$node" --disable-warning=MODULE_TYPELESS_PACKAGE docs/qualification/integration.ts "$4"

