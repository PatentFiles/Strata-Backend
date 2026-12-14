-- Run in a READ ONLY transaction as the worker after the optional upgrade.
-- Also require all checks from direct-native-worker-preflight.sql.
WITH reachable AS (
 SELECT oid FROM pg_catalog.pg_roles WHERE pg_has_role(session_user,oid,'SET')
), gates AS (
 SELECT p.* FROM pg_catalog.pg_proc p
 WHERE p.oid IN ('private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)'::regprocedure,
                 'private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)'::regprocedure)
), protected(relation) AS (VALUES
 ('private.strata_direct_rounding_authority'::regclass),
 ('private.strata_direct_rounding_review_audit'::regclass),
 ('private.strata_direct_review_custody_v1'::regclass)
)
SELECT current_setting('transaction_read_only')='on' AND current_user=session_user
 AND current_setting('row_security')='on' AND current_setting('session_replication_role')='origin'
 AND pg_has_role(session_user,'strata_api_runtime','USAGE')
 AND has_column_privilege(session_user,'private.strata_direct_rounding_authority','run_binding','SELECT')
 AND has_column_privilege(session_user,'private.strata_owner_arm_attempt','state','SELECT')
 AND has_table_privilege(session_user,'public.v13_production_observation','SELECT')
 AND has_table_privilege(session_user,'public.v13_production_observation','INSERT')
 AND NOT EXISTS(SELECT 1 FROM reachable r JOIN pg_catalog.pg_roles p ON r.oid=p.oid
     WHERE p.rolsuper OR p.rolcreaterole OR p.rolbypassrls OR p.rolreplication OR
       p.rolname IN ('strata_direct_review_writer','strata_direct_review_service'))
 AND NOT EXISTS(SELECT 1 FROM reachable r CROSS JOIN gates g
    WHERE has_function_privilege(r.oid,g.oid,'EXECUTE'))
 AND NOT EXISTS(SELECT 1 FROM reachable r CROSS JOIN protected t JOIN pg_catalog.pg_class c ON c.oid=t.relation
    WHERE NOT c.relrowsecurity OR c.relowner=r.oid OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE')
       OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER'))
 AS worker_isolated,
 (SELECT count(*)=2 AND bool_and(g.prosecdef AND g.proowner='strata_direct_review_writer'::regrole
    AND g.proconfig @> ARRAY['search_path=pg_catalog','row_security=on'] AND cardinality(g.proconfig)=2
    AND has_function_privilege('strata_direct_review_service',g.oid,'EXECUTE')=(g.proname='strata_direct_run_gate_v2')
    AND encode(sha256(convert_to(g.prosrc,'UTF8')),'hex')=CASE WHEN g.proname='strata_direct_run_gate_v2'
     THEN 'aefcc9cc91ff4ba059b781fa16fcfce35ccdef88cbe61bfbc13e537bf2f03bd1'
     ELSE '4a4eb5808e9e9e1997181b0d92852b935db5f7acbce990b29a39ea550028427a' END) FROM gates g)
 AS issuer_scoped,
 EXISTS(SELECT 1 FROM pg_catalog.pg_index WHERE indexrelid='private.direct_owner_one_decision_per_run'::regclass
   AND indrelid='private.strata_direct_rounding_authority'::regclass AND indisready AND indisunique AND indisvalid)
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_constraint WHERE conname='direct_owner_run_v2'
   AND conrelid='private.strata_direct_rounding_authority'::regclass AND convalidated AND contype='c')
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='private.strata_direct_rounding_authority'::regclass
   AND tgname='zz_direct_run_immutable' AND tgenabled IN ('A','O'))
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='private.strata_owner_arm_attempt'::regclass
   AND tgname='strata_owner_arm_history_guard' AND tgenabled IN ('A','O'))
 AS binding_guarded;
