-- Do not use after genuine owner activity/receipts exist; preserve history.
-- No CASCADE, no cleanup of existing V2/legacy runtime state.
BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='15s';
-- With FORCE RLS, a filtered SELECT must fail rather than look empty.
SET LOCAL row_security=off;
DO $empty$
DECLARE t text; n bigint;
BEGIN
 IF NOT EXISTS(SELECT FROM pg_catalog.pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls))
 THEN RAISE EXCEPTION 'rollback_refused_without_complete_row_visibility'; END IF;
 IF to_regprocedure('private.strata_flex_owner_run_issue_v3(uuid,uuid,text,bigint,text,jsonb)') IS NOT NULL
    OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('strata_direct_flex_run_service','strata_champion_flex_run_issuer'))
 THEN RAISE EXCEPTION 'rollback_refused_after_issuer_or_roles_install'; END IF;
 FOR t IN SELECT unnest(ARRAY['strata_champion_flex_staged_receipt_v3','strata_champion_flex_transition_v3',
    'strata_champion_flex_ready_v3','strata_champion_flex_active_run_v3'])
 LOOP
   EXECUTE format('LOCK TABLE private.%I IN ACCESS EXCLUSIVE MODE',t);
   EXECUTE format('SELECT count(*) FROM (SELECT 1 FROM private.%I LIMIT 1) q',t) INTO n;
   IF n<>0 THEN RAISE EXCEPTION 'rollback_refused_owner_records_exist'; END IF;
 END LOOP;
END $empty$;
DROP TABLE private.strata_champion_flex_active_run_v3;
DROP TABLE private.strata_champion_flex_ready_v3;
DROP TABLE private.strata_champion_flex_transition_v3;
DROP TABLE private.strata_champion_flex_staged_receipt_v3;
DROP FUNCTION private.strata_flex_closed_registry_immutable_v3();
-- Optional clean role retirement must be separately reviewed by DBA. No
-- automatic DROP ROLE/OWNED because there may be references in other DBs.
COMMIT;
