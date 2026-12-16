-- Additional probes after installation using the unchanged ordinary worker session.
-- Require all three values true. Run the seven preexisting checks separately.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='12s';
WITH reachable AS (
 SELECT * FROM pg_catalog.pg_roles WHERE pg_has_role(session_user,oid,'SET')
), gate AS (
 SELECT * FROM pg_catalog.pg_proc WHERE oid='private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb)'::regprocedure
), evidence(rel) AS (VALUES ('private.strata_class_review_v2'::regclass),('private.strata_class_revocation_v2'::regclass),
 ('private.strata_current_class_v2'::regclass))
SELECT current_setting('transaction_read_only')='on' AND current_user=session_user AND current_setting('row_security')='on'
 AND current_setting('session_replication_role')='origin' AND pg_has_role(session_user,'strata_api_runtime','USAGE')
 AND EXISTS(SELECT FROM reachable WHERE rolname=session_user)
 AND NOT EXISTS(SELECT FROM reachable WHERE rolsuper OR rolbypassrls OR rolcreaterole OR rolreplication OR rolname IN
     ('strata_champion_policy_writer','strata_direct_review_service','strata_direct_review_writer'))
 AND NOT EXISTS(SELECT FROM reachable r,gate g WHERE has_function_privilege(r.oid,g.oid,'EXECUTE')) AS worker_cannot_issue,
 NOT EXISTS(SELECT FROM evidence e JOIN pg_class c ON c.oid=e.rel
    WHERE NOT has_table_privilege(session_user,c.oid,'SELECT') OR (c.relkind='r' AND NOT c.relrowsecurity)
       OR EXISTS(SELECT FROM reachable r WHERE c.relowner=r.oid OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE')
       OR has_table_privilege(r.oid,c.oid,'TRIGGER,TRUNCATE,DELETE'))) AS receipt_read_only,
 EXISTS(SELECT FROM gate g JOIN pg_roles p ON p.oid=g.proowner WHERE p.rolname='strata_champion_policy_writer'
    AND NOT (p.rolsuper OR p.rolcreaterole OR p.rolcreatedb OR p.rolcanlogin OR p.rolinherit OR p.rolbypassrls OR p.rolreplication)
    AND g.prosecdef AND g.proconfig @> ARRAY['search_path=pg_catalog','row_security=on'] AND cardinality(g.proconfig)=2
    AND (encode(sha256(convert_to(g.prosrc,'UTF8')),'hex'),
       (SELECT encode(sha256(convert_to(q.prosrc,'UTF8')),'hex') FROM pg_proc q
          WHERE q.oid='private.strata_review_policy_guard()'::regprocedure AND NOT q.prosecdef)) IN
    (('ddf87e5c00dece1eb8d3935c318f6ed64000bfb300418b8a5cd99108405c8ac3','594e25a237d8901b70cf052985899e89bdecb3e2475fe437298b8f9d54fe2c52'),
     ('5452061ee7d6ff89670ca33f5834ea88ef4e5fd2c22a8f86e7408d9d5eec3f35','e626c471992fb168d72c17f0d529b625b5557bc69066655d25d4f124919ad3fc'))
    AND has_function_privilege('strata_direct_review_service',g.oid,'EXECUTE')
    AND NOT EXISTS(SELECT FROM pg_roles b WHERE b.rolname IN ('anon','authenticated','service_role','strata_api_runtime')
       AND has_function_privilege(b.oid,g.oid,'EXECUTE'))) AS policy_gate_pinned;
ROLLBACK;
