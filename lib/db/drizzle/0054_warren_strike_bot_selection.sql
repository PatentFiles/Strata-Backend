-- Allow the upgraded Warren Buffett identity without rewriting saved rows.
-- Legacy delayed-cross remains valid for historical attribution and rollback.
-- This migration does not migrate accounts, move cash, or start a worker.
-- The selection table is installed by the owner-bot release; skip only when
-- that table is not present yet so later installers can reapply this file.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF to_regclass('private.strata_owner_bot_selection') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE private.strata_owner_bot_selection
    DROP CONSTRAINT IF EXISTS strata_owner_bot_selection_bot_id_check;
  ALTER TABLE private.strata_owner_bot_selection
    ADD CONSTRAINT strata_owner_bot_selection_bot_id_check
    CHECK (bot_id IN (
      'v13-champion-2-c52-confirm53',
      'warren-buffett-delayed-cross-v1',
      'strike-quantitative-v4'
    ));
END $$;

COMMIT;
