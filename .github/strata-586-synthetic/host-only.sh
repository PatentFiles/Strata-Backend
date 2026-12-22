#!/bin/bash
set -euo pipefail
umask 077
# WORKDIR is already /q. A redundant cd exports OLDPWD before the guard.
test "$(pwd -P)" = /q
echo 'STRATA_STEP isolation'
test "$(id -u)" = 1000
test ! -e /var/run/docker.sock
test ! -e /run/containerd/containerd.sock
test ! -e /run/secrets
test ! -e /etc/ld.so.preload
test ! -e blocked.json
test -z "$(/usr/bin/find /q -type s -print -quit)"
sha256sum --quiet -c SHA256SUMS
node guard.mjs fixture
# Verify privilege restrictions inside the same process tree as the tests.
node - <<'NODE'
const fs=require('node:fs'),assert=require('node:assert/strict');
const s=fs.readFileSync('/proc/self/status','utf8');
for(const name of ['CapInh','CapPrm','CapEff','CapBnd','CapAmb'])
  assert.match(s,new RegExp('^'+name+':\\s*0+$','m'));
assert.match(s,/^NoNewPrivs:\s+1$/m);
assert.match(s,/^Seccomp:\s+2$/m);
NODE
echo 'STRATA_STEP native'
./native-denial
echo 'STRATA_STEP unix'
./unix-preflight
echo 'STRATA_STEP components'
# This is the only call to the fixtures. The original release refusal is required.
bash qualify.sh
grep -Fq 'withdrawn pin and rotated lease fail closed between PREPARE and FINAL' flexShadow.postgres.test.ts.log
grep -Fq 'PREPARE refuses changed owner epoch or missing offline fence' flexShadow.postgres.test.ts.log
echo 'STRATA_STEP retained'
# Keep retained zero-fill evidence checks separate from current signed account evidence.
(
  cd source/artifacts/api-server
  env -i PATH="/usr/lib/postgresql/17/bin:$PATH" HOME=/home/node LANG=C TZ=UTC PGTZ=UTC NODE_ENV=test \
   LIVE_EXECUTION_ENABLED=false V13_PRODUCTION_EXECUTION_ENABLED=false FORWARD_TEST_PRODUCTION_WORKER_ENABLED=false \
   STRATA_OFFLINE_ORDERS_DISABLED=true node scripts/run-v13-disposable-postgres.mjs src/lib/strata/retainedZeroFillExit.postgres.test.ts
) > retained.log 2>&1
grep -Fq 'native zero-fill EXIT archive: exact historical commitment' retained.log
grep -q '^server stopped' retained.log
grep -q 'fail 0' retained.log
echo 'STRATA_STEP receipt'
node guard.mjs fixture
node - <<'NODE'
const fs=require('node:fs'),assert=require('node:assert/strict');
const r=JSON.parse(fs.readFileSync('blocked.json','utf8'));
assert.deepEqual(r,{
 sha:'2c7929fc256515415dd68e06ffc694a7b1e2a764',
 tree:'f46e336e09aca5835bd961e2cb3dfe82ac34e2d8',
 syntheticOnly:true,orders:0,hostedProviderRead:false,flexActiveGrant:false,
 readerAndShadow:'isolated-components-passed',fullQualification:'BLOCKED',armStart:'NOT_CLEARED'
});
console.log('COMPONENTS_VERIFIED_ONLY '+JSON.stringify(r));
NODE
exit 78
