-- PG17 only. Execute as the ordinary worker in a READ ONLY transaction.
-- Require one row and all eight values true. Any error or missing object fails.
-- Also run direct-native-worker-preflight.sql and the recross preflight separately.
-- This statement only reads catalogs and never calls an approval function.
WITH reachable AS (
 SELECT * FROM pg_catalog.pg_roles WHERE pg_has_role(session_user,oid,'SET')
), expected(fn,writer,service_exec) AS (VALUES
 ('private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)'::regprocedure,
  'strata_direct_review_writer'::regrole,false),
 ('private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)'::regprocedure,
  'strata_direct_review_writer'::regrole,true),
 ('private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb)'::regprocedure,
  'strata_champion_policy_writer'::regrole,true),
 ('private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)'::regprocedure,
  'strata_champion_policy_writer'::regrole,true)
), gates AS (
 SELECT p.oid,p.proname,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS digest,
    (p.proowner=e.writer AND p.prosecdef AND p.prokind='f' AND NOT p.proretset
     AND p.prorettype='jsonb'::regtype AND p.prolang=(SELECT oid FROM pg_catalog.pg_language WHERE lanname='plpgsql')
     AND p.proconfig @> ARRAY['search_path=pg_catalog','row_security=on'] AND cardinality(p.proconfig)=2
     AND NOT (w.rolsuper OR w.rolcreaterole OR w.rolcreatedb OR w.rolcanlogin OR w.rolinherit OR w.rolreplication OR w.rolbypassrls)
     AND NOT has_schema_privilege(w.oid,'private','CREATE')
     AND has_function_privilege('strata_direct_review_service',p.oid,'EXECUTE')=e.service_exec
     AND NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
       WHERE acl.grantee<>p.proowner AND (NOT e.service_exec OR acl.is_grantable
        OR acl.grantee<>'strata_direct_review_service'::regrole))
     AND NOT EXISTS(SELECT FROM pg_catalog.pg_roles b
       WHERE b.rolname IN ('anon','authenticated','service_role','strata_api_runtime')
        AND has_function_privilege(b.oid,p.oid,'EXECUTE'))) IS TRUE AS scoped
 FROM expected e JOIN pg_catalog.pg_proc p ON p.oid=e.fn JOIN pg_catalog.pg_roles w ON w.oid=p.proowner
), protected(rel) AS (VALUES
 ('private.strata_direct_rounding_authority'::regclass),
 ('private.strata_direct_rounding_review_audit'::regclass),
 ('private.strata_direct_review_custody_v1'::regclass)
), evidence(rel) AS (VALUES
 ('private.strata_class_review_v2'::regclass),
 ('private.strata_class_revocation_v2'::regclass),
 ('private.strata_current_class_v2'::regclass)
), worker AS (
 SELECT current_setting('server_version_num')::int/10000=17
   AND current_setting('transaction_read_only')='on' AND current_user=session_user
   AND current_setting('row_security')='on' AND current_setting('session_replication_role')='origin'
   AND pg_has_role(session_user,'strata_api_runtime','USAGE')
   AND EXISTS(SELECT FROM reachable WHERE rolname=session_user)
   AND NOT EXISTS(SELECT FROM reachable WHERE rolsuper OR rolbypassrls OR rolcreaterole OR rolreplication
     OR rolname IN ('strata_champion_policy_writer','strata_direct_review_writer','strata_direct_review_service'))
   AND (SELECT count(*)=4 FROM gates)
   AND NOT EXISTS(SELECT FROM reachable r,gates g WHERE has_function_privilege(r.oid,g.oid,'EXECUTE')) AS isolated
), guard AS (
 SELECT encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS digest
 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_trigger t ON t.tgfoid=p.oid
 JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
 WHERE p.oid='private.strata_review_policy_guard()'::regprocedure AND NOT p.prosecdef
   AND p.proconfig=ARRAY['search_path=pg_catalog'] AND p.prorettype='trigger'::regtype
   AND p.prolang=(SELECT oid FROM pg_catalog.pg_language WHERE lanname='plpgsql')
   AND p.provolatile='v' AND NOT p.proisstrict AND NOT p.proleakproof AND p.proparallel='u'
   AND c.oid='public.v13_live_money_policy'::regclass AND c.relrowsecurity AND c.relowner=p.proowner
   AND t.tgname='review_immutable_class' AND t.tgtype=23 AND t.tgenabled='O'
   AND NOT t.tgisinternal AND t.tgqual IS NULL AND t.tgnargs=0 AND cardinality(t.tgattr::smallint[])=0
)
SELECT worker.isolated
 AND has_column_privilege(session_user,'private.strata_direct_rounding_authority','run_binding','SELECT')
 AND has_column_privilege(session_user,'private.strata_owner_arm_attempt','state','SELECT')
 AND has_table_privilege(session_user,'public.v13_production_observation','SELECT')
 AND has_table_privilege(session_user,'public.v13_production_observation','INSERT')
 AND NOT EXISTS(SELECT FROM reachable r CROSS JOIN protected t JOIN pg_catalog.pg_class c ON c.oid=t.rel
   WHERE NOT c.relrowsecurity OR c.relowner=r.oid OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE')
    OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER')) AS worker_isolated,
 (SELECT count(*)=2 FROM gates g WHERE g.scoped AND (g.proname,g.digest) IN
    (('strata_direct_review_gate_v1','4a4eb5808e9e9e1997181b0d92852b935db5f7acbce990b29a39ea550028427a'),
     ('strata_direct_run_gate_v2','481a74359c4a67ee9dc27106c8cf75dbc32bf13b5ded860bcc47a774d231236f')))
 AS issuer_scoped,
 EXISTS(SELECT FROM pg_catalog.pg_index WHERE indexrelid='private.direct_owner_one_decision_per_run'::regclass
   AND indrelid='private.strata_direct_rounding_authority'::regclass AND indisready AND indisunique AND indisvalid)
 AND EXISTS(SELECT FROM pg_catalog.pg_constraint WHERE conname='direct_owner_run_v2'
   AND conrelid='private.strata_direct_rounding_authority'::regclass AND convalidated AND contype='c')
 AND EXISTS(SELECT FROM pg_catalog.pg_trigger WHERE tgrelid='private.strata_direct_rounding_authority'::regclass
   AND tgname='zz_direct_run_immutable' AND tgenabled IN ('A','O'))
 AND EXISTS(SELECT FROM pg_catalog.pg_trigger WHERE tgrelid='private.strata_owner_arm_attempt'::regclass
   AND tgname='strata_owner_arm_history_guard' AND tgenabled IN ('A','O')) AS binding_guarded,
 worker.isolated AS worker_cannot_issue,
 NOT EXISTS(SELECT FROM evidence e JOIN pg_catalog.pg_class c ON c.oid=e.rel
    WHERE NOT has_table_privilege(session_user,c.oid,'SELECT') OR (c.relkind='r' AND NOT c.relrowsecurity)
       OR EXISTS(SELECT FROM reachable r WHERE c.relowner=r.oid OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE')
       OR has_table_privilege(r.oid,c.oid,'TRIGGER,TRUNCATE,DELETE'))) AS receipt_read_only,
 EXISTS(SELECT FROM gates g,guard h WHERE g.proname='strata_champion_policy_gate_v2' AND g.scoped
   AND (g.digest,h.digest) IN
    (('ddf87e5c00dece1eb8d3935c318f6ed64000bfb300418b8a5cd99108405c8ac3','27b621e70399b2881630961edc0a397441c1e8bd9bceb59742b6849224beb39a'),
     ('5452061ee7d6ff89670ca33f5834ea88ef4e5fd2c22a8f86e7408d9d5eec3f35','aaf959daaede5b07a2142a6c079e3ffdadf074a515de1e278d40eceea0250729')))
 AS policy_gate_pinned,
 EXISTS(SELECT FROM gates g WHERE g.proname='strata_held_stake_gate_v1' AND g.scoped
   AND g.digest='393f8abf8480dfdc4b1451336484c556dad736d51d4a95c5b00fa9d00f2018b0') AS held_gate_pinned,
 EXISTS(SELECT FROM pg_catalog.pg_constraint
   WHERE conrelid='public.v13_live_money_policy'::regclass AND conname='v13_live_money_policy_entry_mode_check'
    AND contype='c' AND convalidated AND conislocal AND NOT connoinherit AND coninhcount=0
    AND encode(sha256(convert_to(pg_get_constraintdef(oid,false),'UTF8')),'hex')=
      '80681cfa190eb9dddd95b10e4cc9b95064920ce1187fc56ff1046a8882c9c01e')
 AS held_policy_guarded
FROM worker;
