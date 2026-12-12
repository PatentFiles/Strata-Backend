#!/bin/sh
# One-shot read-only proof; this deployment must never replace the serving worker.
set -eu
cd "$(dirname "$0")/.."
export NODE_ENV=production LIVE_EXECUTION_ENABLED=false V13_PRODUCTION_EXECUTION_ENABLED=false FORWARD_TEST_PRODUCTION_WORKER_ENABLED=false
if [ "${RAILWAY_SERVICE_ID:-}" != '9a58fc83-23bb-470a-9b1d-4be1f7931348' ] ||
   [ "${RAILWAY_ENVIRONMENT_ID:-}" != '76dec66a-693b-41b3-9a28-70278bad6a8f' ]; then
  printf '%s\n' 'direct_rounding_review_wrong_railway_scope' >&2
  exit 86
fi
status=0
node artifacts/api-server/dist/operatorDirectRoundingReviewMain.mjs \
  --owner "${STRATA_OWNER_SELF_RELEASE_OWNER_ID:-}" \
  --account "${STRATA_OWNER_SELF_RELEASE_ACCOUNT_ID:-}" \
  --expected-sha "${RAILWAY_GIT_COMMIT_SHA:-}" || status=$?
printf 'diagnostic_complete_status=%s; rollout_intentionally_blocked\n' "$status"
# In runtime fallback, stay unready to prevent rapid provider retries.
if [ "${1:-}" = hold ]; then exec sleep 300; fi
exit 86
