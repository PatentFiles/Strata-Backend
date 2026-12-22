/**
 * Latest persisted STRIKE status for one authenticated owner's execution account.
 *
 * Keep the timestamp in the ORDER BY table-qualified: the response column is
 * serialized as text, and ordering by its unqualified alias would sort that
 * text instead of using the timestamp order in the partial covering index.
 * The literal bot predicate matches strata_owner_latest_strike_decision_v1,
 * so an account with no STRIKE history does not scan unrelated bot records.
 */
export const LATEST_OWNER_STRIKE_DECISION_SQL = `
SELECT d.observed_at::text AS observed_at, d.reason_code
FROM private.strata_live_decision_log_v1 d
WHERE d.execution_account_id=$1
  AND d.owner_user_id=$2::uuid
  AND d.facts->>'botId'='strike-quantitative-v4'
ORDER BY d.observed_at DESC, d.id DESC
LIMIT 1`;
