-- Run after the #640 fixture in the SAME disposable, rollback-only transaction.
-- Keep its successful request and consumption so a used boot can be tested.
DO $fixture$ BEGIN
 IF (current_user=session_user AND session_user='postgres' AND current_database()='postgres'
   AND current_setting('server_version_num')::int/10000=17
   AND current_setting('cluster_name')='isolated_stopped_signer'
   AND inet_server_addr() IS NULL AND inet_client_addr() IS NULL
   AND current_setting('listen_addresses')=''
   AND (SELECT count(*)=1 FROM private.stopped_signer_consumed_v1)) IS NOT TRUE
 THEN RAISE EXCEPTION 'disposable_only'; END IF;
 IF EXISTS(SELECT FROM pg_class c CROSS JOIN pg_roles r
   WHERE c.relnamespace='private'::regnamespace AND c.relname IN ('stopped_prepare_v1','stopped_prepare_ready_v1')
   AND r.rolname IN ('anon','authenticated','service_role','strata_api_runtime',
        'strata_direct_review_service','strata_renewal_delivery_v1')
   AND (has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(r.oid,c.oid,'TRUNCATE,DELETE,TRIGGER,MAINTAIN')))
   OR has_column_privilege('strata_api_login_20261125','private.stopped_prepare_ready_v1','ready_ms','INSERT')
   OR has_any_column_privilege('strata_api_login_20261125','private.stopped_prepare_ready_v1','SELECT')
   OR has_any_column_privilege('strata_api_login_20261125','private.stopped_prepare_v1','INSERT,UPDATE')
 THEN RAISE EXCEPTION 'unexpected_preparation_grant'; END IF;
 BEGIN
   INSERT INTO private.stopped_prepare_v1(deployment,revision,spki,plan,scope,account,owner_id,epoch,
      policy,stake_revision,stake_cents)
     SELECT deployment,revision,spki,plan,scope,account,owner_id,epoch,policy,stake_revision,stake_cents
     FROM private.stopped_signer_request_v1;
   RAISE EXCEPTION 'accepted_prior_challenge';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'stopped_prepare_boot_unavailable' THEN RAISE; END IF;
 END;
END $fixture$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION strata_api_login_20261125;
SET LOCAL application_name='strata-api:00000000-0000-4000-8000-000000000007';
INSERT INTO private.stopped_signer_boot_v1(deployment,revision,spki)
 VALUES('00000000-0000-4000-8000-000000000007',repeat('2',40),'302a300506032b6570032100'||repeat('7',64));
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION postgres;
INSERT INTO private.stopped_prepare_v1(deployment,revision,spki,plan,scope,account,owner_id,epoch,
 policy,stake_revision,stake_cents,created_ms)
 SELECT deployment,revision,spki,repeat('7',64),repeat('8',64),'strata-account-'||repeat('9',24),
 gen_random_uuid(),7,repeat('c',64),5,2500,1 FROM private.stopped_signer_boot_v1
 WHERE deployment='00000000-0000-4000-8000-000000000007';
DO $operator$ BEGIN
 BEGIN
   INSERT INTO private.stopped_prepare_v1 SELECT * FROM private.stopped_prepare_v1;
   RAISE EXCEPTION 'duplicate_preparation';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
   INSERT INTO private.stopped_prepare_ready_v1(deployment,plan,scope)
    SELECT deployment,plan,scope FROM private.stopped_prepare_v1;
   RAISE EXCEPTION 'operator_self_acknowledged';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'stopped_prepare_signer_required' THEN RAISE; END IF;
 END;
END $operator$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION strata_api_login_20261125;
SET LOCAL application_name='strata-api:00000000-0000-4000-8000-000000000008';
DO $other$ BEGIN
 IF EXISTS(SELECT deployment FROM private.stopped_prepare_v1)
 THEN RAISE EXCEPTION 'other_preparation_visible'; END IF;
 BEGIN
   INSERT INTO private.stopped_prepare_ready_v1(deployment,plan,scope)
     VALUES('00000000-0000-4000-8000-000000000008',repeat('7',64),repeat('8',64));
   RAISE EXCEPTION 'missing_preparation_accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $other$;
SET LOCAL application_name='strata-api:00000000-0000-4000-8000-000000000007';
DO $ack$ BEGIN
 IF (SELECT count(deployment) FROM private.stopped_prepare_v1 WHERE stake_cents=2500 AND created_ms>1)<>1
 THEN RAISE EXCEPTION 'missing_current_preparation'; END IF;
 BEGIN
   INSERT INTO private.stopped_prepare_ready_v1(deployment,plan,scope)
    SELECT deployment,plan,repeat('0',64) FROM private.stopped_prepare_v1;
   RAISE EXCEPTION 'changed_scope_accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 INSERT INTO private.stopped_prepare_ready_v1(deployment,plan,scope)
   SELECT deployment,plan,scope FROM private.stopped_prepare_v1;
 BEGIN
   INSERT INTO private.stopped_prepare_ready_v1(deployment,plan,scope)
    SELECT deployment,plan,scope FROM private.stopped_prepare_v1;
   RAISE EXCEPTION 'duplicate_acknowledgement';
 EXCEPTION WHEN unique_violation THEN NULL; END;
END $ack$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION postgres;
DO $unchanged$ BEGIN
 IF (SELECT count(*) FROM private.stopped_prepare_ready_v1 a
      JOIN private.stopped_prepare_v1 p USING(deployment,plan,scope)
      WHERE a.ready_ms-p.created_ms BETWEEN 0 AND 20000)<>1
   OR (SELECT count(*) FROM private.stopped_signer_request_v1)<>1
   OR (SELECT count(*) FROM private.stopped_signer_consumed_v1)<>1
 THEN RAISE EXCEPTION 'preparation_wrote_evidence_or_missing_acknowledgement'; END IF;
 BEGIN
   DELETE FROM private.stopped_prepare_ready_v1;
   RAISE EXCEPTION 'mutable_acknowledgement';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'immutable_stopped_prepare' THEN RAISE; END IF;
 END;
END $unchanged$;
RESET SESSION AUTHORIZATION;
ROLLBACK;
