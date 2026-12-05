#!/usr/bin/env bash
set -euo pipefail

mode=${1:?pass reviewed or durable}
case "$mode" in
  reviewed|durable) ;;
  *) echo "Unknown held transfer fee mode: $mode" >&2; exit 2 ;;
esac
shift

cd "$(dirname "$0")/.."
scenarios=(
  normal-hold crash-hold crash hang bootstrapped bootstrap-ack-lost bootstrap-delayed-ack
  bootstrap-crash-after-commit bootstrap-opening-stop bootstrap-opening-kill
  bootstrap-first-work-stop bootstrap-first-work-kill
  stop kill lockout unknown-order transfer-ack-lost
  recovery-ack-lost-applied recovery-ack-lost-rollback
  recovery-opening-stop recovery-opening-kill recovery-proof-timeout
  replacement-bootstrap-delayed-ack
  bootstrap-recovery-late-original bootstrap-recovery-begun bootstrap-recovery-ack-lost
  bootstrap-recovery-first-work-ack-lost
  bootstrap-recovery-first-work-race-commit bootstrap-recovery-first-work-race-rollback
  bootstrap-recovery-takeover-ack-lost-applied bootstrap-recovery-takeover-ack-lost-rollback
  bootstrap-recovery-stop bootstrap-recovery-kill bootstrap-recovery-version
  bootstrap-recovery-unknown-order bootstrap-recovery-position-mismatch
)
if (( $# > 0 )); then scenarios=("$@"); fi

for scenario in "${scenarios[@]}"; do
  printf '\nHeld transfer fixture %s/%s\n' "$mode" "$scenario"
  node scripts/run-v13-disposable-postgres-local-tap.mjs \
    src/lib/strata/coordinatedHeldTransferRecovery.process.postgres.test.ts "$mode" "$scenario"
done
