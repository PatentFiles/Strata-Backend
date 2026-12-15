-- Connect as the actual inherited worker login, never via SET ROLE.
-- Three true flags, five control guards and no SQL errors are required.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='6s';
WITH expected(rel,name) AS (VALUES
 ('public.v13_production_account'::regclass,'maintenance_enable'),
 ('private.kalshi_account_worker_lease'::regclass,'maintenance_claim'),
 ('private.kalshi_account_worker_lease'::regclass,'maintenance_reclaim'),
 ('private.strata_owner_arm_attempt'::regclass,'maintenance_arm'),
 ('public.v13_production_intent'::regclass,'maintenance_entry')
)
SELECT current_user=session_user AND pg_has_role(session_user,'strata_api_runtime','USAGE')
 AND current_setting('session_replication_role')='origin'
 AND NOT EXISTS(SELECT FROM pg_roles p WHERE pg_has_role(session_user,p.oid,'SET')
   AND (p.rolsuper OR p.rolbypassrls OR p.rolcreaterole OR p.rolreplication
     OR p.rolname IN ('strata_direct_review_service','strata_direct_review_writer','strata_champion_policy_writer'))) AS restricted,
 has_any_column_privilege(session_user,'private.strata_owner_maintenance_v1','INSERT')
 AND has_table_privilege(session_user,'private.strata_owner_maintenance_v1','SELECT')
 AND has_column_privilege(session_user,'private.strata_maintenance_flat_v1','account_id','SELECT')
 AND has_column_privilege(session_user,'private.strata_maintenance_serial_v1','singleton','UPDATE')
 AND has_column_privilege(session_user,'public.v13_production_account','owner_control_epoch','UPDATE')
 AND has_column_privilege(session_user,'public.v13_production_account','kill_switch','UPDATE')
 AND has_column_privilege(session_user,'public.v13_production_account','execution_enabled','UPDATE')
 AND has_column_privilege(session_user,'public.v13_production_account','revision','UPDATE')
 AND NOT has_column_privilege(session_user,'private.strata_maintenance_serial_v1','generation','UPDATE')
 AND NOT has_any_column_privilege(session_user,'private.strata_owner_maintenance_v1','UPDATE')
 AND NOT has_table_privilege(session_user,'private.strata_owner_maintenance_v1','DELETE,TRUNCATE,TRIGGER')
 AND NOT has_any_column_privilege(session_user,'private.strata_maintenance_window_v1','INSERT,UPDATE')
 AND NOT has_table_privilege(session_user,'private.strata_maintenance_window_v1','DELETE,TRUNCATE,TRIGGER')
 AND NOT has_function_privilege(session_user,'private.strata_maintenance_phase_v1(uuid,text,text,text)','EXECUTE') AS limited,
 (SELECT count(*)=2 AND bool_and(t.tgenabled IN ('O','A') AND NOT f.prosecdef)
   FROM pg_trigger t JOIN pg_proc f ON f.oid=t.tgfoid
   WHERE t.tgrelid='private.strata_owner_maintenance_v1'::regclass AND
    ((t.tgname='maintenance_apply' AND t.tgfoid='private.strata_pin_apply_v1()'::regprocedure) OR
     (t.tgname='maintenance_deadline' AND t.tgfoid='private.strata_pin_deadline_v1()'::regprocedure
       AND t.tgdeferrable AND t.tginitdeferred))) AS decision_guards,
 (SELECT count(*)::int FROM expected e JOIN pg_trigger t ON t.tgrelid=e.rel AND t.tgname=e.name
   JOIN pg_proc f ON f.oid=t.tgfoid WHERE t.tgfoid='private.strata_pin_fence_v1()'::regprocedure
   AND t.tgenabled IN ('O','A') AND NOT t.tgisinternal AND NOT f.prosecdef) AS control_guards;
COMMIT;
