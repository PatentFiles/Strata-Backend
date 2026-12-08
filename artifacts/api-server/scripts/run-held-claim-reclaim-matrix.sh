#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
mode=${1:?pass reviewed or durable}
case "$mode" in
  reviewed) handoff=coordinatedHeldHandoff ;;
  durable) handoff=coordinatedHeldHandoffDurable.local ;;
  *) echo "Unknown claim recovery fee mode" >&2; exit 2 ;;
esac
runner=scripts/run-v13-disposable-postgres-local-tap.mjs
for fixture in coordinatedHeldClaimRecovery.process coordinatedHeldClaimCrashRecovery.process; do
  node "$runner" "src/lib/strata/$fixture.postgres.test.ts" "$mode"
done
node "$runner" "src/lib/strata/$handoff.postgres.test.ts"
cases=("$mode" "expired-claim-$mode")
if [[ "$mode" = reviewed ]]; then
  cases+=(claim stop kill unknown rolled-back expired-claim-stop expired-claim-kill
    expired-claim-unknown expired-claim-rolled-back expired-claim-missing expired-claim-transferred)
fi
for scenario in "${cases[@]}"; do
  node "$runner" src/lib/strata/coordinatedHeldReclaim.postgres.test.ts "$scenario"
done
