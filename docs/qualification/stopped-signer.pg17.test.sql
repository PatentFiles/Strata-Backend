-- Disposable PG17 only. Use a fresh initdb -U supabase_admin on a Unix socket with
-- listen_addresses='' and cluster_name='isolated_stopped_signer'. Inside this
-- transaction the runner substitutes only the local login OID for 35527::oid
-- and embeds stopped-signer.review.sql without its BEGIN and COMMIT at the marker.
-- No production project, account, secret, network access or execution authority.
BEGIN;
SET LOCAL search_path=pg_catalog;
DO $fixture$ BEGIN
 IF (current_user=session_user AND session_user='supabase_admin'
   AND session_user::regrole::oid=10 AND current_database()='postgres'
   AND current_setting('server_version_num')::int/10000=17
   AND current_setting('cluster_name')='isolated_stopped_signer'
   AND inet_server_addr() IS NULL AND inet_client_addr() IS NULL
   AND current_setting('listen_addresses')='' AND to_regnamespace('private') IS NULL
   AND to_regrole('postgres') IS NULL) IS NOT TRUE
 THEN RAISE EXCEPTION 'disposable_only'; END IF;
END $fixture$;
CREATE ROLE postgres LOGIN CREATEROLE;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE ROLE strata_api_runtime NOINHERIT;
CREATE ROLE strata_direct_review_service;
CREATE ROLE strata_renewal_delivery_v1;
CREATE ROLE strata_api_login_20261125 LOGIN INHERIT;
GRANT strata_api_runtime TO strata_api_login_20261125;
CREATE SCHEMA private AUTHORIZATION postgres;
GRANT USAGE ON SCHEMA private TO strata_api_runtime,strata_direct_review_service,strata_renewal_delivery_v1;
SET SESSION AUTHORIZATION postgres;
ALTER DEFAULT PRIVILEGES IN SCHEMA private GRANT SELECT ON TABLES TO service_role,anon,strata_api_runtime;

-- EMBED ROLLBACK-ONLY INSTALLATION HERE

DO $permissions$ BEGIN
 IF (SELECT count(*)=5 AND bool_and(c.relrowsecurity AND c.relowner='postgres'::regrole)
   FROM pg_class c WHERE c.relnamespace='private'::regnamespace AND c.relkind='r') IS NOT TRUE
   OR EXISTS(SELECT FROM pg_class c CROSS JOIN pg_roles r
    WHERE c.relnamespace='private'::regnamespace AND c.relkind='r'
     AND r.rolname IN ('anon','authenticated','service_role','strata_api_runtime',
        'strata_direct_review_service','strata_renewal_delivery_v1')
     AND (has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
       OR has_table_privilege(r.oid,c.oid,'TRUNCATE,DELETE,TRIGGER,MAINTAIN')))
   OR has_column_privilege('strata_api_login_20261125','private.stopped_signer_boot_v1','created_at','INSERT')
   OR has_column_privilege('strata_api_login_20261125','private.stopped_signer_request_v1','old_id','SELECT')
 THEN RAISE EXCEPTION 'unexpected_scope'; END IF;
END $permissions$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION strata_api_login_20261125;
SET LOCAL application_name='strata-api:00000000-0000-4000-8000-000000000001';
DO $denied$ BEGIN
 BEGIN
   INSERT INTO private.stopped_signer_boot_v1(deployment,revision,spki)
    VALUES('00000000-0000-4000-8000-000000000002',repeat('1',40),'302a300506032b6570032100'||repeat('b',64));
   RAISE EXCEPTION 'accepted_other_deployment';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   INSERT INTO private.stopped_signer_request_v1 DEFAULT VALUES;
   RAISE EXCEPTION 'accepted_self_challenge';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   INSERT INTO private.stopped_signer_claim_v1 DEFAULT VALUES;
   RAISE EXCEPTION 'accepted_self_claim';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   INSERT INTO private.stopped_signer_consumed_v1 DEFAULT VALUES;
   RAISE EXCEPTION 'accepted_self_consumption';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $denied$;
INSERT INTO private.stopped_signer_boot_v1(deployment,revision,spki)
 VALUES('00000000-0000-4000-8000-000000000001',repeat('1',40),'302a300506032b6570032100'||repeat('a',64));
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION postgres;
INSERT INTO private.stopped_signer_request_v1(nonce,plan,revision,deployment,spki,account,owner_id,
 epoch,policy,stake_revision,stake_cents,scope,old_id,next_id,valid_until)
 SELECT '00000000-0000-4000-8000-000000000003',repeat('a',64),revision,deployment,spki,
 'strata-account-'||repeat('1',24),gen_random_uuid(),7,repeat('b',64),4,2000,repeat('c',64),
 gen_random_uuid(),gen_random_uuid(),clock_timestamp()+interval '1 hour'
 FROM private.stopped_signer_boot_v1;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION strata_api_login_20261125;
SET LOCAL application_name='strata-api:00000000-0000-4000-8000-000000000002';
DO $different$ BEGIN
 IF EXISTS(SELECT nonce FROM private.stopped_signer_request_v1)
 THEN RAISE EXCEPTION 'other_deployment_visible'; END IF;
 BEGIN
   INSERT INTO private.stopped_signer_observation_v1(nonce,observed_ms,history,snapshot,signature)
    VALUES('00000000-0000-4000-8000-000000000003',floor(extract(epoch FROM clock_timestamp())*1000),
           repeat('2',64),repeat('3',64),repeat('4',128));
   RAISE EXCEPTION 'accepted_other_deployment_observation';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $different$;
SET LOCAL application_name='strata-api:00000000-0000-4000-8000-000000000001';
DO $observe$ BEGIN
 IF (SELECT count(nonce) FROM private.stopped_signer_request_v1)<>1
 THEN RAISE EXCEPTION 'missing_challenge'; END IF;
 BEGIN
   INSERT INTO private.stopped_signer_observation_v1(nonce,observed_ms,history,snapshot,signature)
    SELECT nonce,created_ms-1,repeat('2',64),repeat('3',64),repeat('4',128)
    FROM private.stopped_signer_request_v1;
   RAISE EXCEPTION 'accepted_pre_challenge_snapshot';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 INSERT INTO private.stopped_signer_observation_v1(nonce,observed_ms,history,snapshot,signature)
   SELECT nonce,created_ms,repeat('2',64),repeat('3',64),repeat('4',128)
   FROM private.stopped_signer_request_v1;
 BEGIN
   INSERT INTO private.stopped_signer_observation_v1(nonce,observed_ms,history,snapshot,signature)
    SELECT nonce,created_ms,repeat('2',64),repeat('3',64),repeat('4',128)
    FROM private.stopped_signer_request_v1;
   RAISE EXCEPTION 'accepted_replay';
 EXCEPTION WHEN unique_violation THEN NULL; END;
END $observe$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION postgres;
INSERT INTO private.stopped_signer_claim_v1(nonce,claimant)
 SELECT nonce,repeat('5',64) FROM private.stopped_signer_observation_v1;
INSERT INTO private.stopped_signer_consumed_v1(nonce,account_projection,preserved)
 SELECT nonce,repeat('6',64),repeat('7',64) FROM private.stopped_signer_claim_v1;
DO $unchanged$ BEGIN
 IF (SELECT count(*) FROM private.stopped_signer_consumed_v1)<>1
 THEN RAISE EXCEPTION 'missing_receipt'; END IF;
 BEGIN
   DELETE FROM private.stopped_signer_consumed_v1;
   RAISE EXCEPTION 'accepted_delete';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'immutable_stopped_signer' THEN RAISE; END IF;
 END;
END $unchanged$;
RESET SESSION AUTHORIZATION;
ROLLBACK;
