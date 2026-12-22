-- Additive activation lookup and ARM timing metadata only. No balances,
-- orders, approvals, account controls or historical observations are changed.
SET LOCAL lock_timeout = '1s';
-- This one-time index build may scan an existing journal. This is not an ARM
-- request timeout; runtime progress transactions retain their short bounds.
SET LOCAL statement_timeout = '120s';

-- Keep the existing exact owner/SHA/policy/approval/qualification readback and
-- its LIMIT 2 ambiguity check. This index excludes high-volume market telemetry.
CREATE INDEX IF NOT EXISTS strata_owner_activation_readback_lookup_v1
 ON public.v13_production_observation
 ((payload->>'ownerId'), (payload->>'sha'), observed_at DESC)
 WHERE kind='OWNER_SELF_ACCOUNT_ACTIVATED';

-- An interrupted concurrent prebuild can leave a ready but invalid index.
-- IF NOT EXISTS alone would silently accept it, so finish that index before
-- enabling the application preflight. REINDEX never changes journal records.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=
   'public.strata_owner_activation_readback_lookup_v1'::regclass
   AND (NOT indisvalid OR NOT indisready)) THEN
  REINDEX INDEX public.strata_owner_activation_readback_lookup_v1;
 END IF;
END $$;
SET LOCAL statement_timeout = '20s';

ALTER TABLE private.strata_owner_arm_attempt
 ADD COLUMN IF NOT EXISTS progress_events jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Timestamps come from PostgreSQL at each committed transition, so refreshes
-- and a different API process show the same progress. The application cannot
-- overwrite earlier timings, and this function cannot change financial state.
CREATE OR REPLACE FUNCTION private.strata_owner_arm_progress_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 events jsonb;
 stamp timestamptz := clock_timestamp();
 last_index integer;
BEGIN
 IF TG_OP='INSERT' THEN
  NEW.progress_events := jsonb_build_array(jsonb_build_object(
   'stage',NEW.stage,'startedAt',NEW.created_at,'completedAt',NULL));
  RETURN NEW;
 END IF;
 events := OLD.progress_events;
 IF jsonb_array_length(events)=0 THEN
  events := jsonb_build_array(jsonb_build_object(
   'stage',OLD.stage,'startedAt',OLD.updated_at,'completedAt',NULL));
 END IF;
 IF NEW.stage IS DISTINCT FROM OLD.stage OR NEW.state IS DISTINCT FROM OLD.state THEN
  last_index := jsonb_array_length(events)-1;
  IF events->last_index->>'completedAt' IS NULL THEN
   events := jsonb_set(events,ARRAY[last_index::text,'completedAt'],to_jsonb(stamp));
  END IF;
  IF NEW.stage IS DISTINCT FROM OLD.stage THEN
   events := events || jsonb_build_array(jsonb_build_object(
    'stage',NEW.stage,'startedAt',stamp,
    'completedAt',CASE WHEN NEW.state IN ('READY','STARTED','BLOCKED') THEN stamp ELSE NULL END));
  END IF;
 END IF;
 NEW.progress_events := events;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.strata_owner_arm_progress_v1() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS strata_owner_arm_progress_v1 ON private.strata_owner_arm_attempt;
CREATE TRIGGER strata_owner_arm_progress_v1 BEFORE INSERT OR UPDATE
 ON private.strata_owner_arm_attempt FOR EACH ROW EXECUTE FUNCTION private.strata_owner_arm_progress_v1();
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='strata_api_runtime') THEN
  GRANT EXECUTE ON FUNCTION private.strata_owner_arm_progress_v1() TO strata_api_runtime;
 END IF;
END $$;

-- Operational rollback (after reverting dependent application code):
-- DROP TRIGGER strata_owner_arm_progress_v1 ON private.strata_owner_arm_attempt;
-- DROP FUNCTION private.strata_owner_arm_progress_v1();
-- DROP INDEX public.strata_owner_activation_readback_lookup_v1;
-- Keep progress_events to retain recorded diagnostic history.
