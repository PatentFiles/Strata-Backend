-- The managed operator executes the same expression as the restricted
-- writer. Only the digest is retained. Bind all times to integer microseconds,
-- independent of the operator/issuer session time zone. No cash, revision of
-- the cash ledger, requests, nonce or signature is copied across the boundary.
SELECT sha256(convert_to(jsonb_build_array(
  'HELD_TECHNICAL_LINEAGE_V1',a.id,a.owner_user_id,a.owner_control_epoch,w.fencing_token,
  s.configured_stake_cents,s.revision,s.risk_preset_id,s.risk_preset_revision,s.risk_capital_cents,
  a.owner_held_policy,r.policy_id,r.policy_hash,r.decision,prev_r.decision,
  (extract(epoch FROM r.confirmed_at)*1000000)::bigint,
  (extract(epoch FROM prev_r.confirmed_at)*1000000)::bigint,
  (SELECT jsonb_agg(jsonb_build_array(
     h.id,h.account_id,h.owner_user_id,h.financial_account_id,h.provider_connection_id,
     h.execution_fingerprint,h.verification_fingerprint,h.service_binding,
     (extract(epoch FROM h.configured_at)*1000000)::bigint,
     (extract(epoch FROM h.valid_until)*1000000)::bigint,
     (extract(epoch FROM h.revoked_at)*1000000)::bigint) ORDER BY h.configured_at,h.id)
    FROM private.strata_direct_review_custody_v1 h WHERE h.account_id=a.id)
 )::text,'UTF8')) AS digest
 FROM private.strata_direct_review_custody_v1 live
 JOIN public.v13_production_account a ON a.id=live.account_id AND a.owner_user_id=live.owner_user_id
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
 JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
 JOIN private.strata_class_review_v2 r ON r.account_id=a.id AND r.owner_id=a.owner_user_id AND r.policy_id=a.policy_id
 JOIN private.strata_class_review_v2 prev_r ON prev_r.account_id=a.id AND prev_r.owner_id=r.owner_id
    AND prev_r.policy_id=r.predecessor AND prev_r.decision=r.evidence->>'previousDecision'
 WHERE live.id=@@SLOT@@ AND live.account_id=@@ACCOUNT@@ AND live.owner_user_id=@@OWNER@@
    AND live.service_binding=@@BINDING@@ AND live.revoked_at IS NULL AND live.configured_at<=clock_timestamp()
    AND live.valid_until>clock_timestamp() AND live.id::text<>r.evidence->>'custody'
    AND a.kill_switch AND NOT a.execution_enabled AND a.blocked_reason IS NULL AND a.reserved_micros=0
    AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
    AND (SELECT count(*) FROM private.strata_class_review_v2 x WHERE x.account_id=a.id)=2
    AND NOT EXISTS(SELECT FROM private.strata_class_revocation_v2 rev
      WHERE rev.policy_id IN (r.policy_id,prev_r.policy_id))
    AND r.decision=encode(sha256(convert_to(r.evidence::text,'UTF8')),'hex')
    AND prev_r.decision=encode(sha256(convert_to(prev_r.evidence::text,'UTF8')),'hex')
    AND r.evidence->'stakeRevision'=to_jsonb(s.revision) AND r.evidence->'entryCents'=to_jsonb(s.configured_stake_cents)
    AND r.evidence->>'previous'=prev_r.policy_id AND r.previous_hash=prev_r.policy_hash
    AND r.policy_hash=a.owner_held_policy->>'policyHash'
