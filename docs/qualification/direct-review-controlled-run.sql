-- Optional stopped-release upgrade after direct-review-install and owner ARM.
-- Issuer EXECUTE moves from V1 to V2. No runtime grant, technical binding or decision is inserted.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';
SELECT pg_advisory_xact_lock(hashtextextended('strata:owner-review-install:v1',0));
DO $check$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_proc
   WHERE oid='private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)'::regprocedure
   AND proowner='strata_direct_review_writer'::regrole AND prosecdef
   AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='4a4eb5808e9e9e1997181b0d92852b935db5f7acbce990b29a39ea550028427a')
 OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='private.strata_owner_arm_attempt'::regclass
   AND tgname='strata_owner_arm_history_guard' AND tgenabled IN ('A','O'))
 THEN RAISE EXCEPTION 'direct_run_prerequisites_missing'; END IF;
END $check$;

-- Existing grants keep their original deadline. V2 uses a separate immutable
-- binding. The PG infinity marker fails the old <= issued + 2 hours predicate.
ALTER TABLE private.strata_direct_rounding_authority ADD COLUMN run_binding jsonb,
 ADD CONSTRAINT direct_owner_run_v2 CHECK (run_binding IS NULL OR (
   jsonb_typeof(run_binding)='object' AND run_binding->>'kind'='DIRECT_OWNER_RUN_V2'
   AND run_binding->>'requestId' ~ '^[a-f0-9-]{36}$' AND run_binding->>'epoch' ~ '^[1-9][0-9]*$'
   AND run_binding->>'releaseSha' ~ '^[0-9a-f]{40}$' AND run_binding->>'rules' ~ '^[0-9a-f]{64}$'
   AND reviewed_by_user_id=owner_user_id AND isfinite(issued_at)
   AND ((review_provenance='OWNER_APPROVED' AND expires_at='infinity'::timestamptz)
      OR (review_provenance='OWNER_REVOKED' AND expires_at=issued_at))
 ) IS TRUE);
CREATE UNIQUE INDEX direct_owner_one_decision_per_run
 ON private.strata_direct_rounding_authority(account_id,(run_binding->>'requestId'))
 WHERE run_binding IS NOT NULL AND review_provenance='OWNER_APPROVED';

CREATE FUNCTION private.strata_direct_run_immutable_v2() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $immutable$
BEGIN
 IF TG_OP='UPDATE' AND NEW.run_binding IS DISTINCT FROM OLD.run_binding THEN
   RAISE EXCEPTION 'direct_owner_run_is_immutable';
 END IF;
 IF TG_OP='INSERT' AND NEW.run_binding IS NULL AND EXISTS (
   SELECT 1 FROM private.strata_direct_rounding_authority
    WHERE account_id=NEW.account_id AND run_binding IS NOT NULL)
   THEN RAISE EXCEPTION 'direct_owner_legacy_downgrade_refused'; END IF;
 RETURN NEW;
END $immutable$;
REVOKE ALL ON FUNCTION private.strata_direct_run_immutable_v2() FROM PUBLIC;
CREATE TRIGGER zz_direct_run_immutable AFTER INSERT OR UPDATE
 ON private.strata_direct_rounding_authority FOR EACH ROW EXECUTE FUNCTION private.strata_direct_run_immutable_v2();

GRANT SELECT(owner_control_epoch,kill_switch,execution_enabled,blocked_reason,fee_artifact_digest,policy_id)
 ON public.v13_production_account TO strata_direct_review_writer;
GRANT SELECT(id) ON private.kalshi_connection_credentials TO strata_direct_review_writer;
GRANT SELECT(request_id,owner_user_id,execution_account_id,control_epoch,release_commit_sha,state,
 final_key_fingerprint,final_policy_hash,final_fee_digest,final_stake_cents,expires_at)
 ON private.strata_owner_arm_attempt TO strata_direct_review_writer;
CREATE POLICY direct_run_read_arm_v2 ON private.strata_owner_arm_attempt
 FOR SELECT TO strata_direct_review_writer USING(EXISTS(
   SELECT 1 FROM private.strata_direct_review_custody_v1 c
    WHERE c.account_id=strata_owner_arm_attempt.execution_account_id
      AND c.owner_user_id=strata_owner_arm_attempt.owner_user_id
      AND c.revoked_at IS NULL AND c.valid_until>clock_timestamp()));
GRANT INSERT(run_binding) ON private.strata_direct_rounding_authority TO strata_direct_review_writer;
CREATE POLICY direct_run_audit_v2 ON private.strata_direct_rounding_review_audit
 FOR INSERT TO strata_direct_review_writer WITH CHECK (
   review_bytes::jsonb->>'kind'='DIRECT_OWNER_RUN_DECISION_V2'
   AND review_bytes::jsonb->>'provenance' IN ('OWNER_APPROVED','OWNER_REVOKED'));

-- A temporary SET edge is needed only for this ownership transfer on managed
-- PostgreSQL. The migration transaction removes it before any other session can see it.
DO $ownership$
BEGIN
 IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) THEN
   IF current_user<>'postgres' OR current_user<>session_user
      OR pg_has_role(current_user,'strata_direct_review_writer','SET')
   THEN RAISE EXCEPTION 'managed_creator_required'; END IF;
   GRANT strata_direct_review_writer TO postgres WITH SET TRUE, INHERIT FALSE;
 END IF;
END $ownership$;
GRANT CREATE ON SCHEMA private TO strata_direct_review_writer;

CREATE FUNCTION private.strata_direct_run_gate_v2(
 p_custody uuid,p_binding jsonb,p_subject uuid,p_account text,p_decision text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog SET row_security=on AS $run$
DECLARE
 legacy jsonb; evidence jsonb; binding jsonb; prior private.strata_direct_rounding_authority%ROWTYPE;
 attempt record; decision jsonb; preview text; digest text; issued timestamptz; issued_ms bigint;
 deadline timestamptz; generation bigint; revoke_run boolean; can_approve boolean; can_revoke boolean;
 result jsonb;
BEGIN
 IF session_user<>'strata_direct_review_service' OR current_user<>'strata_direct_review_writer'
   OR current_setting('transaction_isolation')<>'read committed'
   OR current_setting('session_replication_role')<>'origin' OR current_setting('row_security')<>'on'
   OR (p_binding->>'issuerRevision' ~ '^[0-9a-f]{40}$') IS NOT TRUE THEN RETURN NULL; END IF;
 IF p_subject IS NULL AND p_account IS NULL AND p_decision IS NULL THEN
   RETURN private.strata_direct_review_gate_v1(p_custody,p_binding,NULL,NULL,NULL);
 END IF;
 IF p_subject IS NULL OR p_account IS NULL THEN RETURN NULL; END IF;
 IF p_decision IS NOT NULL THEN
   IF octet_length(p_decision) NOT BETWEEN 1 AND 8192 OR current_setting('transaction_read_only')<>'off'
      THEN RETURN NULL; END IF;
   -- Same first lock as STOP, beginPreparedStart and the final dispatch transaction.
   PERFORM 1 FROM public.v13_production_account a JOIN private.strata_direct_review_custody_v1 c
     ON c.owner_user_id=a.owner_user_id AND c.account_id=a.id
     WHERE c.id=p_custody AND c.service_binding=p_binding AND c.revoked_at IS NULL
       AND c.valid_until>clock_timestamp() AND a.id=p_account AND a.owner_user_id=p_subject
     FOR UPDATE OF a;
   IF NOT FOUND THEN RETURN NULL; END IF;
   PERFORM 1 FROM private.strata_direct_review_custody_v1 WHERE id=p_custody FOR SHARE;
   PERFORM 1 FROM private.strata_runtime_auth_user_v1 WHERE id=p_subject FOR SHARE;
   PERFORM 1 FROM private.kalshi_connection_credentials k
     JOIN public.v13_production_account a ON a.kalshi_connection_id=k.financial_account_id
      AND a.owner_user_id=k.owner_user_id
     WHERE a.id=p_account AND a.owner_user_id=p_subject AND k.revoked_at IS NULL
       AND k.role IN ('restricted_execution','verification') FOR SHARE OF k;
 END IF;
 -- Only use the locked, pinned V1 evidence reader. Never manufacture a V1 decision.
 legacy:=private.strata_direct_review_gate_v1(p_custody,p_binding,p_subject,p_account,NULL);
 evidence:=legacy->'evidence';
 IF (evidence->>'kind'='DIRECT_ACCOUNT_OWNER_PREVIEW_V1' AND evidence->>'owner'=p_subject::text
    AND evidence->>'accountId'=p_account AND evidence->'serviceBinding'=p_binding) IS NOT TRUE
    THEN RETURN NULL; END IF;
 SELECT r.request_id,r.control_epoch,r.state,r.expires_at,r.release_commit_sha,r.final_fee_digest,
   r.final_policy_hash,r.final_stake_cents,a.policy_id,e.id AS eid,v.id AS vid,
   e.verified_at AS eat,v.verified_at AS vat,
   a.execution_enabled AND NOT a.kill_switch AND a.blocked_reason IS NULL AS ready
 INTO STRICT attempt FROM public.v13_production_account a
 JOIN private.strata_owner_arm_attempt r ON r.execution_account_id=a.id AND r.owner_user_id=a.owner_user_id
   AND r.control_epoch=a.owner_control_epoch AND r.release_commit_sha=p_binding->>'issuerRevision'
   AND r.final_key_fingerprint=a.key_fingerprint AND r.final_fee_digest=a.fee_artifact_digest
 JOIN private.kalshi_connection_credentials e ON e.owner_user_id=a.owner_user_id
   AND e.financial_account_id=a.kalshi_connection_id AND e.role='restricted_execution' AND e.revoked_at IS NULL
 JOIN private.kalshi_connection_credentials v ON v.owner_user_id=a.owner_user_id
   AND v.financial_account_id=a.kalshi_connection_id AND v.role='verification' AND v.revoked_at IS NULL
 WHERE a.id=p_account AND a.owner_user_id=p_subject AND a.policy_id IS NOT NULL
   AND e.key_fingerprint=evidence->>'executionFingerprint' AND v.key_fingerprint=evidence->>'verificationFingerprint'
   AND e.provider_connection_id::text=evidence->>'provider' AND v.provider_connection_id=e.provider_connection_id;
 binding:=jsonb_build_object('kind','DIRECT_OWNER_RUN_V2','requestId',attempt.request_id,
   'epoch',attempt.control_epoch::text,'releaseSha',attempt.release_commit_sha,
   'rules',encode(sha256(convert_to('DIRECT_OWNER_RUN_V2:1:2:CHAMPION:NATIVE_ZERO:'||
     (p_binding->>'documentationPolicyDigest'),'UTF8')),'hex'),
   'connection',evidence->>'connection','provider',evidence->>'provider',
   'executionId',attempt.eid,'verificationId',attempt.vid,
   'executionAt',extract(epoch FROM attempt.eat)::text,'verificationAt',extract(epoch FROM attempt.vat)::text,
   'policyId',attempt.policy_id,'policyHash',attempt.final_policy_hash,
   'feeDigest',attempt.final_fee_digest,'stakeCents',attempt.final_stake_cents);
 SELECT * INTO prior FROM private.strata_direct_rounding_authority
   WHERE account_id=p_account ORDER BY scope_generation DESC LIMIT 1;
 generation:=coalesce(prior.scope_generation,0)+1;
 IF generation-1<>(evidence->>'previousGeneration')::bigint
    OR (prior.scope_generation IS NOT NULL AND (prior.review_provenance IS NULL
       OR prior.owner_user_id<>p_subject OR prior.reviewed_by_user_id<>p_subject)) THEN RETURN NULL; END IF;
 can_approve:=attempt.state='READY' AND attempt.ready AND attempt.final_stake_cents=1500
    AND attempt.expires_at>clock_timestamp()
    AND NOT EXISTS (SELECT 1 FROM private.strata_direct_rounding_authority r
       WHERE r.account_id=p_account AND r.run_binding->>'requestId'=attempt.request_id::text);
 can_revoke:=coalesce(prior.state='APPROVED' AND prior.review_provenance='OWNER_APPROVED'
    AND prior.run_binding=binding AND prior.revoked_at IS NULL,false);
 IF (can_approve OR can_revoke) IS NOT TRUE THEN RETURN NULL; END IF;
 deadline:=to_timestamp((evidence->>'previewUntilMs')::bigint/1000.0);
 IF can_approve THEN deadline:=least(deadline,attempt.expires_at); END IF;
 evidence:=evidence||jsonb_build_object('kind','DIRECT_OWNER_RUN_PREVIEW_V2','run',binding,
   'canApprove',can_approve,'canRevoke',can_revoke,'previewUntilMs',floor(extract(epoch FROM deadline)*1000));
 preview:=encode(sha256(convert_to(evidence::text,'UTF8')),'hex');
 IF p_decision IS NULL THEN RETURN jsonb_build_object('evidence',evidence,'previewDigest',preview,
   'ms',floor(extract(epoch FROM clock_timestamp())*1000)); END IF;
 decision:=p_decision::jsonb;
 issued_ms:=(decision->>'issuedAtMs')::bigint;
 issued:=to_timestamp(issued_ms/1000.0);
 revoke_run:=decision->>'provenance'='OWNER_REVOKED';
 IF (decision=jsonb_build_object('kind','DIRECT_OWNER_RUN_DECISION_V2','evidence',evidence,
       'previewDigest',preview,'generation',generation,'issuedAtMs',issued_ms,
       'provenance',CASE WHEN revoke_run THEN 'OWNER_REVOKED' ELSE 'OWNER_APPROVED' END,
       'confirmation',CASE WHEN revoke_run THEN 'I_REVOKE_DIRECT_FOR_THIS_RUN_V2'
         ELSE 'I_APPROVE_DIRECT_FOR_THIS_ARM_UNTIL_STOP_V2' END)
     AND (revoke_run AND can_revoke OR NOT revoke_run AND can_approve)
     AND issued BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp()
     AND deadline>clock_timestamp()) IS NOT TRUE THEN RETURN NULL; END IF;
 digest:=encode(sha256(convert_to(p_decision,'UTF8')),'hex');
 INSERT INTO private.strata_direct_rounding_review_audit(account_id,scope_generation,review_record_digest,review_bytes)
   VALUES(p_account,generation,digest,p_decision);
 IF prior.state='APPROVED' THEN
   UPDATE private.strata_direct_rounding_authority SET state='REVOKED',revoked_at=clock_timestamp()
    WHERE account_id=p_account AND scope_generation=prior.scope_generation AND state='APPROVED' AND revoked_at IS NULL;
   IF NOT FOUND THEN RAISE EXCEPTION 'direct_run_generation_changed'; END IF;
 END IF;
 INSERT INTO private.strata_direct_rounding_authority(account_id,owner_user_id,scope_generation,
   documentation_policy_digest,execution_fingerprint,verification_fingerprint,state,review_record_digest,
   reviewed_by_user_id,issued_at,expires_at,review_provenance,revoked_at,run_binding)
 VALUES(p_account,p_subject,generation,p_binding->>'documentationPolicyDigest',
   evidence->>'executionFingerprint',evidence->>'verificationFingerprint',
   CASE WHEN revoke_run THEN 'REVOKED' ELSE 'APPROVED' END,digest,p_subject,issued,
   CASE WHEN revoke_run THEN issued ELSE 'infinity'::timestamptz END,decision->>'provenance',
   CASE WHEN revoke_run THEN issued END,binding);
 SELECT jsonb_build_object('accountId',account_id,'generation',scope_generation,'reviewDigest',review_record_digest,
   'provenance',review_provenance,'requestId',run_binding->>'requestId') INTO STRICT result
 FROM private.strata_direct_rounding_authority WHERE account_id=p_account AND owner_user_id=p_subject
   AND scope_generation=generation AND review_record_digest=digest AND run_binding=binding
   AND issued_at=issued AND deadline>clock_timestamp()
   AND ((revoke_run AND state='REVOKED' AND revoked_at=issued) OR
        (NOT revoke_run AND state='APPROVED' AND revoked_at IS NULL AND expires_at='infinity'::timestamptz));
 RETURN result;
EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN NULL;
END
$run$;
REVOKE ALL ON FUNCTION private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text) FROM PUBLIC,anon,authenticated;
ALTER FUNCTION private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text) OWNER TO strata_direct_review_writer;
REVOKE CREATE ON SCHEMA private FROM strata_direct_review_writer;
SET LOCAL ROLE strata_direct_review_writer;
REVOKE EXECUTE ON FUNCTION private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text) FROM strata_direct_review_service;
GRANT EXECUTE ON FUNCTION private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text) TO strata_direct_review_service;
RESET ROLE;
DO $cleanup$
BEGIN
 IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) THEN
   REVOKE strata_direct_review_writer FROM postgres;
 END IF;
END $cleanup$;
COMMIT;
