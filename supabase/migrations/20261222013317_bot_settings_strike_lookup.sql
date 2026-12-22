-- The dashboard and owner ARM preparation read the latest persisted STRIKE
-- status for one account and owner. Restrict this index to that exact bot so
-- empty STRIKE histories do not scan unrelated journal rows. Cover only the
-- small response field; keep financial records and wide JSON facts unchanged.
SET LOCAL lock_timeout='1s';
-- Only this one-time index build may scan the journal. Runtime request
-- deadlines and financial authorization checks are unchanged.
SET LOCAL statement_timeout='120s';
CREATE INDEX IF NOT EXISTS strata_owner_latest_strike_decision_v1
 ON private.strata_live_decision_log_v1
 (execution_account_id,owner_user_id,observed_at DESC,id DESC)
 INCLUDE (reason_code)
 WHERE facts->>'botId'='strike-quantitative-v4';

-- An interrupted concurrent prebuild may leave an invalid or unready index.
-- IF NOT EXISTS alone would accept it; repair the index without changing
-- any journal records before allowing the deployment preflight to pass.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_index WHERE indexrelid=
   'private.strata_owner_latest_strike_decision_v1'::regclass
   AND (NOT indisvalid OR NOT indisready)) THEN
  REINDEX INDEX private.strata_owner_latest_strike_decision_v1;
 END IF;
END $$;
SET LOCAL statement_timeout='20s';
-- Rollback: DROP INDEX private.strata_owner_latest_strike_decision_v1;
