#!/bin/sh
set -eu
umask 077
node=$1
esbuild=$2
pg=$3
root=$PWD
doc=docs/operations/flex-issuer-candidate/pg17
scratch=$(mktemp -d /private/tmp/flex611.XXXXXXXX)
test -d "$scratch" && test ! -e "$scratch/data"
profile="(version 1)(allow default)(deny network*)(allow network* (local unix-socket (subpath \"$scratch\")))(allow network* (remote unix-socket (subpath \"$scratch\")))"
offline(){
  env -i HOME="$scratch" PATH=/usr/bin:/bin TZ=UTC LC_ALL=C NODE_PATH="$root/artifacts/api-server/node_modules" \
    NODE_ENV=test STRATA_OFFLINE_ORDERS_DISABLED=true LIVE_EXECUTION_ENABLED=false \
    V13_PRODUCTION_EXECUTION_ENABLED=false FORWARD_TEST_PRODUCTION_WORKER_ENABLED=false \
    /usr/bin/sandbox-exec -p "$profile" "$@"
}
cleanup(){
  if test -f "$scratch/data/postmaster.pid"; then offline "$pg/pg_ctl" -D "$scratch/data" -m fast -w stop >/dev/null;fi
  test ! -f "$scratch/data/postmaster.pid" && rm -rf "$scratch"
}
trap cleanup EXIT
printf '%s\n' 'export const pool = new Proxy({}, {get(){throw Error("ambient_pool_forbidden");}});' > "$scratch/closed.ts"
fixture='{"version":"STRATA_BUILD_V1","revision":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","tree":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","dirty":false,"provenance":"git-at-build","sourceSha256":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","sourceFiles":1,"digestPolicy":"synthetic","executionAuthority":"NONE"}'
held_preview=false
case "${4:-plain}" in preview|binding|binding-positive|cash-preview|cash-binding) held_preview=true;; esac
offline "$esbuild" "$doc/saved-port.fixture.ts" --format=cjs --bundle --platform=node \
  --alias:@workspace/db="$scratch/closed.ts" --define:__STRATA_BUILD__="$fixture" \
  --define:__STRATA_HELD_PREVIEW_DISPOSABLE__="$held_preview" --define:__STRATA_OFFLINE_OWNER_CHAIN__=false --define:__STRATA_OFFLINE_SAVE_PROOF__=true --define:__STRATA_SAVED_TERMS_FIXTURE_CONTRACT__='{"login":"strata_saved_terms_reader_v1","writer":"strata_saved_terms_sealer_v1","gate":"strata_saved_terms_review.review","gateHash":"543e086e25b31ddeb631c72da4fce0e74cc180283d9d55137b053f327e21e2da","terms":"private.strata_owner_saved_terms_v1","seals":"strata_saved_terms_review.attested","immutabilityHash":"560c6b35a09d150a143294cb7905b0eb7d8ee60e8f0d32bd0bfbd4c3a0a7afa6"}' --outfile="$scratch/test.cjs"
bootstrap=fixture_setup
if [ "${4:-plain}" = managed ]; then bootstrap=supabase_admin; fi
offline "$pg/initdb" -D "$scratch/data" --no-locale --encoding=UTF8 --no-sync --auth-host=reject --auth-local=trust -U "$bootstrap" > "$scratch/init.log"
offline "$pg/pg_ctl" -D "$scratch/data" -l "$scratch/pg.log" -o "-h '' -k $scratch -c unix_socket_permissions=0700 -c jit=off -c log_min_error_statement=panic" -w start > /dev/null
offline "$node" "$scratch/test.cjs" "$scratch" "${4:-plain}"
