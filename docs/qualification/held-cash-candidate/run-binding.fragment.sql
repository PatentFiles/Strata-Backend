-- Candidate body of private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text).
-- Review source only. No DDL or privileges. Keep the original function owner,
-- signature, SECURITY DEFINER, search_path=pg_catalog, row_security=on and
-- approved service-only execute ACL. The reviewed predecessor prosrc is
-- aefcc9cc91ff4ba059b781fa16fcfce35ccdef88cbe61bfbc13e537bf2f03bd1.
-- A deployment must independently verify restricted read/lock permissions
-- and RLS visibility for the new joins, both preflight digests and all guard
-- signatures. Until that is qualified, the running gate remains unchanged.
-- Never give the API or the private HTTP login direct financial table grants.

DECLARE
 legacy jsonb; evidence jsonb; binding jsonb; prior private.strata_direct_rounding_authority%ROWTYPE;
 attempt record; decision jsonb; preview text; digest text; issued timestamptz; issued_ms bigint;
 deadline timestamptz; generation bigint; revoke_run boolean; can_approve boolean; can_revoke boolean;
 result jsonb; pair record; routing jsonb;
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
 -- Derive credential incarnations separately from the ARM row. A changed
 -- stake, closed ARM or expired READY may still need a revocation, never
 -- an approval. The V1 gate independently checks the signed custody binding.
 SELECT e.id AS eid,v.id AS vid,e.verified_at AS eat,v.verified_at AS vat
 INTO STRICT pair FROM public.v13_production_account a
 JOIN private.kalshi_connection_credentials e ON e.owner_user_id=a.owner_user_id
   AND e.financial_account_id=a.kalshi_connection_id AND e.role='restricted_execution' AND e.revoked_at IS NULL
 JOIN private.kalshi_connection_credentials v ON v.owner_user_id=a.owner_user_id
   AND v.financial_account_id=a.kalshi_connection_id AND v.role='verification' AND v.revoked_at IS NULL
 WHERE a.id=p_account AND a.owner_user_id=p_subject AND a.commissioned
   AND a.subaccount=1 AND a.exchange_index=2 AND a.kalshi_connection_id::text=evidence->>'connection'
   AND e.id<>v.id AND e.key_fingerprint<>v.key_fingerprint AND e.key_fingerprint=a.key_fingerprint
   AND e.key_fingerprint=evidence->>'executionFingerprint' AND v.key_fingerprint=evidence->>'verificationFingerprint'
   AND e.provider_connection_id::text=evidence->>'provider' AND v.provider_connection_id=e.provider_connection_id
   AND e.verification_reason='credential_verified' AND v.verification_reason='credential_verified'
   AND e.verified_at<=clock_timestamp() AND v.verified_at<=clock_timestamp()
   AND extract(epoch FROM e.verified_at)= (evidence->>'executionVerifiedAt')::numeric
   AND extract(epoch FROM v.verified_at)= (evidence->>'verificationVerifiedAt')::numeric
   AND (SELECT count(*) FROM private.kalshi_connection_credentials k
        WHERE k.owner_user_id=a.owner_user_id AND k.financial_account_id=a.kalshi_connection_id
          AND k.role IN ('restricted_execution','verification') AND k.revoked_at IS NULL)=2;

 routing:=jsonb_build_object(
   'rules',encode(sha256(convert_to('DIRECT_OWNER_RUN_V2:1:2:CHAMPION:NATIVE_ZERO:'||
     (p_binding->>'documentationPolicyDigest'),'UTF8')),'hex'),
   'connection',evidence->>'connection','provider',evidence->>'provider',
   'executionId',pair.eid,'verificationId',pair.vid,
   'executionAt',extract(epoch FROM pair.eat)::text,'verificationAt',extract(epoch FROM pair.vat)::text);
 SELECT * INTO prior FROM private.strata_direct_rounding_authority
   WHERE account_id=p_account ORDER BY scope_generation DESC LIMIT 1;
 generation:=coalesce(prior.scope_generation,0)+1;
 IF generation-1 IS DISTINCT FROM (evidence->>'previousGeneration')::bigint
    OR prior.review_record_digest IS DISTINCT FROM evidence->>'previousDigest'
    OR (prior.scope_generation IS NOT NULL AND (prior.review_provenance IS NULL
        OR prior.owner_user_id IS DISTINCT FROM p_subject OR prior.reviewed_by_user_id IS DISTINCT FROM p_subject))
 THEN RETURN NULL; END IF;

 -- Confirmations hold the account lock from the original gate, then bind
 -- the ARM, saved stake, and approved policy until the caller commits.
 -- The caller always obtains a read-only preview before confirmation.
 IF p_decision IS NOT NULL THEN
   PERFORM 1 FROM public.v13_production_account a
    JOIN private.strata_owner_arm_attempt r ON r.owner_user_id=a.owner_user_id
      AND r.execution_account_id=a.id AND r.control_epoch=a.owner_control_epoch
    JOIN public.strata_configured_stake st ON st.execution_account_id=a.id
    JOIN public.v13_live_money_policy pol ON pol.id=a.policy_id AND pol.execution_account_id=a.id
    WHERE a.id=p_account AND a.owner_user_id=p_subject AND r.state='READY'
      AND r.release_commit_sha=p_binding->>'issuerRevision'
    FOR SHARE OF r,st,pol;
 END IF;

 can_approve:=false;
 can_revoke:=false;
 -- A failed or ambiguous lookup must never supply an approvable binding.
 -- Read all monetary fields from the same snapshot. Class receipts are
 -- immutable and their revocation serializes on this same account lock.
 BEGIN
  SELECT r.request_id,r.control_epoch,r.release_commit_sha,r.expires_at,r.final_fee_digest,
   r.final_policy_hash,r.final_stake_cents,a.policy_id,
   CASE
    WHEN r.final_stake_cents=1500
     AND st.risk_preset_id IS DISTINCT FROM 'strata-cash-all-in-no-loss-v1'
     AND ((pol.entry_limit_source='SIGNAL_REFERENCE_OFFER'
        AND pol.max_entry_stake_cents BETWEEN 1 AND 1500
        AND pol.max_entry_all_in_cents BETWEEN 1 AND 1500 AND pol.capital_limit_cents BETWEEN 1 AND 4500)
       OR (pol.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
        AND pol.max_entry_stake_cents=1500 AND pol.max_entry_all_in_cents=1500 AND pol.capital_limit_cents=4500
        AND st.risk_preset_id='strata-fixed-15-no-loss-cap-v1' AND st.risk_capital_cents=4500
        AND st.risk_preset_revision=1 AND cr.policy_id=pol.id AND NOT (cr.evidence?'stakeRevision')))
    THEN '{}'::jsonb
    WHEN pol.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
     AND pol.strategy_parameter_set_id='v13-champion-2-c52-confirm53'
     AND pol.strategy_parameter_hash='314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'
     AND pol.version>=2 AND pol.strategy_version='V1.3' AND pol.entry_policy_version='v13-first-qualifying-cross-v2'
     AND pol.champion_selected_by=p_subject::text AND pol.entry_time_in_force='IOC'
     AND pol.max_open_positions=1 AND pol.require_full_depth
     AND pol.max_entry_stake_cents BETWEEN 500 AND 2500000
     AND pol.max_entry_stake_cents=st.configured_stake_cents AND pol.max_entry_all_in_cents=st.configured_stake_cents
     AND pol.capital_limit_cents=st.configured_stake_cents AND st.risk_capital_cents=st.configured_stake_cents
     AND pol.max_daily_loss_cents=pol.capital_limit_cents AND pol.max_total_loss_cents=pol.capital_limit_cents
     AND st.risk_preset_id='strata-cash-all-in-no-loss-v1' AND st.risk_preset_revision=1
     AND st.revision BETWEEN 2 AND 2147483647
     AND pol.fee_policy_version='owner_attested_historical_terms_v1'
     AND pol.fee_source_url='strata-durable-owner-fee://'||(cr.evidence->>'successorModel')
     AND cr.evidence->>'sessionDigest' ~ '^[a-f0-9]{64}$'
     AND cr.evidence->>'previewDigest' ~ '^[a-f0-9]{64}$'
     AND cr.evidence->>'cashDigest' ~ '^[a-f0-9]{64}$'
     AND cr.evidence @> jsonb_build_object(
       'stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1',
       'policyConfirmation','I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
       'modelConsent','BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
       'entryCents',st.configured_stake_cents,'allInCents',st.configured_stake_cents,
       'capitalCents',st.risk_capital_cents,'presetId',st.risk_preset_id,'selectedPresetId',st.risk_preset_id,
       'allocationPercent',100,'presetRevision',st.risk_preset_revision,'stakeRevision',st.revision,
       'marketFeeCheckRequired',true,'genuineSourceVerified',false,'sourceCaptureId',NULL)
    THEN jsonb_build_object('entryCents',st.configured_stake_cents,'capitalCents',st.risk_capital_cents,
      'presetId',st.risk_preset_id,'presetRevision',st.risk_preset_revision,'stakeRevision',st.revision)
    ELSE NULL
   END AS terms
  INTO STRICT attempt
  FROM public.v13_production_account a
  JOIN private.strata_owner_arm_attempt r ON r.execution_account_id=a.id AND r.owner_user_id=a.owner_user_id
    AND r.control_epoch=a.owner_control_epoch AND r.release_commit_sha=p_binding->>'issuerRevision'
    AND r.final_key_fingerprint=a.key_fingerprint AND r.final_fee_digest=a.fee_artifact_digest
  JOIN public.v13_live_money_policy pol ON pol.id=a.policy_id AND pol.execution_account_id=a.id
    AND pol.state='APPROVED' AND pol.policy_hash=r.final_policy_hash AND pol.approved_at<=r.created_at
    AND pol.created_by=p_subject::text AND pol.approved_by=p_subject::text
    AND pol.max_quote_age_ms BETWEEN 1 AND 5000 AND pol.max_fee_evidence_age_ms BETWEEN 1 AND 5000
  JOIN public.strata_configured_stake st ON st.execution_account_id=a.id AND st.configured_stake_cents=r.final_stake_cents
  LEFT JOIN private.strata_class_review_v2 cr ON cr.account_id=a.id AND cr.owner_id=a.owner_user_id
    AND cr.policy_id=pol.id AND cr.policy_hash=pol.policy_hash AND cr.predecessor=pol.supersedes_policy_id
    AND cr.confirmed_at=pol.approved_at AND cr.release_sha=r.release_commit_sha
    AND cr.policy_id='class-v2-'||cr.release_sha||'-'||cr.decision
    AND cr.decision=encode(sha256(convert_to(cr.evidence::text,'UTF8')),'hex')
    AND EXISTS(SELECT FROM private.strata_current_class_v2 live
        WHERE live.policy_id=cr.policy_id AND live.decision=cr.decision)
    AND cr.evidence @> routing
    AND cr.evidence @> jsonb_build_object('owner',p_subject,'account',a.id,'sha',r.release_commit_sha,
       'previous',pol.supersedes_policy_id,'hash',cr.previous_hash,
       'version',pol.entry_limit_source,'champion',pol.strategy_parameter_set_id,'parameters',pol.strategy_parameter_hash,
       'action','approve','aal','aal2','confirmation','APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',
       'execution',legacy->'evidence'->>'executionFingerprint','verification',legacy->'evidence'->>'verificationFingerprint',
       'documentation',p_binding->>'documentationPolicyDigest','diagnostic',p_binding#>>'{diagnostic,receiptDigest}',
       'hold','HOLD_TO_SETTLEMENT_V1','feeDigest',r.final_fee_digest,'feeVersion',pol.fee_policy_version,
       'formula',pol.fee_formula_version,'quoteMs',pol.max_quote_age_ms,'feeMs',pol.max_fee_evidence_age_ms,
       'scoutMicros',520000,'confirmMicros',530000,'brtiMs',3000)
  WHERE a.id=p_account AND a.owner_user_id=p_subject AND a.execution_enabled AND NOT a.kill_switch
    AND a.blocked_reason IS NULL AND r.state='READY' AND r.expires_at>clock_timestamp()
    AND a.owner_held_policy::jsonb=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',p_subject,
        'accountId',a.id,'policyId',pol.id,'policyHash',pol.policy_hash)
    AND NOT EXISTS (SELECT FROM private.strata_direct_rounding_authority g
       WHERE g.account_id=p_account AND g.run_binding->>'requestId'=r.request_id::text);
  IF attempt.terms IS NOT NULL THEN
   binding:=routing||jsonb_build_object('kind','DIRECT_OWNER_RUN_V2','requestId',attempt.request_id,
      'epoch',attempt.control_epoch::text,'releaseSha',attempt.release_commit_sha,
      'policyId',attempt.policy_id,'policyHash',attempt.final_policy_hash,
      'feeDigest',attempt.final_fee_digest,'stakeCents',attempt.final_stake_cents)||attempt.terms;
   can_approve:=true;
  END IF;
 EXCEPTION WHEN no_data_found THEN
  can_approve:=false;
 END;

 -- A stale or closed request is never revived. An authenticated revocation
 -- uses only the immutable prior binding, even if the wallet changed. No
 -- new policy, stake, request, epoch, release or credential is substituted.
 IF NOT can_approve AND (prior.state='APPROVED' AND prior.review_provenance='OWNER_APPROVED'
   AND prior.reviewed_by_user_id=p_subject AND prior.owner_user_id=p_subject
   AND prior.account_id=p_account AND prior.revoked_at IS NULL AND prior.expires_at='infinity'::timestamptz
   AND prior.execution_fingerprint=evidence->>'executionFingerprint'
   AND prior.verification_fingerprint=evidence->>'verificationFingerprint'
   AND prior.documentation_policy_digest=p_binding->>'documentationPolicyDigest'
   AND prior.run_binding->>'kind'='DIRECT_OWNER_RUN_V2'
   AND prior.run_binding->>'releaseSha'=p_binding->>'issuerRevision'
   AND prior.run_binding @> routing) IS TRUE THEN
  binding:=prior.run_binding;
  can_revoke:=true;
 END IF;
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
END;
