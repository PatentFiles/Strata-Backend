-- Narrow summary metadata only: do not duplicate wide JSON facts or arbitrary
-- reason details into a btree. Owner scope and exact cohort totals are unchanged.
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='30s';
CREATE INDEX IF NOT EXISTS strata_history_summary_cover_v1
 ON private.strata_live_decision_log_v1 (observed_at DESC,id DESC)
 INCLUDE (execution_account_id,owner_user_id,outcome,stage,reason_code);
-- Rollback: DROP INDEX private.strata_history_summary_cover_v1;