#!/bin/bash
set -euo pipefail
cd source/artifacts/api-server
test "$STRATA_OFFLINE_ORDERS_DISABLED:$LIVE_EXECUTION_ENABLED:$V13_PRODUCTION_EXECUTION_ENABLED:$FORWARD_TEST_PRODUCTION_WORKER_ENABLED" = true:false:false:false
node -e "const assert=require('node:assert/strict');const m=require('./dist/private-reader-manifest.json');assert.equal(m.build.sourceSha256,'b4d66efe0c12f8843a07adee3edd5510fbf67a376c97991e66f007b9ee98bff1');assert.equal(m.build.executionAuthority,'NONE')"
for t in src/direct-review/market-reader/readerHostIntegration.postgres.test.ts src/lib/strata/flexShadow.postgres.test.ts; do
 log="../../../$(basename "$t").log"
 entry="$t"
 if [[ "$t" == src/direct-review/market-reader/readerHostIntegration.postgres.test.ts ]]; then
   node ../../../reader-assertion.mjs prepare
   entry=dist/reader-pair-observed.test.ts
 fi
 node scripts/run-v13-disposable-postgres.mjs "$entry" >"$log" 2>&1 || {
   kind=reader
   if [[ "$t" == src/lib/strata/flexShadow.postgres.test.ts ]]; then kind=flex; fi
   node ../../../pair-failure.mjs "$kind" < "$log" || true
   if [[ "$kind" == reader ]]; then
     node ../../../reader-assertion.mjs < "$log" || true
     if [[ "$(grep -c '^STRATA_READER_PAIR ' "$log")" == 1 ]]; then
       grep -Ex 'STRATA_READER_PAIR (accepted_once|both_refused|double_success|refused_exception|success_exception|double_exception|other) (used|unspent|unknown) (idle|inventory|open|closed|depth_ready|verified) (unseen|started|empty|error|row|accepted)' "$log" || true
     fi
   fi
   exit 44
 }
 if [[ "$t" != "$entry" ]]; then
   test "$(grep -cx 'STRATA_READER_PAIR accepted_once used verified accepted' "$log")" = 1
 fi
 grep -q '"fixtureRelease":"2c7929fc256515415dd68e06ffc694a7b1e2a764","tree":"f46e336e09aca5835bd961e2cb3dfe82ac34e2d8"' "$log"
 grep -q '^server stopped' "$log"
 grep -q 'fail 0' "$log"
 grep -E '^\{"fixtureRelease"|^ℹ pass |^ℹ fail |^server stopped' "$log"
done
grep -q 'a single paired probe across restart' ../../../readerHostIntegration.postgres.test.ts.log
grep -q 'same inert receipt reaches locked FINAL once with no adapter and no remaining reserve' ../../../flexShadow.postgres.test.ts.log
