-- Locked-operator historical prerequisite. This SELECT is a negative filter,
-- not an operator identity check, a grant, an actual rebind or a transaction lock.
-- Existing first-install/single-decision logic is untouched and never selected here.
-- Require the original managed host/DDL/role checks, current bound binder inputs,
-- locked stopped/flat/cash/account/credential checks and independent readback.
-- The input values describe reviewed evidence. Do not accept untrusted UI arguments.
-- $1..$10 = expected owner UUID, account, old slot UUID, old binding JSONB, policy hash,
-- saved cents, stake revision, owner epoch, saved decision digest, old deadline.
-- $11..$16 = unused slot UUID, unchanged deadline, target revision, target source digest,
-- old binding digest (PG JSONB text SHA-256), complete reviewed target binding JSONB.
-- $23 = independently reviewed digest of the complete proposed binding (PG JSONB text SHA-256).
-- $17..$22 = previous decision digest, account revision, released lease fence,
-- execution fingerprint, verification fingerprint, last completed renewal slot UUID.
-- Rebinding a second time to the same target is refused. Do not retry on lost ack.
-- Immutable, previously verified consumed envelopes are required. This query itself
-- cannot check provider provenance or repeat cryptographic verification of signatures.
WITH input AS MATERIALIZED (
 SELECT $1::uuid AS subject,$2::text AS account,$3::uuid AS terminal,$4::jsonb AS binding,
        $5::text AS policy,$6::bigint AS cents,$7::bigint AS stake_rev,$8::bigint AS epoch,
        $9::text AS expected_decision,$10::timestamptz AS expected_until,
        $11::uuid AS next_slot,$12::timestamptz AS next_until,$13::text AS next_sha,
        $14::text AS next_source,$15::text AS old_digest,$16::jsonb AS next_binding,
        $17::text AS prior_decision,$18::bigint AS acct_revision,$19::bigint AS lease_fence,
        $20::text AS exec_fp,$21::text AS verify_fp,$22::uuid AS renewal_slot,
        $23::text AS new_digest,statement_timestamp() AS ts
), visible AS (
 SELECT NOT EXISTS(SELECT FROM unnest(ARRAY[
   'private.kalshi_account_worker_lease',
   'private.kalshi_connection_credentials',
   'private.kalshi_owner_pilot_transfers',
   'private.kalshi_owner_shard_allocations',
   'private.kalshi_owner_topups',
   'private.stopped_prepare_ready_v1',
   'private.stopped_prepare_v1',
   'private.stopped_signer_boot_v1',
   'private.stopped_signer_claim_v1',
   'private.stopped_signer_consumed_v1',
   'private.stopped_signer_observation_v1',
   'private.stopped_signer_request_v1',
   'private.strata_auto_withdrawal_maintenance',
   'private.strata_champion_clear_v2',
   'private.strata_champion_direction_review',
   'private.strata_class_review_v2',
   'private.strata_class_revocation_v2',
   'private.strata_current_class_v2',
   'private.strata_direct_review_custody_v1',
   'private.strata_direct_rounding_authority',
   'private.strata_direct_rounding_review_audit',
   'private.strata_held_cash_request_v1',
   'private.strata_manual_profit_withdrawals',
   'private.strata_owner_arm_attempt',
   'private.strata_owner_sha_approvals',
   'public.strata_configured_stake',
   'public.v13_live_money_policy',
   'public.v13_production_account'
 ]::regclass[]) AS r(rel) WHERE pg_catalog.row_security_active(r.rel)) AS full_read
), matched AS MATERIALIZED (
 SELECT i.*,c.id AS origin,c.configured_at AS anchor,c.financial_account_id AS financial,
    c.provider_connection_id AS provider,c.execution_fingerprint AS execution,
    c.verification_fingerprint AS verification,cr.release_sha AS original_sha,
    cr.evidence->>'source' AS original_source,cr.evidence->>'epoch' AS approval_epoch,
    t.configured_at AS live_at,t.valid_until AS deadline
 FROM input i
 JOIN public.v13_production_account a ON a.id=i.account AND a.owner_user_id=i.subject
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=i.subject
 JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
 JOIN public.strata_configured_stake st ON st.execution_account_id=a.id
 JOIN private.strata_class_review_v2 cr ON cr.account_id=a.id AND cr.owner_id=i.subject
   AND cr.policy_id=p.id AND cr.policy_hash=p.policy_hash
 JOIN private.strata_current_class_v2 live ON live.policy_id=cr.policy_id AND live.decision=cr.decision
 JOIN private.strata_direct_review_custody_v1 c ON c.account_id=a.id AND c.owner_user_id=i.subject
   AND c.id::text=cr.evidence->>'custody'
 JOIN private.strata_direct_review_custody_v1 t ON t.id=i.terminal AND t.account_id=a.id
   AND t.owner_user_id=i.subject AND t.service_binding=i.binding
 WHERE (SELECT full_read FROM visible)
   AND cr.decision=i.expected_decision AND i.expected_decision ~ '^[a-f0-9]{64}$'
   AND t.valid_until=i.expected_until AND i.expected_until=i.next_until
   AND isfinite(i.next_until) AND i.next_until>i.ts AND t.configured_at<i.ts
   AND i.next_slot<>i.terminal AND i.next_slot<>i.renewal_slot
   AND i.next_sha ~ '^[a-f0-9]{40}$' AND i.next_source ~ '^[a-f0-9]{64}$'
   AND jsonb_typeof(i.next_binding)='object' AND jsonb_typeof(i.binding)='object'
   AND i.next_binding=(i.binding||jsonb_build_object('issuerRevision',i.next_sha,'issuerSourceDigest',i.next_source))
   AND i.new_digest=encode(sha256(convert_to(i.next_binding::text,'UTF8')),'hex')
   AND i.old_digest=encode(sha256(convert_to(t.service_binding::text,'UTF8')),'hex')
   AND i.exec_fp ~ '^[a-f0-9]{64}$' AND i.verify_fp ~ '^[a-f0-9]{64}$'
   AND i.exec_fp=t.execution_fingerprint AND i.verify_fp=t.verification_fingerprint
   AND a.revision=i.acct_revision AND i.acct_revision>=0 AND i.epoch>0
   AND w.fencing_token=i.lease_fence AND w.fencing_token>0 AND w.released_at IS NOT NULL
   AND w.released_at<=i.ts
   AND EXISTS(SELECT FROM private.strata_champion_clear_v2 ready WHERE ready.account_id=i.account)
   AND NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1 h
     WHERE h.id=i.next_slot OR (h.account_id=i.account AND (
       h.service_binding->>'issuerRevision'=i.next_sha OR h.service_binding->>'issuerSourceDigest'=i.next_source)))
   AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_review_audit d
     WHERE d.account_id=i.account AND d.review_bytes::jsonb#>>'{evidence,custodyId}'=i.next_slot::text)
   AND NOT EXISTS(SELECT FROM private.strata_class_review_v2 x WHERE x.account_id=i.account
     AND (x.evidence->>'custody'=i.next_slot::text OR x.release_sha=i.next_sha OR x.evidence->>'source'=i.next_source))
   -- Bind the current active metadata rows to the owner's retained routing evidence.
   AND (SELECT count(*)=2 FROM private.kalshi_connection_credentials k
        WHERE k.owner_user_id=i.subject AND k.financial_account_id=t.financial_account_id
          AND k.revoked_at IS NULL AND k.role IN ('restricted_execution','verification'))
   AND EXISTS(SELECT FROM private.kalshi_connection_credentials e
     JOIN private.kalshi_connection_credentials v ON v.owner_user_id=e.owner_user_id
       AND v.financial_account_id=e.financial_account_id AND v.provider_connection_id=e.provider_connection_id
     WHERE e.owner_user_id=i.subject AND e.provider_connection_id=t.provider_connection_id
       AND e.financial_account_id=t.financial_account_id AND e.role='restricted_execution' AND v.role='verification'
       AND e.revoked_at IS NULL AND v.revoked_at IS NULL
       AND e.verification_reason='credential_verified' AND v.verification_reason=e.verification_reason
       AND e.verified_at<=i.ts AND v.verified_at<=i.ts
       AND e.key_fingerprint=i.exec_fp AND v.key_fingerprint=i.verify_fp
       AND cr.evidence @> jsonb_build_object('executionId',e.id::text,'verificationId',v.id::text,
         'executionAt',extract(epoch FROM e.verified_at)::text,'verificationAt',extract(epoch FROM v.verified_at)::text))
   -- A stopped snapshot cannot resolve uncommitted concurrent operations.
   -- Also refuse older pending rows, even those created before the renewal.
   AND NOT EXISTS(SELECT FROM private.strata_owner_arm_attempt ar WHERE ar.execution_account_id=i.account
     AND (ar.control_epoch>i.epoch OR (ar.control_epoch=i.epoch AND ar.state IN ('PREPARING','READY','STARTING','STARTED'))))
   AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority d WHERE d.account_id=i.account
     AND (d.run_binding->>'releaseSha'=i.next_sha OR d.state='PENDING_REVIEW' OR
       (d.state='APPROVED' AND d.revoked_at IS NULL AND
        CASE WHEN d.run_binding->>'epoch' ~ '^[1-9][0-9]{0,18}$'
          THEN (d.run_binding->>'epoch')::numeric>=i.epoch ELSE true END)))
   AND NOT EXISTS(SELECT FROM private.kalshi_owner_topups WHERE execution_account_id=i.account AND state='active')
   AND NOT EXISTS(SELECT FROM private.strata_manual_profit_withdrawals WHERE execution_account_id=i.account AND state IN ('prepared','attempted','pending','uncertain'))
   AND NOT EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE execution_account_id=i.account AND state IN ('prepared','attempted','uncertain'))
   AND NOT EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE execution_account_id=i.account AND state IN ('prepared','attempted','uncertain'))
   AND NOT EXISTS(SELECT FROM private.strata_auto_withdrawal_maintenance WHERE execution_account_id=i.account AND state IS DISTINCT FROM 'completed')
   AND NOT EXISTS(SELECT FROM private.strata_champion_direction_review d
                   WHERE d.execution_account_id=i.account AND d.expires_at>i.ts)
   AND NOT EXISTS(SELECT FROM private.stopped_prepare_v1 pending
     WHERE pending.account=i.account AND pending.created_ms>=floor(extract(epoch FROM i.ts)*1000)-20000
       AND NOT EXISTS(SELECT FROM private.stopped_signer_request_v1 q
         JOIN private.stopped_signer_consumed_v1 z ON z.nonce=q.nonce
         WHERE q.deployment=pending.deployment AND q.spki=pending.spki AND q.plan=pending.plan
           AND q.scope=pending.scope AND q.account=i.account AND q.revision=pending.revision))
   -- Restore the predecessor receipt invariant. A hash of empty JSON is insufficient.
   AND i.prior_decision ~ '^[a-f0-9]{64}$' AND i.prior_decision<>i.expected_decision
   AND cr.evidence->>'previousDecision'=i.prior_decision AND cr.policy_hash<>cr.previous_hash
   AND EXISTS(SELECT FROM private.strata_class_review_v2 prior
     JOIN public.v13_live_money_policy old ON old.id=prior.policy_id AND old.policy_hash=prior.policy_hash
     JOIN private.strata_direct_review_custody_v1 original ON original.id::text=prior.evidence->>'custody'
     WHERE prior.policy_id=cr.predecessor AND prior.decision=i.prior_decision
       AND prior.predecessor=old.supersedes_policy_id AND prior.owner_id=i.subject AND prior.account_id=i.account
       AND original.account_id=i.account AND original.owner_user_id=i.subject
       AND original.financial_account_id=t.financial_account_id AND original.provider_connection_id=t.provider_connection_id
       AND original.execution_fingerprint=i.exec_fp AND original.verification_fingerprint=i.verify_fp
       AND original.configured_at<=prior.confirmed_at AND prior.confirmed_at<original.valid_until
       AND (original.revoked_at IS NULL OR original.revoked_at>prior.confirmed_at)
       AND prior.release_sha=original.service_binding->>'issuerRevision'
       AND prior.evidence->>'source'=original.service_binding->>'issuerSourceDigest'
       AND prior.evidence->>'successorModel'=cr.evidence->>'previousModel'
       AND prior.evidence @> jsonb_build_object('account',i.account,'owner',i.subject,
        'sha',prior.release_sha,'previous',prior.predecessor,'hash',prior.previous_hash,
        'execution',i.exec_fp,'verification',i.verify_fp,'action','approve','aal','aal2',
        'hold','HOLD_TO_SETTLEMENT_V1','confirmation','APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',
        'version',old.entry_limit_source,'feeDigest',a.fee_artifact_digest,
        'entryCents',old.max_entry_stake_cents,'capitalCents',old.capital_limit_cents)
       AND old.max_entry_all_in_cents=old.max_entry_stake_cents
       AND ((NOT prior.evidence?'stakeRevision' AND old.max_entry_stake_cents=1500 AND old.capital_limit_cents=4500)
         OR (prior.evidence @> jsonb_build_object('stakeRevision',i.stake_rev-1,
           'presetId','strata-cash-all-in-no-loss-v1','allocationPercent',100,
           'presetRevision',1,'allInCents',old.max_entry_stake_cents)
           AND old.max_entry_stake_cents=old.capital_limit_cents AND old.max_entry_stake_cents<>i.cents))
       AND to_jsonb(old)-ARRAY['fee_source_url','id','version','supersedes_policy_id','state','created_at',
         'approved_at','policy_hash','capital_limit_cents','max_entry_stake_cents','max_entry_all_in_cents',
         'max_daily_loss_cents','max_total_loss_cents']
          =to_jsonb(p)-ARRAY['fee_source_url','id','version','supersedes_policy_id','state','created_at',
         'approved_at','policy_hash','capital_limit_cents','max_entry_stake_cents','max_entry_all_in_cents',
         'max_daily_loss_cents','max_total_loss_cents'])
   AND cr.evidence->'previousFeeMs'=cr.evidence->'feeMs' AND cr.evidence->'feeConsent'='null'::jsonb
   -- The verified predecessor in renewalTerms is distinct. Exactly two
   -- excludes orphan, parallel, or skipped class history. Revoking the SQL
   -- predecessor policy is required. Owner withdrawal of either decision is not.
   AND (SELECT count(*) FROM private.strata_class_review_v2 r WHERE r.account_id=i.account)=2
   AND NOT EXISTS(SELECT FROM private.strata_class_revocation_v2 x
      JOIN private.strata_class_review_v2 r USING(policy_id) WHERE r.account_id=i.account)
   AND i.binding->>'mode'='OWNER_ONLY' AND i.policy ~ '^[a-f0-9]{64}$'
   AND t.revoked_at IS NULL AND t.configured_at<=i.ts AND t.valid_until>i.ts
   AND t.execution_fingerprint=a.key_fingerprint AND t.financial_account_id=a.kalshi_connection_id
   AND t.execution_fingerprint<>t.verification_fingerprint
   AND a.commissioned AND a.kill_switch AND NOT a.execution_enabled AND a.blocked_reason IS NULL
   AND a.reserved_micros=0 AND a.subaccount=1 AND a.exchange_index=2
   AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
   AND w.provider_connection_id=t.provider_connection_id AND w.financial_account_id=t.financial_account_id
   AND w.credential_fingerprint=t.execution_fingerprint
   AND a.owner_control_epoch=i.epoch AND p.policy_hash=i.policy AND p.state='APPROVED'
   AND p.approved_by=i.subject::text AND p.created_by=p.approved_by
   AND p.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
   AND a.owner_held_policy::jsonb=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',i.subject,
      'accountId',a.id,'policyId',p.id,'policyHash',p.policy_hash)
   AND st.revision=i.stake_rev AND st.configured_stake_cents=i.cents
   AND st.risk_preset_id='strata-cash-all-in-no-loss-v1' AND cr.evidence?'stakeRevision'
   AND cr.evidence->>'epoch' ~ '^[1-9][0-9]{0,18}$'
   AND cr.evidence @> jsonb_build_object('connection',c.financial_account_id,'provider',c.provider_connection_id,
     'documentation',i.binding->>'documentationPolicyDigest','diagnostic',i.binding#>>'{diagnostic,receiptDigest}')
   AND i.binding->>'documentationPolicyDigest' ~ '^[0-9a-f]{64}$'
   AND i.binding#>>'{diagnostic,receiptDigest}' ~ '^[0-9a-f]{64}$'
   AND NOT EXISTS(SELECT FROM private.strata_class_revocation_v2 rev WHERE rev.policy_id=cr.policy_id)
   -- Verbatim renewalTerms, renew-reconcile.review.ts sha256
   -- 156665fd7c1f467bc815f8e25d579fe2954bd525d5a34a88d9af9ce75d0e39a4.
   -- Outer predicate excludes the fixed legacy branch. Evaluate against the original slot.
   AND ((
  (p.max_entry_stake_cents=1500 AND p.max_entry_all_in_cents=1500 AND st.configured_stake_cents=1500
   AND st.risk_preset_id='strata-fixed-15-no-loss-cap-v1' AND st.risk_preset_revision=1
   AND st.risk_capital_cents=4500 AND p.capital_limit_cents=4500
   AND jsonb_typeof(cr.evidence)='object' AND NOT (cr.evidence?'stakeRevision'))
  OR
  (st.risk_preset_id='strata-cash-all-in-no-loss-v1' AND st.risk_preset_revision=1
   AND st.revision BETWEEN 2 AND 2147483647 AND st.configured_stake_cents BETWEEN 500 AND 2500000
   AND st.configured_stake_cents=st.risk_capital_cents
   AND p.max_entry_stake_cents=st.configured_stake_cents AND p.max_entry_all_in_cents=st.configured_stake_cents
   AND p.capital_limit_cents=st.configured_stake_cents
   AND p.max_daily_loss_cents=p.capital_limit_cents AND p.max_total_loss_cents=p.capital_limit_cents
   AND p.strategy_parameter_set_id='v13-champion-2-c52-confirm53'
   AND p.strategy_parameter_hash='314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'
   AND p.strategy_version='V1.3' AND p.entry_policy_version='v13-first-qualifying-cross-v2'
   AND p.champion_selected_by=p.approved_by AND p.entry_time_in_force='IOC'
   AND p.max_open_positions=1 AND p.require_full_depth
   AND p.max_quote_age_ms BETWEEN 1 AND 5000 AND p.max_fee_evidence_age_ms BETWEEN 1 AND 5000
   AND p.fee_policy_version='owner_attested_historical_terms_v1'
   AND p.fee_source_url='strata-durable-owner-fee://'||(cr.evidence->>'successorModel')
   AND cr.evidence->>'successorModel'=cr.evidence->>'nonce'
   AND cr.confirmed_at=p.approved_at AND cr.predecessor=p.supersedes_policy_id
   AND cr.confirmed_at>=c.configured_at AND cr.confirmed_at<c.valid_until
   AND cr.release_sha=c.service_binding->>'issuerRevision'
   AND cr.policy_id='class-v2-'||cr.release_sha||'-'||cr.decision
   AND cr.decision=encode(sha256(convert_to(cr.evidence::text,'UTF8')),'hex')
   AND cr.evidence->>'sessionDigest' ~ '^[a-f0-9]{64}$'
   AND cr.evidence->>'previewDigest' ~ '^[a-f0-9]{64}$'
   AND cr.evidence->>'cashDigest' ~ '^[a-f0-9]{64}$'
   AND NOT (cr.evidence?'successorConsent') AND NOT (cr.evidence?'publicationCapture')
   AND cr.evidence @> jsonb_build_object(
     'custody',c.id,'source',c.service_binding->>'issuerSourceDigest','sha',cr.release_sha,
     'owner',a.owner_user_id,'account',a.id,'previous',cr.predecessor,'hash',cr.previous_hash,
     'execution',a.key_fingerprint,'verification',c.verification_fingerprint,
     'action','approve','aal','aal2','confirmation','APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',
     'hold','HOLD_TO_SETTLEMENT_V1','version',p.entry_limit_source,
     'champion',p.strategy_parameter_set_id,'parameters',p.strategy_parameter_hash,
     'quoteMs',p.max_quote_age_ms,'feeMs',p.max_fee_evidence_age_ms,
     'scoutMicros',520000,'confirmMicros',530000,'brtiMs',3000,
     'stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1',
     'policyConfirmation','I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
     'modelConsent','BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
     'entryCents',st.configured_stake_cents,'allInCents',st.configured_stake_cents,
     'capitalCents',st.risk_capital_cents,'presetId',st.risk_preset_id,'selectedPresetId',st.risk_preset_id,
     'allocationPercent',100,'presetRevision',st.risk_preset_revision,'stakeRevision',st.revision,
     'feeVersion',p.fee_policy_version,'feeDigest',a.fee_artifact_digest,'formula',p.fee_formula_version,
     'marketFeeCheckRequired',true,'genuineSourceVerified',false,'sourceCaptureId',NULL)
   AND EXISTS(SELECT FROM public.v13_live_money_policy old_policy
     JOIN private.strata_class_review_v2 prior ON prior.policy_id=old_policy.id
       AND prior.policy_hash=old_policy.policy_hash AND prior.confirmed_at=old_policy.approved_at
       AND prior.owner_id=cr.owner_id AND prior.account_id=cr.account_id
       AND prior.decision=cr.evidence->>'previousDecision'
       AND prior.decision=encode(sha256(convert_to(prior.evidence::text,'UTF8')),'hex')
       AND prior.policy_id='class-v2-'||prior.release_sha||'-'||prior.decision
     WHERE old_policy.id=cr.predecessor AND old_policy.policy_hash=cr.previous_hash
       AND old_policy.execution_account_id=a.id AND old_policy.approved_by=p.approved_by
       AND old_policy.state='REVOKED' AND old_policy.version+1=p.version
       AND old_policy.approved_at<cr.confirmed_at AND old_policy.entry_limit_source=p.entry_limit_source
       AND old_policy.fee_source_url='strata-durable-owner-fee://'||(cr.evidence->>'previousModel')
       AND old_policy.fee_source_url<>p.fee_source_url))
 ) IS TRUE)
), scope AS MATERIALIZED (
 SELECT * FROM matched WHERE (SELECT count(*) FROM matched)=1
), chain AS MATERIALIZED (
 SELECT h.*,h.service_binding->>'issuerRevision' AS sha,
   h.service_binding->>'issuerSourceDigest' AS src,
   lag(h.id) OVER seq AS prev_id,lag(h.revoked_at) OVER seq AS prev_end,
   lag(h.valid_until) OVER seq AS prev_deadline,lag(h.service_binding) OVER seq AS prev_binding,
   row_number() OVER seq AS step,count(*) OVER () AS total,
   count(*) OVER (PARTITION BY h.configured_at) AS ties
 FROM scope s JOIN private.strata_direct_review_custody_v1 h ON h.account_id=s.account
 WHERE h.configured_at>=s.anchor OR h.revoked_at IS NULL OR h.revoked_at>s.anchor
 WINDOW seq AS (ORDER BY h.configured_at,h.id)
), links AS MATERIALIZED (
 SELECT h.*,q.nonce,q.epoch AS link_epoch,lag(q.epoch) OVER (ORDER BY h.step) AS prev_epoch,
  (h.step>1 AND h.prev_deadline=h.valid_until) AS rebuild,
  (q.account=s.account AND q.owner_id=s.subject AND q.old_id=h.prev_id
   AND q.next_id=h.id AND q.valid_until=h.valid_until AND q.revision=h.sha
   AND q.policy=s.policy AND q.stake_revision=s.stake_rev AND q.stake_cents=s.cents
   AND q.epoch>0 AND q.epoch<s.epoch
   AND q.spki ~ '^302a300506032b6570032100[a-f0-9]{64}$'
   AND q.plan ~ '^[a-f0-9]{64}$' AND q.scope ~ '^[a-f0-9]{64}$'
   AND q.created_ms-floor(extract(epoch FROM b.created_at)*1000) BETWEEN 0 AND 1800000
   AND floor(extract(epoch FROM b.created_at)*1000)<=pr.created_ms
   AND pr.account=q.account AND pr.owner_id=q.owner_id AND pr.epoch=q.epoch
   AND pr.policy=q.policy AND pr.stake_revision=q.stake_revision AND pr.stake_cents=q.stake_cents
   AND pr.plan=q.plan AND pr.scope=q.scope AND rd.ready_ms BETWEEN pr.created_ms AND q.created_ms
   AND q.created_ms-pr.created_ms BETWEEN 0 AND 20000
   AND q.created_ms>=floor(extract(epoch FROM h.prev_deadline)*1000)
   AND o.observed_ms BETWEEN q.created_ms AND k.claimed_ms
   AND o.signature ~ '^[a-f0-9]{128}$'
   AND o.snapshot ~ '^[a-f0-9]{64}$' AND o.history ~ '^[a-f0-9]{64}$'
   AND k.claimant ~ '^[a-f0-9]{64}$' AND z.preserved ~ '^[a-f0-9]{64}$'
   AND z.account_projection ~ '^[a-f0-9]{64}$'
   AND z.decided_ms BETWEEN k.claimed_ms AND q.created_ms+5000
   AND floor(extract(epoch FROM h.configured_at)*1000) BETWEEN z.decided_ms AND q.created_ms+5000
   AND (h.prev_binding->>'issuerRevision'<>q.revision OR
        h.prev_binding->>'issuerSourceDigest'=h.src)) IS TRUE AS signed_link
 FROM chain h CROSS JOIN scope s
 LEFT JOIN private.stopped_signer_request_v1 q ON h.step>1 AND q.next_id=h.id
 LEFT JOIN private.stopped_signer_boot_v1 b ON (b.deployment,b.revision,b.spki)=(q.deployment,q.revision,q.spki)
 LEFT JOIN private.stopped_prepare_v1 pr ON (pr.deployment,pr.revision,pr.spki)=(q.deployment,q.revision,q.spki)
 LEFT JOIN private.stopped_prepare_ready_v1 rd ON (rd.deployment,rd.plan,rd.scope)=(q.deployment,q.plan,q.scope)
 LEFT JOIN private.stopped_signer_observation_v1 o ON o.nonce=q.nonce
 LEFT JOIN private.stopped_signer_claim_v1 k ON k.nonce=q.nonce
 LEFT JOIN private.stopped_signer_consumed_v1 z ON z.nonce=q.nonce
), dead AS MATERIALIZED (
 -- Only expired, never-claimed failed attempts at the SAME signed
 -- transition are explainable. Never count them as links or as authority.
 SELECT r.nonce,r.plan,r.old_id,r.next_id,r.created_ms
 FROM scope s JOIN links h ON h.signed_link AND NOT h.rebuild
 JOIN private.stopped_signer_request_v1 good ON good.nonce=h.nonce
 JOIN private.stopped_signer_request_v1 r ON r.old_id=good.old_id AND r.nonce<>good.nonce
   AND r.account=good.account AND r.owner_id=good.owner_id AND r.epoch=good.epoch
   AND r.stake_revision=good.stake_revision AND r.stake_cents=good.stake_cents
   AND r.policy=good.policy AND r.scope=good.scope AND r.next_id<>good.next_id
 JOIN private.stopped_signer_boot_v1 b ON (b.deployment,b.revision,b.spki)=(r.deployment,r.revision,r.spki)
 JOIN private.stopped_prepare_v1 p ON (p.deployment,p.revision,p.spki)=(r.deployment,r.revision,r.spki)
   AND p.account=r.account AND p.owner_id=r.owner_id AND p.epoch=r.epoch AND p.policy=r.policy
   AND p.stake_revision=r.stake_revision AND p.stake_cents=r.stake_cents AND p.plan=r.plan AND p.scope=r.scope
 JOIN private.stopped_prepare_ready_v1 ready ON (ready.deployment,ready.plan,ready.scope)=(r.deployment,r.plan,r.scope)
 LEFT JOIN private.stopped_signer_observation_v1 o ON o.nonce=r.nonce
 WHERE r.revision ~ '^[a-f0-9]{40}$' AND r.spki ~ '^302a300506032b6570032100[a-f0-9]{64}$'
   AND r.plan ~ '^[a-f0-9]{64}$' AND r.plan<>good.plan
   AND r.deployment<>good.deployment AND r.spki<>good.spki
   AND r.created_ms-floor(extract(epoch FROM b.created_at)*1000) BETWEEN 0 AND 1800000
   AND floor(extract(epoch FROM b.created_at)*1000)<=p.created_ms
   AND ready.ready_ms BETWEEN p.created_ms AND r.created_ms AND r.created_ms-p.created_ms BETWEEN 0 AND 20000
   AND r.created_ms>=floor(extract(epoch FROM h.prev_deadline)*1000)
   AND floor(extract(epoch FROM r.valid_until)*1000)>r.created_ms
   AND (o.nonce IS NULL OR (o.observed_ms BETWEEN r.created_ms AND r.created_ms+5000
   AND floor(extract(epoch FROM r.valid_until)*1000)>o.observed_ms
   AND o.signature ~ '^[a-f0-9]{128}$' AND o.history ~ '^[a-f0-9]{64}$' AND o.snapshot ~ '^[a-f0-9]{64}$'
   ))
   AND r.created_ms+5000<good.created_ms AND r.created_ms+5000<floor(extract(epoch FROM s.ts)*1000)
   AND NOT EXISTS(SELECT FROM private.stopped_signer_claim_v1 k WHERE k.nonce=r.nonce)
   AND NOT EXISTS(SELECT FROM private.stopped_signer_consumed_v1 z WHERE z.nonce=r.nonce)
   AND NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1 slot WHERE slot.id=r.next_id)
   AND NOT EXISTS(SELECT FROM private.stopped_signer_request_v1 child WHERE child.old_id=r.next_id)
   AND NOT EXISTS(SELECT FROM private.strata_held_cash_request_v1 q WHERE q.custody=r.next_id)
   AND NOT EXISTS(SELECT FROM private.strata_class_review_v2 x WHERE x.account_id=s.account
     AND x.evidence->>'custody'=r.next_id::text)
   AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_review_audit x WHERE x.account_id=s.account
     AND x.review_bytes::jsonb#>>'{evidence,custodyId}'=r.next_id::text)
), continuity AS (
 SELECT EXISTS(SELECT FROM scope s
   WHERE (SELECT count(*)=count(DISTINCT id) AND count(*)=max(total)
            AND count(DISTINCT nonce)=count(*) FILTER(WHERE step>1 AND NOT rebuild)
            AND count(*) FILTER(WHERE step>1 AND NOT rebuild)=2 FROM links)
   AND NOT EXISTS(SELECT FROM links h WHERE (
     h.ties=1 AND h.owner_user_id=s.subject AND h.financial_account_id=s.financial
     AND h.provider_connection_id=s.provider AND h.execution_fingerprint=s.execution
     AND h.verification_fingerprint=s.verification
     AND h.service_binding-ARRAY['issuerRevision','issuerSourceDigest']=
         s.binding-ARRAY['issuerRevision','issuerSourceDigest']
     AND h.sha ~ '^[a-f0-9]{40}$' AND h.src ~ '^[a-f0-9]{64}$'
     AND isfinite(h.valid_until) AND h.valid_until>h.configured_at AND h.configured_at<s.ts
     AND ((h.step=h.total AND h.id=s.terminal AND h.revoked_at IS NULL)
       OR (h.step<h.total AND h.revoked_at>h.configured_at))
     AND ((h.step=1 AND h.id=s.origin) OR
       (h.step>1 AND h.prev_end=h.configured_at AND
         ((NOT h.rebuild AND h.prev_end>=h.prev_deadline AND h.signed_link AND
            h.link_epoch>CASE WHEN h.step=2 THEN s.approval_epoch::numeric ELSE h.prev_epoch END)
          OR (h.rebuild AND h.prev_end<h.prev_deadline AND h.valid_until=s.deadline
             AND h.nonce IS NULL)))))
     IS NOT TRUE)
   -- Cardinality follows the inventory, never a manually chosen number.
   AND (SELECT count(*)=count(DISTINCT nonce) AND count(*)=count(DISTINCT plan)
          AND count(*)=count(DISTINCT next_id) FROM dead)
   AND NOT EXISTS(SELECT FROM dead a JOIN dead b ON a.nonce<>b.nonce
                   AND abs(a.created_ms-b.created_ms)<=5000)
   -- All other siblings, even partial requests without a consumption, are forks.
   -- Origin may itself be the destination of a prior renewal before our anchor.
   AND NOT EXISTS(SELECT FROM private.stopped_signer_request_v1 r
     WHERE r.old_id=s.next_slot OR r.next_id=s.next_slot
       OR ((r.old_id IN (SELECT id FROM links) OR
            (r.account=s.account AND r.created_ms>=floor(extract(epoch FROM s.anchor)*1000)))
         AND NOT EXISTS(SELECT FROM links h WHERE h.signed_link AND NOT h.rebuild AND h.nonce=r.nonce)
         AND NOT EXISTS(SELECT FROM dead d WHERE d.nonce=r.nonce)))
   AND NOT EXISTS(SELECT FROM private.stopped_signer_request_v1 r
     WHERE r.account=s.account AND (r.revision=s.next_sha
        OR (r.created_ms>=floor(extract(epoch FROM s.ts)*1000)-5000 AND
           NOT EXISTS(SELECT FROM private.stopped_signer_consumed_v1 z WHERE z.nonce=r.nonce))))
 ) AS renewals_ok
), suffix AS (
 -- Only a contiguous, unused fixed-deadline tail AFTER the last proven renewal.
 SELECT EXISTS(SELECT FROM scope s
   JOIN links root ON root.valid_until=s.deadline AND root.signed_link AND NOT root.rebuild
   WHERE (
      root.id=s.renewal_slot AND root.link_epoch=s.epoch-1
      AND (SELECT count(*)>=1 AND count(*)=count(DISTINCT h.sha) AND count(*)=count(DISTINCT h.src)
           AND bool_and((h.valid_until=s.deadline AND h.sha<>s.original_sha AND h.src<>s.original_source
             AND (h.id=root.id OR h.rebuild)
             AND NOT EXISTS(SELECT FROM links before_root WHERE before_root.step<root.step
                AND (before_root.sha=h.sha OR before_root.src=h.src))
             AND NOT EXISTS(SELECT FROM private.strata_class_review_v2 used
               WHERE used.account_id=s.account AND used.evidence->>'custody'=h.id::text)
             AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority used
               WHERE used.account_id=s.account AND used.run_binding->>'releaseSha'=h.sha)
             AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_review_audit audit
               WHERE audit.account_id=s.account AND audit.review_bytes::jsonb#>>'{evidence,custodyId}'=h.id::text)
           ) IS TRUE)
           FROM links h WHERE h.step>=root.step)
      AND NOT EXISTS(SELECT FROM private.strata_owner_sha_approvals a
        WHERE a.execution_account_id=s.account AND a.confirmed_at>=date_trunc('milliseconds',root.configured_at))
      AND NOT EXISTS(SELECT FROM private.strata_owner_arm_attempt a
        WHERE a.execution_account_id=s.account AND a.created_at>=date_trunc('milliseconds',root.configured_at))
      AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority a
        WHERE a.account_id=s.account AND a.issued_at>=date_trunc('milliseconds',root.configured_at))
      AND NOT EXISTS(SELECT FROM private.strata_held_cash_request_v1 inflight
         WHERE inflight.account=s.account AND inflight.deadline_ms>floor(extract(epoch FROM s.ts)*1000))
      AND NOT EXISTS(SELECT FROM private.strata_held_cash_request_v1 other
        JOIN links h ON h.id=other.custody WHERE h.step>=root.step AND h.id<>s.terminal
          AND other.account=s.account AND other.deadline_ms>floor(extract(epoch FROM h.revoked_at)*1000))
   )) AS suffix_ok
)
SELECT (full_read AND renewals_ok AND suffix_ok AND (SELECT expected_until FROM scope)>clock_timestamp()) IS TRUE AS historical_match,
       'NONE'::text AS authority
FROM visible CROSS JOIN continuity CROSS JOIN suffix;
