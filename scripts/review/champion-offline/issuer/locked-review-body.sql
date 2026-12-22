-- Restricted pre-issue scope only. No callable function, install or grants here.
-- Parameters of the reference contract, plus server p_custody uuid and
-- p_expected text (null at preview). Neither outcome confers permission.
-- Keep these locks on the SAME client and in the SAME owner transaction.
DECLARE a RECORD;
DECLARE locked record;
DECLARE digest text;
DECLARE checked_at timestamptz;
DECLARE cutoff timestamptz;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed'
    OR current_setting('session_replication_role')<>'origin'
    OR p_owner IS NULL OR p_request IS NULL OR p_custody IS NULL
    OR (p_expected IS NOT NULL AND p_expected !~ '^[a-f0-9]{64}$')
    OR SESSION_USER <> 'strata_direct_flex_run_service'
    OR CURRENT_USER <> 'strata_champion_flex_run_issuer'
    OR p_session IS NULL OR p_session !~ '^[a-f0-9]{64}$'
    OR p_release IS NULL OR p_release !~ '^[a-f0-9]{40}$'
    OR p_binding->>'issuerRevision' IS DISTINCT FROM p_release
    OR p_binding->>'mode' IS DISTINCT FROM 'OWNER_ONLY'
    OR p_expiry IS NULL OR p_expiry <= extract(epoch from clock_timestamp())*1000 THEN RETURN NULL; END IF;

 -- Transaction-local authorization scope; always overwritten by this gate.
 -- Restricted service has no table access or membership in the definer.
 PERFORM set_config('strata.flex_issuer_owner',p_owner::text,true);
 PERFORM set_config('strata.flex_issuer_request',p_request::text,true);
 PERFORM set_config('strata.flex_issuer_account','',true);

 -- Account-first lock before checking mutable preparation, cash, fee or lease.
 SELECT acct.id,acct.owner_control_epoch,acct.policy_id,acct.fee_artifact_digest,
        acct.evidence_digest,acct.key_fingerprint
  INTO a
 FROM public.v13_production_account acct
 WHERE acct.owner_user_id=p_owner AND acct.subaccount=1 AND acct.exchange_index=2
   AND acct.commissioned AND acct.cash_precision_verified AND acct.execution_enabled
   AND NOT acct.kill_switch AND acct.blocked_reason IS NULL AND acct.reserved_micros=0
   AND acct.evidence_digest ~ '^[a-f0-9]{64}$'
   AND acct.reconciled_at<=clock_timestamp() AND acct.reconciled_at>clock_timestamp()-interval '5 seconds'
   AND EXISTS(SELECT 1 FROM private.strata_owner_arm_attempt ra
       WHERE ra.request_id=p_request AND ra.owner_user_id=p_owner AND ra.execution_account_id=acct.id)
 FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM set_config('strata.flex_issuer_account',a.id,true);

 BEGIN
 SELECT r.request_id,acct.id AS account_id,r.control_epoch,r.final_key_fingerprint,
        p.id AS policy_id,p.policy_hash,t.nonce AS saved_id,t.decision_digest,
        st.challenge_digest,s.revision,t.stake_cents,m.model_id,m.official_source_digest,
        acct.evidence_digest,acct.reconciled_at,cust.id AS custody_id,
        cust.valid_until,r.expires_at,w.fencing_token AS released_token
 INTO STRICT locked
 FROM public.v13_production_account acct
 JOIN public.v13_live_money_policy p ON p.id=acct.policy_id AND p.execution_account_id=acct.id
 JOIN public.strata_configured_stake s ON s.execution_account_id=acct.id
 JOIN private.strata_owner_arm_attempt r ON r.execution_account_id=acct.id AND r.owner_user_id=acct.owner_user_id
 JOIN private.strata_champion_flex_ready_v3 b ON b.request_id=r.request_id
 JOIN private.strata_champion_flex_transition_v3 t ON t.nonce=b.saved_receipt_id
 JOIN private.strata_champion_flex_staged_receipt_v3 st ON st.nonce=t.nonce
 JOIN private.strata_durable_owner_fee_model m ON m.model_id=t.next_fee_model_id
 JOIN private.strata_durable_owner_fee_state f ON f.model_id=m.model_id
 JOIN private.strata_durable_owner_fee_state prior ON prior.model_id=t.prior_fee_model_id
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=acct.id AND w.owner_user_id=acct.owner_user_id
 JOIN private.strata_direct_review_custody_v1 cust ON cust.account_id=acct.id AND cust.owner_user_id=acct.owner_user_id
 WHERE acct.id=a.id AND acct.owner_user_id=p_owner
   AND r.request_id=p_request AND r.state='READY' AND r.release_commit_sha=p_release
   AND r.control_epoch=a.owner_control_epoch AND r.final_policy_hash=p.policy_hash
   AND r.final_fee_digest=a.fee_artifact_digest AND r.final_key_fingerprint=a.key_fingerprint
   AND b.account_id=a.id AND b.owner_id=p_owner AND b.control_epoch=r.control_epoch AND b.release_sha=p_release
   AND b.owner_session_digest=p_session AND b.execution_authority IS FALSE AND b.policy_hash=p.policy_hash
   AND b.fee_digest=r.final_fee_digest AND b.fee_model_id=m.model_id
   AND b.stake_cents=r.final_stake_cents AND b.stake_cents=t.stake_cents AND b.stake_revision=s.revision
   AND t.owner_id=p_owner AND t.account_id=a.id AND t.release_sha=p_release AND t.execution_authority IS FALSE
   AND t.next_policy_id=p.id AND t.next_policy_hash=p.policy_hash AND s.revision=t.prior_stake_revision+1
   AND st.execution_authority IS FALSE AND st.owner_user_id=p_owner AND st.execution_account_id=a.id
   AND st.release_sha=p_release AND st.stake_cents=t.stake_cents AND st.configured_stake_revision=t.prior_stake_revision
   AND st.owner_session_digest=t.owner_session_digest AND st.fee_artifact_digest=t.fee_digest
   AND t.transition_xid IS DISTINCT FROM pg_current_xact_id_if_assigned()
   AND p.id LIKE 'class-flex-v3-'||p_release||'-%'
   AND p.state='APPROVED' AND p.entry_limit_source='DIRECT_CHAMPION_FLEX_ALL_IN_V1' AND p.require_full_depth
   AND p.max_open_positions=1 AND p.max_entry_stake_cents=t.stake_cents AND p.max_entry_all_in_cents=t.stake_cents
   AND s.configured_stake_cents=t.stake_cents
   AND acct.owner_held_policy=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',p_owner,
        'accountId',a.id,'policyId',p.id,'policyHash',p.policy_hash)
   AND p.fee_source_url='strata-durable-owner-fee://'||m.model_id::text
   AND m.owner_user_id=p_owner AND m.execution_account_id=a.id AND m.approved_policy_hash=p.policy_hash
   AND m.official_source_digest=t.fee_digest AND m.official_source_digest=a.fee_artifact_digest
   AND m.policy_version=p.fee_policy_version AND m.formula_version=p.fee_formula_version
   AND m.source_kind='OWNER_ATTESTED_HISTORICAL_BASELINE'
   AND NOT f.entry_revoked AND NOT f.known_publication_change AND f.monitor_state<>'changed' AND prior.entry_revoked
   AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
   AND cust.service_binding=p_binding AND cust.revoked_at IS NULL AND cust.valid_until>clock_timestamp()
   AND acct.evidence_digest=a.evidence_digest AND acct.reconciled_at<=clock_timestamp()
   AND acct.reconciled_at>clock_timestamp()-interval '5 seconds' AND r.expires_at>clock_timestamp()
   AND p_expiry > extract(epoch from clock_timestamp())*1000
   AND st.custody_id=p_custody AND cust.id=p_custody
   AND st.owner_session_digest=p_session AND t.owner_session_digest=p_session
   AND st.control_epoch=t.control_epoch AND t.control_epoch+1=r.control_epoch
   AND st.transition_xid=t.transition_xid
   AND st.previous_policy_id=t.prior_policy_id AND st.previous_policy_hash=t.prior_policy_hash
   AND t.next_policy_id='class-flex-v3-'||p_release||'-'||t.decision_digest
   AND st.accepted_at<=t.confirmed_at AND t.confirmed_at<=r.created_at AND r.created_at<=clock_timestamp()
   AND p.created_by=p_owner::text AND p.approved_by=p_owner::text AND p.champion_selected_by=p_owner::text
   AND p.strategy_parameter_set_id='v13-champion-2-c52-confirm53'
   AND p.strategy_parameter_hash='314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'
   AND p.entry_policy_version='v13-first-qualifying-cross-v2' AND p.entry_time_in_force='IOC'
   AND p.capital_limit_cents=4500 AND t.stake_cents BETWEEN 500 AND p.capital_limit_cents
   AND p.max_quote_age_ms BETWEEN 1 AND 5000 AND p.max_fee_evidence_age_ms BETWEEN 1 AND 5000
   AND p.fee_formula_version='standard-quadratic-0.07-v1'
   AND NOT m.genuine_source_verified AND m.source_capture_id IS NULL
   AND m.confirmation='I_APPROVE_OWNER_ATTESTED_HISTORICAL_FEE_TERMS_V1'
   AND m.policy_version='owner_attested_historical_terms_v1'
   AND m.approved_at<=r.created_at AND m.release_commit_sha=p_release
   AND EXISTS (SELECT FROM private.strata_durable_historical_baseline h
     WHERE h.baseline_id=m.historical_baseline_id AND h.source_kind=m.source_kind
       AND h.formula_version=m.formula_version AND m.effective_date=h.effective_date AND h.effective_date='2026-07-07'
       AND h.content_sha256=m.official_source_digest AND encode(sha256(h.original_bytes),'hex')=h.content_sha256
       AND h.content_sha256='c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601'
       AND (h.baseline_id='repository-july-07-2026-c326a69f-v1' OR
         (h.baseline_id='platform-upload-'||h.content_sha256 AND EXISTS(
           SELECT FROM private.strata_platform_uploaded_fee_schedule u WHERE u.baseline_id=h.baseline_id
           AND u.supported_terms_id='kalshi-july-07-2026-eea4ebde-v1'
           AND u.upload_id=(SELECT max(upload_id) FROM private.strata_platform_uploaded_fee_schedule)
           AND NOT EXISTS(SELECT FROM private.strata_platform_fee_withdrawal v WHERE v.upload_id=u.upload_id)))))
   AND w.credential_fingerprint=a.key_fingerprint AND w.fencing_token BETWEEN 0 AND 9007199254740990
   AND NOT EXISTS(SELECT FROM private.strata_champion_flex_active_run_v3 g WHERE g.request_id=r.request_id)
 FOR SHARE OF p,s,r,b,t,st,m,f,prior,w,cust;
 EXCEPTION WHEN NO_DATA_FOUND OR TOO_MANY_ROWS THEN RETURN NULL;
 END;
 -- Time predicates in WHERE can be evaluated before waiting for row locks.
 -- Reject an expired input again after the last wait. Never retimestamp it.
 checked_at:=clock_timestamp();
 IF locked.reconciled_at IS NULL OR locked.valid_until IS NULL OR locked.expires_at IS NULL
    OR NOT isfinite(locked.reconciled_at) OR NOT isfinite(locked.expires_at) OR NOT isfinite(locked.valid_until)
    OR locked.reconciled_at>checked_at THEN RETURN NULL; END IF;
 cutoff:=least(locked.expires_at,locked.valid_until,to_timestamp(p_expiry::numeric/1000),
               locked.reconciled_at+interval '5 seconds');
 IF cutoff<=checked_at THEN RETURN NULL; END IF;
 digest:=encode(sha256(convert_to(jsonb_build_array('CHAMPION_FLEX_REVIEW_SCOPE_V1',p_owner,p_request,
    p_session,p_expiry,p_release,p_binding,p_custody,locked.account_id,locked.control_epoch,
    locked.final_key_fingerprint,locked.policy_id,locked.policy_hash,locked.saved_id,
    locked.decision_digest,locked.challenge_digest,locked.revision,locked.stake_cents,
    locked.model_id,locked.official_source_digest,locked.evidence_digest,
    extract(epoch FROM locked.reconciled_at),locked.released_token,extract(epoch FROM cutoff),
    extract(epoch FROM locked.valid_until),extract(epoch FROM locked.expires_at))::text,'UTF8')),'hex');
 IF digest IS NULL OR (p_expected IS NOT NULL AND p_expected IS DISTINCT FROM digest)
    OR cutoff<=clock_timestamp() THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('requestId',p_request,'previewDigest',digest,
    'revision',locked.revision,'cents',locked.stake_cents,
    'expiresMs',floor(extract(epoch FROM cutoff)*1000)::bigint,
    'permissionRecorded',false,'executionAuthority',false);
END;
