set -eu
test "$(git -C source rev-parse HEAD)" = '2c7929fc256515415dd68e06ffc694a7b1e2a764'
test "$(git -C source rev-parse HEAD^{tree})" = 'f46e336e09aca5835bd961e2cb3dfe82ac34e2d8'
test -z "$(git -C source status --porcelain)"
export NODE_OPTIONS="--require=$PWD/offline.cjs"
(cd source/artifacts/api-server
 node build.mjs > ../../../market-api.log 2>&1
 node scripts/build-direct-review.mjs > ../../../market-issuer.log
 node scripts/build-direct-review.mjs --private-owner > ../../../market-private.log
 node scripts/build-private-reader.mjs
 if node dist/private-reader.mjs --serve-private-reader >../../../denied.log 2>&1; then exit 41; else test $? = 1; fi
 grep -qx 'private_reader_start_refused' ../../../denied.log
 cat dist/build-manifest.json
)
