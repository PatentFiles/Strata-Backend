-- REVIEW ONLY. This is not a migration. Proposed change inside private.strata_direct_run_gate_v2.
-- Declare approved_terms jsonb. Insert right after binding:=jsonb_build_object(...).
-- Both issuer roles currently lack SELECT on the underlying data. Run the derivation
-- inside an independently reviewed narrow authority that can access the locked
-- account, stake, policy and authenticated receipt. Do not grant the HTTP service table access.
-- A confirmation must hold the account lock as before and lock the exact stake and
-- active policy until commit. A preview stays read-only. Recheck all existing
-- session, credential, role, policy and generation predicates. Preserve revocations
-- against the original bound authorization without granting new permission.
-- Before rollout qualify both fee modes, policy renewal, stale read and revocation
-- races and re-pin the resulting reviewed routines in both private preflights.
SELECT CASE
  WHEN attempt.final_stake_cents=1500
    AND p.max_entry_stake_cents BETWEEN 1 AND 1500
    AND p.max_entry_all_in_cents BETWEEN 1 AND 1500
    AND p.capital_limit_cents BETWEEN 1 AND 4500
    AND s.risk_preset_id IS DISTINCT FROM 'strata-cash-all-in-no-loss-v1'
    THEN '{}'::jsonb
  WHEN p.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
    AND p.id ~ '^class-v2-[a-f0-9]{40}-[a-f0-9]{64}$'
    AND p.strategy_parameter_set_id='v13-champion-2-c52-confirm53'
    AND p.strategy_parameter_hash='314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'
    AND p.approved_by=p_subject::text AND p.max_open_positions=1 AND p.require_full_depth
    AND p.max_quote_age_ms BETWEEN 1 AND 5000 AND p.max_fee_evidence_age_ms BETWEEN 1 AND 5000
    AND p.max_entry_stake_cents BETWEEN 500 AND 2500000
    AND p.max_entry_stake_cents=s.configured_stake_cents
    AND p.max_entry_all_in_cents=s.configured_stake_cents
    AND p.capital_limit_cents=s.configured_stake_cents
    AND s.risk_capital_cents=s.configured_stake_cents
    AND s.risk_preset_id='strata-cash-all-in-no-loss-v1'
    AND s.risk_preset_revision=1 AND s.revision>=1
    AND a.owner_held_policy::jsonb=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1',
       'ownerId',p_subject,'accountId',p_account,'policyId',p.id,'policyHash',p.policy_hash)
    AND EXISTS (
      SELECT 1 FROM private.strata_class_review_v2 cr
      JOIN private.strata_current_class_v2 live ON live.policy_id=cr.policy_id AND live.decision=cr.decision
      WHERE cr.account_id=p_account AND cr.owner_id=p_subject AND cr.policy_id=p.id
        AND cr.policy_hash=p.policy_hash AND cr.predecessor=p.supersedes_policy_id
        AND cr.confirmed_at=p.approved_at AND cr.release_sha=attempt.release_commit_sha
        AND cr.evidence @> jsonb_build_object('owner',p_subject,'account',p_account,
           'version',p.entry_limit_source,'champion',p.strategy_parameter_set_id,
           'parameters',p.strategy_parameter_hash,'hold','HOLD_TO_SETTLEMENT_V1',
           'feeDigest',attempt.final_fee_digest,'feeVersion',p.fee_policy_version,
           'formula',p.fee_formula_version,'entryCents',s.configured_stake_cents,
           'capitalCents',s.risk_capital_cents,'presetId',s.risk_preset_id,
           'presetRevision',s.risk_preset_revision,'stakeRevision',s.revision))
    THEN jsonb_build_object('entryCents',s.configured_stake_cents,'capitalCents',s.risk_capital_cents,
        'presetId',s.risk_preset_id,'presetRevision',s.risk_preset_revision,'stakeRevision',s.revision)
  ELSE NULL
END INTO STRICT approved_terms
FROM public.v13_production_account a
JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
WHERE a.id=p_account AND a.owner_user_id=p_subject AND a.policy_id=attempt.policy_id
  AND p.state='APPROVED' AND p.policy_hash=attempt.final_policy_hash
  AND a.fee_artifact_digest=attempt.final_fee_digest
  AND s.configured_stake_cents=attempt.final_stake_cents;
IF approved_terms IS NULL THEN RETURN NULL; END IF;
binding:=binding || approved_terms;
-- Replace only "AND attempt.final_stake_cents=1500" inside can_approve with
-- "AND approved_terms IS NOT NULL". Leave every other condition in that
-- statement, the evidence digest, owner decision, readback and locks intact.
