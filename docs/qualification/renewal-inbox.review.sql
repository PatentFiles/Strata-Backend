-- Inert review schema. No users, app privileges, live service, or operator decision.
-- Managed session is separate from the restricted reader. No retired maintenance objects.
BEGIN;
SET LOCAL search_path=pg_catalog;
DO $$
BEGIN
 IF (session_user='postgres' AND current_user=session_user AND current_setting('role')='none'
     AND current_database()='postgres' AND current_setting('server_version_num')::int/10000=17
     AND current_setting('session_replication_role')='origin'
     AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
     AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
     AND pg_try_advisory_xact_lock(72521347)) IS NOT TRUE
 THEN RAISE EXCEPTION 'managed_operator_required'; END IF;
END $$;

CREATE TABLE private.renewal_challenge_v1(
 nonce uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account text NOT NULL CHECK(account ~ '^strata-account-[0-9a-f]{24}$'),
 owner_id uuid NOT NULL,
 login_name name NOT NULL, login_id oid NOT NULL,
 spki text NOT NULL CHECK(spki ~ '^302a300506032b6570032100[0-9a-f]{64}$'),
 pin text NOT NULL CHECK(pin ~ '^[a-f0-9]{64}$'),
 plan text NOT NULL CHECK(plan ~ '^[a-f0-9]{64}$'),
 fingerprint text NOT NULL CHECK(length(fingerprint) BETWEEN 1 AND 256),
 cash bigint NOT NULL CHECK(cash>=0),
 created_ms bigint NOT NULL DEFAULT floor(extract(epoch FROM clock_timestamp())*1000)
);
CREATE TABLE private.renewal_observation_v1(
 nonce uuid PRIMARY KEY REFERENCES private.renewal_challenge_v1,
 observed_ms bigint NOT NULL CHECK(observed_ms>0),
 history text NOT NULL CHECK(history ~ '^[a-f0-9]{64}$'),
 snapshot text NOT NULL CHECK(snapshot ~ '^[a-f0-9]{64}$'),
 sig text NOT NULL CHECK(sig ~ '^[a-f0-9]{128}$')
);
-- One-shot claim is durable even if subsequent renewal rolls back or its response is lost.
CREATE TABLE private.renewal_claim_v1(
 nonce uuid PRIMARY KEY REFERENCES private.renewal_observation_v1,
 claimant text NOT NULL UNIQUE CHECK(claimant ~ '^[a-f0-9]{64}$'),
 claimed_ms bigint NOT NULL DEFAULT floor(extract(epoch FROM clock_timestamp())*1000)
);
CREATE TABLE private.renewal_consumed_v1(
 nonce uuid PRIMARY KEY REFERENCES private.renewal_claim_v1,
 old_id uuid NOT NULL UNIQUE, next_id uuid NOT NULL UNIQUE CHECK(next_id<>old_id),
 account_projection text NOT NULL CHECK(account_projection ~ '^[a-f0-9]{64}$'),
 preserved text NOT NULL CHECK(preserved ~ '^[a-f0-9]{64}$'),
 decided_ms bigint NOT NULL DEFAULT floor(extract(epoch FROM clock_timestamp())*1000)
);

CREATE FUNCTION private.renewal_immutable_v1() RETURNS trigger LANGUAGE plpgsql
 SECURITY INVOKER SET search_path=pg_catalog AS $$ BEGIN RAISE EXCEPTION 'immutable_renewal'; END $$;
REVOKE ALL ON FUNCTION private.renewal_immutable_v1() FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,strata_direct_review_service;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['renewal_challenge_v1','renewal_observation_v1','renewal_claim_v1','renewal_consumed_v1'] LOOP
  EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON TABLE private.%I FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,strata_direct_review_service',t);
  EXECUTE format('CREATE TRIGGER retain BEFORE UPDATE OR DELETE OR TRUNCATE ON private.%I FOR EACH STATEMENT EXECUTE FUNCTION private.renewal_immutable_v1()',t);
 END LOOP;
END $$;

-- No grant here. Any future grant must be to a single approved restricted login,
-- never via a membership or the role used by the private approval service.
CREATE POLICY observe_scope ON private.renewal_challenge_v1 FOR SELECT
 USING(login_name=session_user AND login_id=session_user::regrole::oid AND current_user=session_user
   AND current_setting('role')='none' AND current_setting('session_replication_role')='origin'
   AND floor(extract(epoch FROM clock_timestamp())*1000)-created_ms BETWEEN 0 AND 5000);
CREATE POLICY publish_once ON private.renewal_observation_v1 FOR INSERT
 WITH CHECK(EXISTS(SELECT FROM private.renewal_challenge_v1 c
   WHERE c.nonce=renewal_observation_v1.nonce AND observed_ms>=c.created_ms
     AND floor(extract(epoch FROM clock_timestamp())*1000)-observed_ms BETWEEN 0 AND 5000));
COMMIT;
