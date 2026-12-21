-- Switching away from upgraded Warren deletes the STRIKE selection row.
-- The restricted API role already has SELECT, INSERT and UPDATE. Without
-- DELETE, that owner switch fails closed and leaves the saved bot unchanged.
-- This grant does not migrate accounts, move cash, or start a worker.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF to_regclass('private.strata_owner_strike_selection') IS NULL THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'strata_api_runtime') THEN
    GRANT DELETE ON private.strata_owner_strike_selection TO strata_api_runtime;
  END IF;
END $$;

COMMIT;
