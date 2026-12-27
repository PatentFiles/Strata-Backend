-- Managed PG17 installation. This creates only the account evidence channel.
-- The operator independently authenticates the build and pins the public key.
-- application_name narrows visibility. It cannot attest to the deployment.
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
   AND EXISTS(SELECT FROM pg_roles r WHERE r.rolname='strata_api_login_20261125'
    AND r.oid=35527::oid AND r.rolcanlogin AND r.rolinherit
    AND pg_has_role(r.oid,'strata_api_runtime','USAGE')
    AND has_schema_privilege(r.oid,'private','USAGE')
    AND NOT has_schema_privilege(r.oid,'private','CREATE')
    AND NOT EXISTS(SELECT FROM pg_roles x WHERE (x.oid=r.oid OR pg_has_role(r.oid,x.oid,'MEMBER'))
     AND (x.rolsuper OR x.rolbypassrls OR x.rolcreaterole OR x.rolreplication OR x.rolcreatedb
      OR x.rolname IN ('postgres','strata_direct_review_writer','strata_direct_review_service',
       'strata_champion_policy_writer','strata_renewal_delivery_v1'))))) IS NOT TRUE
 THEN RAISE EXCEPTION 'stopped_signer_managed_identity_required'; END IF;
END $guard$;

CREATE TABLE private.stopped_signer_boot_v1(
 deployment uuid PRIMARY KEY,
 revision text NOT NULL CHECK(revision ~ '^[a-f0-9]{40}$'),
 spki text NOT NULL UNIQUE CHECK(spki ~ '^302a300506032b6570032100[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(deployment,revision,spki)
);
CREATE TABLE private.stopped_signer_request_v1(
 nonce uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 plan text NOT NULL UNIQUE CHECK(plan ~ '^[a-f0-9]{64}$'),
 revision text NOT NULL, deployment uuid NOT NULL UNIQUE, spki text NOT NULL UNIQUE,
 FOREIGN KEY(deployment,revision,spki) REFERENCES private.stopped_signer_boot_v1(deployment,revision,spki),
 account text NOT NULL CHECK(account ~ '^strata-account-[a-f0-9]{24}$'),
 owner_id uuid NOT NULL,
 epoch bigint NOT NULL CHECK(epoch>0),
 policy text NOT NULL CHECK(policy ~ '^[a-f0-9]{64}$'),
 stake_revision bigint NOT NULL CHECK(stake_revision>0),
 stake_cents bigint NOT NULL CHECK(stake_cents BETWEEN 500 AND 2500000),
 scope text NOT NULL CHECK(scope ~ '^[a-f0-9]{64}$'),
 created_ms bigint NOT NULL DEFAULT floor(extract(epoch FROM clock_timestamp())*1000),
 old_id uuid NOT NULL, next_id uuid NOT NULL UNIQUE CHECK(next_id<>old_id),
 valid_until timestamptz NOT NULL CHECK(isfinite(valid_until))
);
CREATE TABLE private.stopped_signer_observation_v1(
 nonce uuid PRIMARY KEY REFERENCES private.stopped_signer_request_v1,
 observed_ms bigint NOT NULL CHECK(observed_ms>0),
 history text NOT NULL CHECK(history ~ '^[a-f0-9]{64}$'),
 snapshot text NOT NULL CHECK(snapshot ~ '^[a-f0-9]{64}$'),
 signature text NOT NULL CHECK(signature ~ '^[a-f0-9]{128}$')
);
CREATE TABLE private.stopped_signer_claim_v1(
 nonce uuid PRIMARY KEY REFERENCES private.stopped_signer_observation_v1,
 claimant text NOT NULL UNIQUE CHECK(claimant ~ '^[a-f0-9]{64}$'),
 claimed_ms bigint NOT NULL DEFAULT floor(extract(epoch FROM clock_timestamp())*1000)
);
CREATE TABLE private.stopped_signer_consumed_v1(
 nonce uuid PRIMARY KEY REFERENCES private.stopped_signer_claim_v1,
 account_projection text NOT NULL CHECK(account_projection ~ '^[a-f0-9]{64}$'),
 preserved text NOT NULL CHECK(preserved ~ '^[a-f0-9]{64}$'),
 decided_ms bigint NOT NULL DEFAULT floor(extract(epoch FROM clock_timestamp())*1000)
);

-- RLS does not constrain the table owner. Check the actual login on inserts,
-- including owner sessions. No trigger changes role, accepts SQL or mutates money.
CREATE FUNCTION private.stopped_signer_guard_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $guard$
DECLARE ts timestamptz:=clock_timestamp();
 ms bigint:=floor(extract(epoch FROM ts)*1000);
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'immutable_stopped_signer'; END IF;
 IF (current_user=session_user AND current_setting('role')='none'
   AND current_setting('session_replication_role')='origin' AND NOT pg_is_in_recovery()) IS NOT TRUE
 THEN RAISE EXCEPTION 'stopped_signer_session_required'; END IF;
 IF TG_TABLE_NAME IN ('stopped_signer_boot_v1','stopped_signer_observation_v1') THEN
   IF (session_user='strata_api_login_20261125' AND session_user::regrole::oid=35527::oid
     AND current_setting('row_security')='on' AND pg_has_role(session_user,'strata_api_runtime','USAGE')) IS NOT TRUE
   THEN RAISE EXCEPTION 'stopped_signer_identity_required'; END IF;
   RETURN NEW;
 END IF;
 IF session_user<>'postgres' THEN RAISE EXCEPTION 'stopped_signer_operator_required'; END IF;
 IF TG_TABLE_NAME='stopped_signer_request_v1' THEN
   IF NEW.created_ms NOT BETWEEN ms-5000 AND ms OR NEW.valid_until<=ts OR NOT EXISTS(
     SELECT FROM private.stopped_signer_boot_v1 b WHERE b.deployment=NEW.deployment
       AND b.revision=NEW.revision AND b.spki=NEW.spki AND b.created_at BETWEEN ts-interval '30 minutes' AND ts)
   THEN RAISE EXCEPTION 'stopped_signer_boot_unavailable'; END IF;
   PERFORM pg_notify('strata_stopped_signer_v1','');
 ELSE
   IF NOT EXISTS(SELECT FROM private.stopped_signer_request_v1 r
     JOIN private.stopped_signer_observation_v1 o USING(nonce)
     WHERE r.nonce=NEW.nonce AND r.valid_until>ts AND r.created_ms BETWEEN ms-5000 AND ms
     AND o.observed_ms BETWEEN r.created_ms AND ms)
   THEN RAISE EXCEPTION 'stopped_signer_receipt_expired'; END IF;
 END IF;
 RETURN NEW;
END $guard$;

-- Remove inherited default ACLs before granting any individual columns.
DO $acl$
DECLARE t text; grantee_name text; object_name text;
BEGIN
 FOREACH t IN ARRAY ARRAY['boot','request','observation','claim','consumed'] LOOP
   object_name:='stopped_signer_'||t||'_v1';
   EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY',object_name);
   EXECUTE format('REVOKE ALL ON TABLE private.%I FROM PUBLIC',object_name);
   FOR grantee_name IN
    SELECT DISTINCT r.rolname FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
      JOIN pg_roles r ON r.oid=a.grantee
      WHERE c.relnamespace='private'::regnamespace AND c.relname=object_name AND a.grantee<>c.relowner
   LOOP
    EXECUTE format('REVOKE ALL ON TABLE private.%I FROM %I',object_name,grantee_name);
   END LOOP;
   EXECUTE format('CREATE TRIGGER retain BEFORE UPDATE OR DELETE OR TRUNCATE ON private.%I
      FOR EACH STATEMENT EXECUTE FUNCTION private.stopped_signer_guard_v1()',object_name);
   EXECUTE format('CREATE TRIGGER source_check AFTER INSERT ON private.%I
      FOR EACH ROW EXECUTE FUNCTION private.stopped_signer_guard_v1()',object_name);
 END LOOP;
END $acl$;
REVOKE ALL ON FUNCTION private.stopped_signer_guard_v1() FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_api_login_20261125,strata_direct_review_service,strata_renewal_delivery_v1;

CREATE POLICY signer_boot ON private.stopped_signer_boot_v1 FOR INSERT TO strata_api_login_20261125
 WITH CHECK(current_setting('application_name')='strata-api:'||deployment::text);
CREATE POLICY signer_scope ON private.stopped_signer_request_v1 FOR SELECT TO strata_api_login_20261125
 USING(session_user='strata_api_login_20261125' AND session_user::regrole::oid=35527::oid
   AND current_user=session_user AND current_setting('role')='none'
   AND current_setting('session_replication_role')='origin'
   AND current_setting('application_name')='strata-api:'||deployment::text
   AND floor(extract(epoch FROM clock_timestamp())*1000)-created_ms BETWEEN 0 AND 5000
   AND valid_until>clock_timestamp());
CREATE POLICY signer_publish ON private.stopped_signer_observation_v1 FOR INSERT TO strata_api_login_20261125
 WITH CHECK(EXISTS(SELECT FROM private.stopped_signer_request_v1 c
   WHERE c.nonce=stopped_signer_observation_v1.nonce AND observed_ms>=c.created_ms
   AND floor(extract(epoch FROM clock_timestamp())*1000)-observed_ms BETWEEN 0 AND 5000));

GRANT INSERT(deployment,revision,spki) ON private.stopped_signer_boot_v1 TO strata_api_login_20261125;
GRANT SELECT(nonce,plan,revision,deployment,spki,account,owner_id,epoch,policy,stake_revision,stake_cents,scope,created_ms)
 ON private.stopped_signer_request_v1 TO strata_api_login_20261125;
GRANT INSERT(nonce,observed_ms,history,snapshot,signature)
 ON private.stopped_signer_observation_v1 TO strata_api_login_20261125;
COMMIT;
