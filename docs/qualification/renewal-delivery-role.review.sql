-- PostgreSQL 17. Reserve a disabled transport identity. No password, LOGIN,
-- execution membership, role switch, default grant or change to the proof host.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='250ms';
SET LOCAL statement_timeout='2500ms';
DO $guard$
BEGIN
 IF (session_user='postgres' AND current_user=session_user AND current_setting('role')='none'
   AND current_database()='postgres' AND current_setting('server_version_num')::int/10000=17
   AND current_setting('session_replication_role')='origin' AND NOT pg_is_in_recovery()
   AND EXISTS (SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
   AND EXISTS (SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
   AND pg_try_advisory_xact_lock(72521347)
   AND to_regrole('strata_renewal_delivery_v1') IS NULL) IS NOT TRUE
 THEN RAISE EXCEPTION 'fresh_managed_delivery_identity_required'; END IF;
END $guard$;
LOCK TABLE private.renewal_challenge_v1, private.renewal_observation_v1,
 private.renewal_claim_v1, private.renewal_consumed_v1 IN SHARE ROW EXCLUSIVE MODE NOWAIT;
DO $empty$
BEGIN
 IF EXISTS(SELECT FROM private.renewal_challenge_v1) OR EXISTS(SELECT FROM private.renewal_observation_v1)
    OR EXISTS(SELECT FROM private.renewal_claim_v1) OR EXISTS(SELECT FROM private.renewal_consumed_v1)
 THEN RAISE EXCEPTION 'existing_handoff_requires_review'; END IF;
END $empty$;
CREATE ROLE strata_renewal_delivery_v1 NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS
 NOCREATEROLE NOCREATEDB NOREPLICATION CONNECTION LIMIT 1 PASSWORD NULL;
GRANT USAGE ON SCHEMA private TO strata_renewal_delivery_v1;
GRANT SELECT ON private.renewal_challenge_v1 TO strata_renewal_delivery_v1;
GRANT INSERT ON private.renewal_observation_v1 TO strata_renewal_delivery_v1;
DO $validate$
BEGIN
 IF NOT EXISTS (
-- BEGIN DELIVERY PROFILE
 SELECT r.oid FROM pg_catalog.pg_roles r
 WHERE r.rolname='strata_renewal_delivery_v1'
   AND NOT r.rolcanlogin
   AND NOT (r.rolsuper OR r.rolinherit OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
   AND r.rolconnlimit=1 AND r.rolconfig IS NULL
   AND (r.rolvaliduntil IS NULL OR r.rolvaliduntil>clock_timestamp())
   AND NOT EXISTS(SELECT FROM pg_catalog.pg_db_role_setting WHERE setrole=r.oid)
   AND (SELECT count(*)=1 AND bool_and(m.member='postgres'::regrole AND m.grantor=10 AND m.roleid=r.oid
    AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option)
    FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)
   AND NOT pg_has_role('postgres'::regrole,r.oid,'SET,USAGE')
   AND NOT EXISTS(SELECT FROM pg_catalog.pg_class t JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname IN ('private','public','vault','auth') AND t.relkind='S'
       AND has_sequence_privilege(r.oid,t.oid,'SELECT,USAGE,UPDATE'))
   AND NOT has_database_privilege(r.oid,current_database(),'CREATE')
   AND NOT EXISTS(SELECT FROM pg_catalog.pg_namespace n WHERE n.nspowner=r.oid
     OR has_schema_privilege(r.oid,n.oid,'CREATE'))
   AND has_schema_privilege(r.oid,'private','USAGE')
   AND NOT has_schema_privilege(r.oid,'private','USAGE WITH GRANT OPTION')
   AND NOT has_schema_privilege(r.oid,'vault','USAGE')
   AND NOT has_schema_privilege(r.oid,'auth','USAGE')
   AND NOT EXISTS(SELECT FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
     WHERE p.proowner=r.oid OR (n.nspname IN ('public','private','vault','auth') AND
       (p.prosecdef OR (p.prorettype<>'pg_catalog.trigger'::regtype AND
        has_schema_privilege(r.oid,n.oid,'USAGE'))) AND has_function_privilege(r.oid,p.oid,'EXECUTE')))
   AND NOT EXISTS(SELECT FROM pg_catalog.pg_class t JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
    WHERE t.relowner=r.oid OR (n.nspname IN ('private','public','vault','auth') AND t.relkind IN ('r','p','v','m','f') AND (
     has_table_privilege(r.oid,t.oid,'TRUNCATE,DELETE,TRIGGER,MAINTAIN') OR
     has_any_column_privilege(r.oid,t.oid,'UPDATE,REFERENCES,SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION') OR
     (t.oid<>'private.renewal_challenge_v1'::regclass AND has_any_column_privilege(r.oid,t.oid,'SELECT')) OR
     (t.oid<>'private.renewal_observation_v1'::regclass AND has_any_column_privilege(r.oid,t.oid,'INSERT')))))
   AND has_table_privilege(r.oid,'private.renewal_challenge_v1','SELECT')
   AND has_table_privilege(r.oid,'private.renewal_observation_v1','INSERT')
   AND (SELECT count(*)=2 AND bool_and(a.grantee=r.oid AND a.grantor='postgres'::regrole AND NOT a.is_grantable AND
     ((t.relname='renewal_challenge_v1' AND a.privilege_type='SELECT') OR
      (t.relname='renewal_observation_v1' AND a.privilege_type='INSERT')))
     FROM pg_catalog.pg_class t CROSS JOIN LATERAL aclexplode(t.relacl) a
     WHERE t.relnamespace='private'::regnamespace AND t.relname IN
       ('renewal_challenge_v1','renewal_observation_v1','renewal_claim_v1','renewal_consumed_v1')
       AND a.grantee<>t.relowner)
   AND (SELECT count(*)=4 AND bool_and(t.relrowsecurity AND t.relowner='postgres'::regrole AND
      NOT EXISTS(SELECT FROM pg_catalog.pg_attribute att CROSS JOIN LATERAL aclexplode(att.attacl) acl
        WHERE att.attrelid=t.oid AND acl.grantee<>t.relowner) AND
      (SELECT count(*)=1 AND bool_and(g.tgname='retain' AND g.tgenabled='O' AND g.tgtype=58
       AND g.tgqual IS NULL AND g.tgnargs=0 AND cardinality(g.tgattr)=0
       AND g.tgfoid='private.renewal_immutable_v1()'::regprocedure
       AND p.proowner='postgres'::regrole AND NOT p.prosecdef AND lang.lanname='plpgsql'
       AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=pg_catalog'] AND p.provolatile='v'
       AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='7b113dd154451f68f3cd7453634214fff46a8e0457cb69beeb37d6ce987b6aa1')
       FROM pg_catalog.pg_trigger g JOIN pg_catalog.pg_proc p ON p.oid=g.tgfoid
        JOIN pg_catalog.pg_language lang ON lang.oid=p.prolang WHERE g.tgrelid=t.oid AND NOT g.tgisinternal))
     FROM pg_catalog.pg_class t WHERE t.relnamespace='private'::regnamespace AND t.relkind='r'
       AND t.relname IN ('renewal_challenge_v1','renewal_observation_v1','renewal_claim_v1','renewal_consumed_v1'))
   AND (SELECT count(*)=2 AND bool_and(p.polpermissive AND p.polroles=ARRAY[0::oid] AND (
      (t.relname='renewal_challenge_v1' AND p.polname='observe_scope' AND p.polcmd='r' AND p.polqual IS NOT NULL AND p.polwithcheck IS NULL
       AND encode(sha256(convert_to(pg_get_expr(p.polqual,p.polrelid),'UTF8')),'hex')='a164d851946e99e1a8232c94240a17e1b49299e86a0fa84376278e6cea0c1789')
      OR (t.relname='renewal_observation_v1' AND p.polname='publish_once' AND p.polcmd='a' AND p.polwithcheck IS NOT NULL AND p.polqual IS NULL
       AND encode(sha256(convert_to(pg_get_expr(p.polwithcheck,p.polrelid),'UTF8')),'hex')='2175bad9c1e350dcff5a84d98bfbcafabda2a567b58cd8add33452b9148e6053')
    ) IS TRUE) FROM pg_catalog.pg_policy p JOIN pg_catalog.pg_class t ON p.polrelid=t.oid
     WHERE t.relnamespace='private'::regnamespace AND t.relname IN
       ('renewal_challenge_v1','renewal_observation_v1','renewal_claim_v1','renewal_consumed_v1'))
-- END DELIVERY PROFILE
 ) THEN RAISE EXCEPTION 'delivery_scope_unverified'; END IF;
END $validate$;
COMMIT;
