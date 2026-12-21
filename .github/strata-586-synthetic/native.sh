#!/bin/bash
set -euo pipefail
root="$PWD"
test "$(id -u)" -ne 0
cd source/artifacts/api-server
revision="$(git rev-parse HEAD)"
test "$revision" = "2c7929fc256515415dd68e06ffc694a7b1e2a764"
test "$(git rev-parse HEAD^{tree})" = "f46e336e09aca5835bd961e2cb3dfe82ac34e2d8"
test -z "$(git status --porcelain)"
test "$STRATA_OFFLINE_ORDERS_DISABLED:$LIVE_EXECUTION_ENABLED:$V13_PRODUCTION_EXECUTION_ENABLED:$FORWARD_TEST_PRODUCTION_WORKER_ENABLED" = true:false:false:false
node - <<'JS'
const assert=require("node:assert/strict"), build=require("./dist/build-manifest.json"), issuer=require("./dist/direct-owner-private-manifest.json").build;
for(const m of [build,issuer]){assert.equal(m.revision,'2c7929fc256515415dd68e06ffc694a7b1e2a764');assert.equal(m.tree,'f46e336e09aca5835bd961e2cb3dfe82ac34e2d8');assert.equal(m.dirty,false);assert.equal(m.executionAuthority,"NONE");assert.equal(m.provenance,'git-at-build');}
assert.equal(build.sourceSha256,'6688b98f3ac4ed81cf185270e67e6fbcf19594147186dab61d5da07ae5bcb054');
assert.equal(issuer.sourceSha256,'a094d6ed50e5ffb267c3a64c6aee7fb90409587cc18127d65d01b4ea4c9fca9a');
JS
export STRATA_FIXTURE_ISSUER_DIGEST="$(node -p 'require("./dist/direct-owner-private-manifest.json").build.sourceSha256')"
case "$1" in
gap)
  node_modules/.bin/esbuild "$root/gap-recovery.mjs" --bundle --platform=node --format=esm --outfile=dist/recover.mjs
  NODE_OPTIONS="--require=$root/offline.cjs" node dist/recover.mjs;;
durable|reviewed)
  p=class-recross-with-refusal-batch
  if [ "$1" = reviewed ]; then p=class-recross-clock-batch; fi
  node scripts/run-v13-disposable-postgres.mjs src/lib/strata/directNativeCombined.postgres.test.ts "$1" "$revision" controlled-run "$p";;
*) exit 12;;
esac
test -z "$(git status --porcelain)"
