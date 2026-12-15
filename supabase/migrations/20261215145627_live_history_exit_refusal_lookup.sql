-- Additive reporting index only. No grants, owner scope, money, or events change.
-- Bounds lock acquisition so a busy writer is never queued behind a long wait.
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '20s';
CREATE INDEX IF NOT EXISTS strata_history_exit_refusal_lookup_v1
 ON public.v13_production_observation (account_id, (payload->>'id'), observed_at, id)
 WHERE kind='PROTECTIVE_EXIT_REFUSAL' AND payload->>'diagnosticOnly'='true';
-- Operational rollback, after reverting the dependent optimization if required:
-- DROP INDEX public.strata_history_exit_refusal_lookup_v1;