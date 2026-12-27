-- Stopped signer preparation only. An acknowledgement is not evidence and
-- starts no challenge. The separate five-second challenge rules remain unchanged.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='250ms';
SET LOCAL statement_timeout='3s';
DO $guard$
BEGIN
 IF (session_user='postgres' AND current_user=session_user AND current_setting('role')='none'
   AND current_database()='postgres' AND current_setting('server_version_num')::int/10000=17
   AND current_setting('session_replication_role')='origin' AND NOT pg_is_in_recovery()
   AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
   AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
   AND pg_try_advisory_xact_lock(72521347)
   AND (SELECT count(*)=5 AND bool_and(relowner=session_user::regrole AND relrowsecurity)
     FROM pg_class WHERE relnamespace='private'::regnamespace AND relkind='r'
     AND relname IN ('stopped_signer_boot_v1','stopped_signer_request_v1','stopped_signer_observation_v1',
      'stopped_signer_claim_v1','stopped_signer_consumed_v1'))
   AND EXISTS(SELECT FROM pg_roles r WHERE r.rolname='strata_api_login_20261125'
    AND r.oid=35527::oid AND r.rolcanlogin AND r.rolinherit
    AND pg_has_role(r.oid,'strata_api_runtime','USAGE')
    AND NOT has_any_column_privilege(r.oid,'private.stopped_signer_request_v1','INSERT,UPDATE')
    AND NOT has_any_column_privilege(r.oid,'private.stopped_signer_claim_v1','INSERT,UPDATE')
    AND NOT has_any_column_privilege(r.oid,'private.stopped_signer_consumed_v1','INSERT,UPDATE')
    AND has_schema_privilege(r.oid,'private','USAGE')
    AND NOT has_schema_privilege(r.oid,'private','CREATE')
    AND NOT EXISTS(SELECT FROM pg_roles x WHERE (x.oid=r.oid OR pg_has_role(r.oid,x.oid,'MEMBER'))
     AND (x.rolsuper OR x.rolbypassrls OR x.rolcreaterole OR x.rolreplication OR x.rolcreatedb
      OR x.rolname IN ('postgres','strata_direct_review_writer','strata_direct_review_service',
       'strata_champion_policy_writer','strata_renewal_delivery_v1'))))) IS NOT TRUE
 THEN RAISE EXCEPTION 'stopped_prepare_managed_identity_required'; END IF;
END $guard$;

CREATE TABLE private.stopped_prepare_v1(
 deployment uuid PRIMARY KEY, revision text NOT NULL, spki text NOT NULL UNIQUE,
 FOREIGN KEY(deployment,revision,spki) REFERENCES private.stopped_signer_boot_v1(deployment,revision,spki),
 plan text NOT NULL UNIQUE CHECK(plan ~ '^[a-f0-9]{64}$'),
 scope text NOT NULL CHECK(scope ~ '^[a-f0-9]{64}$'),
 account text NOT NULL CHECK(account ~ '^strata-account-[a-f0-9]{24}$'),
 owner_id uuid NOT NULL, epoch bigint NOT NULL CHECK(epoch>0),
 policy text NOT NULL CHECK(policy ~ '^[a-f0-9]{64}$'),
 stake_revision bigint NOT NULL CHECK(stake_revision>0),
 stake_cents bigint NOT NULL CHECK(stake_cents BETWEEN 500 AND 2500000),
 created_ms bigint NOT NULL DEFAULT floor(extract(epoch FROM clock_timestamp())*1000),
 UNIQUE(deployment,plan,scope)
);
CREATE TABLE private.stopped_prepare_ready_v1(
 deployment uuid PRIMARY KEY, plan text NOT NULL, scope text NOT NULL,
 ready_ms bigint NOT NULL DEFAULT floor(extract(epoch FROM clock_timestamp())*1000),
 FOREIGN KEY(deployment,plan,scope) REFERENCES private.stopped_prepare_v1(deployment,plan,scope)
);

-- Row security alone does not constrain table owners. Verify session identity
-- for both paths, reject role switching and always use the database clock.
CREATE FUNCTION private.stopped_prepare_guard_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $guard$
DECLARE ts timestamptz:=clock_timestamp();
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'immutable_stopped_prepare'; END IF;
 IF (current_user=session_user AND current_setting('role')='none'
   AND current_setting('session_replication_role')='origin' AND NOT pg_is_in_recovery()) IS NOT TRUE
 THEN RAISE EXCEPTION 'stopped_prepare_session_required'; END IF;
 IF TG_TABLE_NAME='stopped_prepare_ready_v1' THEN
   IF (session_user='strata_api_login_20261125' AND session_user::regrole::oid=35527::oid
     AND current_setting('row_security')='on' AND pg_has_role(session_user,'strata_api_runtime','USAGE')
     AND current_setting('application_name')='strata-api:'||NEW.deployment::text) IS NOT TRUE
   THEN RAISE EXCEPTION 'stopped_prepare_signer_required'; END IF;
   NEW.ready_ms:=floor(extract(epoch FROM ts)*1000);
   RETURN NEW;
 END IF;
 IF session_user<>'postgres' OR NOT pg_try_advisory_xact_lock(72521347)
 THEN RAISE EXCEPTION 'stopped_prepare_operator_required'; END IF;
 IF TG_WHEN='AFTER' THEN
   PERFORM pg_notify('strata_stopped_prepare_v1','');
   RETURN NEW;
 END IF;
 LOCK TABLE private.stopped_signer_request_v1 IN SHARE MODE NOWAIT;
 IF NOT EXISTS(SELECT FROM private.stopped_signer_boot_v1 b WHERE b.deployment=NEW.deployment
   AND b.revision=NEW.revision AND b.spki=NEW.spki AND b.created_at BETWEEN ts-interval '30 minutes' AND ts)
   OR EXISTS(SELECT FROM private.stopped_signer_request_v1 r
     WHERE r.deployment=NEW.deployment OR r.spki=NEW.spki OR r.plan=NEW.plan
      OR (r.account=NEW.account AND floor(extract(epoch FROM ts)*1000)-r.created_ms BETWEEN 0 AND 5000))
 THEN RAISE EXCEPTION 'stopped_prepare_boot_unavailable'; END IF;
 NEW.created_ms:=floor(extract(epoch FROM ts)*1000);
 RETURN NEW;
END $guard$;

-- Do not inherit broad project defaults on either new relation or the trigger.
DO $acl$
DECLARE obj text; who text;
BEGIN
 FOREACH obj IN ARRAY ARRAY['stopped_prepare_v1','stopped_prepare_ready_v1'] LOOP
   EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY',obj);
   EXECUTE format('REVOKE ALL ON TABLE private.%I FROM PUBLIC',obj);
   FOR who IN SELECT DISTINCT r.rolname FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     JOIN pg_roles r ON r.oid=a.grantee
     WHERE c.relnamespace='private'::regnamespace AND c.relname=obj AND a.grantee<>c.relowner
   LOOP
    EXECUTE format('REVOKE ALL ON TABLE private.%I FROM %I',obj,who);
   END LOOP;
   EXECUTE format('CREATE TRIGGER retain BEFORE UPDATE OR DELETE OR TRUNCATE ON private.%I
      FOR EACH STATEMENT EXECUTE FUNCTION private.stopped_prepare_guard_v1()',obj);
   EXECUTE format('CREATE TRIGGER source_check BEFORE INSERT ON private.%I
      FOR EACH ROW EXECUTE FUNCTION private.stopped_prepare_guard_v1()',obj);
 END LOOP;
 REVOKE ALL ON FUNCTION private.stopped_prepare_guard_v1() FROM PUBLIC;
 FOR who IN SELECT DISTINCT r.rolname FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
   JOIN pg_roles r ON r.oid=a.grantee
   WHERE p.oid='private.stopped_prepare_guard_v1()'::regprocedure AND a.grantee<>p.proowner
 LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION private.stopped_prepare_guard_v1() FROM %I',who);
 END LOOP;
END $acl$;

CREATE TRIGGER wake_preparer AFTER INSERT ON private.stopped_prepare_v1
 FOR EACH ROW EXECUTE FUNCTION private.stopped_prepare_guard_v1();

CREATE POLICY prepare_scope ON private.stopped_prepare_v1 FOR SELECT TO strata_api_login_20261125
 USING(session_user='strata_api_login_20261125' AND session_user::regrole::oid=35527::oid
  AND current_user=session_user AND current_setting('role')='none'
  AND current_setting('session_replication_role')='origin' AND pg_has_role(session_user,'strata_api_runtime','USAGE')
  AND current_setting('application_name')='strata-api:'||deployment::text
  AND floor(extract(epoch FROM clock_timestamp())*1000)-created_ms BETWEEN 0 AND 20000);
CREATE POLICY acknowledge_scope ON private.stopped_prepare_ready_v1 FOR INSERT TO strata_api_login_20261125
 WITH CHECK(EXISTS(SELECT FROM private.stopped_prepare_v1 p
   WHERE p.deployment=stopped_prepare_ready_v1.deployment
   AND p.plan=stopped_prepare_ready_v1.plan AND p.scope=stopped_prepare_ready_v1.scope
   AND stopped_prepare_ready_v1.ready_ms-p.created_ms BETWEEN 0 AND 20000));

GRANT SELECT(deployment,revision,spki,plan,scope,account,owner_id,epoch,policy,stake_revision,stake_cents,created_ms)
 ON private.stopped_prepare_v1 TO strata_api_login_20261125;
GRANT INSERT(deployment,plan,scope) ON private.stopped_prepare_ready_v1 TO strata_api_login_20261125;
COMMIT;
