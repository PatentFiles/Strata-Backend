-- Body for the private direction comparison, version 1. Review source only.
-- Signature (p_custody uuid,p_binding jsonb,p_subject uuid,p_account text,
--            p_session text,p_review text). No DDL, privilege or authority.
-- Requires an independently approved catalog, restricted owner, pg_catalog
-- search_path, row_security on and a read-only, READ COMMITTED transaction.
DECLARE
  v jsonb;
  e jsonb;
  terms jsonb;
  conditions jsonb;
  cutoff bigint;
BEGIN
  IF (session_user='strata_direct_review_service' AND current_user='strata_direct_review_writer'
    AND current_setting('transaction_read_only')='on' AND current_setting('transaction_isolation')='read committed'
    AND current_setting('row_security')='on' AND current_setting('session_replication_role')='origin'
    AND current_setting('search_path')='pg_catalog' AND p_binding->>'mode'='OWNER_ONLY'
    AND p_binding->>'issuerRevision' ~ '^[a-f0-9]{40}$' AND p_binding->>'issuerSourceDigest' ~ '^[a-f0-9]{64}$'
    AND p_subject IS NOT NULL AND p_account IS NOT NULL AND p_custody IS NOT NULL
    AND p_session ~ '^[a-f0-9]{64}$' AND p_review ~ '^[a-f0-9]{64}$') IS NOT TRUE
    THEN RETURN NULL; END IF;
  -- V1 authenticates both current credential incarnations, exact custody and
  -- the retained diagnostic. NULL is the only permitted decision.
  v:=private.strata_direct_review_gate_v1(p_custody,p_binding,p_subject,p_account,NULL);
  e:=v->'evidence';
  IF (e->>'kind'='DIRECT_ACCOUNT_OWNER_PREVIEW_V1' AND e->'serviceBinding'=p_binding
      AND e->>'owner'=p_subject::text AND e->>'accountId'=p_account
      AND e->>'custodyId'=p_custody::text AND e->>'executionFingerprint'<>e->>'verificationFingerprint'
      AND e->>'executionFingerprint' ~ '^[a-f0-9]{64}$' AND e->>'verificationFingerprint' ~ '^[a-f0-9]{64}$'
      AND e->>'subaccount'='1' AND e->>'exchangeIndex'='2'
      AND (v->>'ms')::bigint < (e->>'previewUntilMs')::bigint
      AND (v->>'ms')::bigint < (e->>'evidenceValidUntilMs')::bigint) IS NOT TRUE THEN RETURN NULL; END IF;
  cutoff:=least((e->>'previewUntilMs')::bigint,(e->>'evidenceValidUntilMs')::bigint,(v->>'ms')::bigint+5000);
WITH latest AS MATERIALIZED (
  SELECT c.execution_account_id,c.owner_user_id,c.mode,c.direction_revision,c.review_id,
         c.evidence_digest,c.execution_authority,c.confirmed_at
    FROM private.strata_champion_direction_choice c
   WHERE c.owner_user_id=p_subject::uuid AND c.execution_account_id=p_account
   ORDER BY c.direction_revision DESC LIMIT 1
)
SELECT jsonb_build_object(
  'kind','STOPPED_CHAMPION_DIRECTION_INPUT_V1','executionAuthority','NONE',
  'owner',a.owner_user_id,'account',a.id,'release',cr.release_sha,'epoch',a.owner_control_epoch::text,
  'credential',a.key_fingerprint,'selectionRevision',r.scoped_review#>'{preview,terms,selectionRevision}',
  'policyId',p.id,'predecessor',p.policy_hash,'classDecision',cr.decision,
  'stakeRevision',s.revision,'allInCents',s.configured_stake_cents,
  'mode','CHAMPION_'||c.mode||'_OWNER_V1','directionRevision',c.direction_revision,
  'reviewId',c.review_id,'confirmation',c.evidence_digest
), jsonb_build_object(
  'heldRelease',cr.release_sha,'owner',a.owner_user_id,
  'released',w0.state='released' AND NOT w0.arm_requested AND NOT w0.account_kill,
  'flat',EXISTS(SELECT FROM private.strata_maintenance_flat_v1 z WHERE z.account_id=a.id),
  'reviewRevoked',live.decision IS DISTINCT FROM cr.decision,
  'activeRun',EXISTS(SELECT FROM private.strata_owner_arm_attempt t WHERE t.execution_account_id=a.id
    AND (t.control_epoch>a.owner_control_epoch OR (t.control_epoch=a.owner_control_epoch
         AND t.state IN ('PREPARING','READY','STARTING','STARTED')))),
  'validBefore',least(cutoff,floor(extract(epoch FROM r.expires_at)*1000)::bigint))
 INTO STRICT terms, conditions
FROM latest c
JOIN private.strata_champion_direction_review r
  USING (execution_account_id,owner_user_id,mode,direction_revision,review_id)
JOIN public.v13_production_account a
  ON a.id=c.execution_account_id AND a.owner_user_id=c.owner_user_id
 AND a.subaccount=1 AND a.exchange_index=2 AND a.commissioned AND a.blocked_reason IS NULL
 AND a.key_fingerprint=(e->>'executionFingerprint') AND a.owner_control_epoch>0
JOIN private.kalshi_account_worker_lease w0 ON w0.execution_account_id=a.id
  AND w0.owner_user_id=p_subject AND w0.credential_fingerprint=a.key_fingerprint
JOIN public.v13_live_money_policy p
  ON p.id=a.policy_id AND p.execution_account_id=a.id AND p.state='APPROVED'
 AND p.approved_by=a.owner_user_id::text AND p.created_by=p.approved_by
 AND p.strategy_parameter_set_id='v13-champion-2-c52-confirm53'
 AND p.strategy_parameter_hash='314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'
 AND p.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
 AND p.max_open_positions=1 AND p.require_full_depth AND p.entry_time_in_force='IOC'
 AND p.max_quote_age_ms BETWEEN 1 AND 5000 AND p.max_fee_evidence_age_ms BETWEEN 1 AND 5000
JOIN public.strata_configured_stake s
  ON s.execution_account_id=a.id AND s.risk_preset_id='strata-cash-all-in-no-loss-v1'
 AND s.risk_preset_revision=1 AND s.configured_stake_cents BETWEEN 500 AND 2500000 AND s.revision>=2
 AND s.configured_stake_cents=s.risk_capital_cents AND p.max_entry_stake_cents=s.configured_stake_cents
 AND p.max_entry_all_in_cents=s.configured_stake_cents AND p.capital_limit_cents=s.configured_stake_cents
 AND p.max_daily_loss_cents=s.configured_stake_cents AND p.max_total_loss_cents=s.configured_stake_cents
JOIN private.strata_class_review_v2 cr
  ON cr.owner_id=a.owner_user_id AND cr.account_id=a.id AND cr.policy_id=p.id
 AND cr.release_sha=(p_binding->>'issuerRevision') AND cr.policy_hash=p.policy_hash AND cr.confirmed_at=p.approved_at
 AND cr.predecessor=p.supersedes_policy_id AND cr.policy_id='class-v2-'||cr.release_sha||'-'||cr.decision
 AND cr.decision=encode(sha256(convert_to(cr.evidence::text,'UTF8')),'hex')
 AND cr.evidence @> jsonb_build_object('account',a.id,'owner',a.owner_user_id,'sha',cr.release_sha,
   'execution',a.key_fingerprint,'aal','aal2','action','approve',
   'hold','HOLD_TO_SETTLEMENT_V1','stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1',
   'policyConfirmation','I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
   'entryCents',s.configured_stake_cents,'allInCents',s.configured_stake_cents,
   'capitalCents',s.configured_stake_cents,'stakeRevision',s.revision)
JOIN private.strata_current_class_v2 live ON live.policy_id=p.id AND live.decision=cr.decision
WHERE c.execution_authority IS FALSE AND c.confirmed_at>=r.created_at AND c.confirmed_at<r.expires_at
  AND c.confirmed_at<=clock_timestamp() AND r.scoped_review @> jsonb_build_object(
    'executionAuthority','NONE','binding',c.review_id,
    'preview',jsonb_build_object('executionAuthority','NONE','terms',jsonb_build_object(
    'next','CHAMPION_'||c.mode||'_OWNER_V1','revision',c.direction_revision,
    'selectedOn',cr.release_sha,'classDecision',cr.decision,'predecessor',p.policy_hash,
    'parameterHash',p.strategy_parameter_hash,'stakeCents',s.configured_stake_cents,
    'stakeRevision',s.revision,'allInCents',s.configured_stake_cents,'capitalCents',s.configured_stake_cents,
    'scoutTicks',5200,'confirmTicks',5300,'hold','HOLD_TO_SETTLEMENT_V1',
    'mapping',CASE c.mode WHEN 'ORIGINAL' THEN 'UP → YES, DOWN → NO'
                        WHEN 'REVERSED' THEN 'UP → NO, DOWN → YES' END)))
  AND c.review_id=p_review AND r.session_digest=p_session
  AND clock_timestamp()<r.expires_at
  AND c.confirmed_at >= to_timestamp((e->>'configuredAt')::double precision)
  AND (a.execution_enabled AND NOT a.kill_switch OR NOT a.execution_enabled AND a.kill_switch)
  AND a.cash_precision_verified AND a.reserved_micros=0 AND a.cash_micros>=s.configured_stake_cents::bigint*10000
  AND a.owner_held_policy::jsonb=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',a.owner_user_id,
    'accountId',a.id,'policyId',a.policy_id,'policyHash',p.policy_hash)
  AND cr.evidence @> jsonb_build_object('custody',p_custody,'source',p_binding->>'issuerSourceDigest',
    'verification',e->>'verificationFingerprint','confirmation','APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',
    'modelConsent','BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
    'feeVersion',p.fee_policy_version,'formula',p.fee_formula_version,
    'quoteMs',p.max_quote_age_ms,'feeMs',p.max_fee_evidence_age_ms,'scoutMicros',520000,'confirmMicros',530000,
    'brtiMs',3000,'marketFeeCheckRequired',true,'genuineSourceVerified',false,'sourceCaptureId',NULL)
  AND p.fee_policy_version='owner_attested_historical_terms_v1'
  AND p.fee_source_url='strata-durable-owner-fee://'||(cr.evidence->>'successorModel')
  AND EXISTS(SELECT FROM private.strata_direct_review_custody_v1 k
    WHERE k.id=p_custody AND k.owner_user_id=p_subject AND k.account_id=p_account
     AND k.service_binding=p_binding AND k.configured_at<=cr.confirmed_at AND k.revoked_at IS NULL
     AND k.valid_until>clock_timestamp() AND k.execution_fingerprint=a.key_fingerprint)
  AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority d WHERE d.account_id=a.id
    AND d.state='APPROVED' AND d.revoked_at IS NULL AND
    (d.run_binding->>'epoch' IS NULL OR (d.run_binding->>'epoch')::numeric>=a.owner_control_epoch))
  AND CASE WHEN r.scoped_review#>>'{preview,terms,selectionRevision}'='0' THEN
    NOT EXISTS(SELECT FROM private.strata_owner_bot_selection b WHERE b.execution_account_id=a.id)
  ELSE (SELECT count(*)=1 AND bool_and((b.owner_user_id=p_subject AND b.bot_id=p.strategy_parameter_set_id
    AND b.policy_hash=p.policy_hash AND b.release_sha=cr.release_sha AND b.bot_fingerprint=p.strategy_parameter_hash
    AND b.revision::text=r.scoped_review#>>'{preview,terms,selectionRevision}') IS TRUE)
    FROM private.strata_owner_bot_selection b WHERE b.execution_account_id=a.id) END;
  IF (conditions @> '{"released":true,"flat":true,"reviewRevoked":false,"activeRun":false}'::jsonb
      AND floor(extract(epoch FROM clock_timestamp())*1000)<(conditions->>'validBefore')::bigint) IS NOT TRUE THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('kind','DIRECTION_COMPARE_ONLY_V1','executionAuthority','NONE',
    'current',terms,'observedAt',(v->>'ms')::bigint,'conditions',conditions,'validBefore',(conditions->>'validBefore')::bigint);
EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN NULL;
END
