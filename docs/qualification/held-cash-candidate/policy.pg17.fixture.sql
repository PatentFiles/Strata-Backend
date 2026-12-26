-- Test fixture only. Existing trigger identities and invoker privileges stay intact.
-- Install only in a disposable clone of the PG17 qualification schema.
BEGIN;
SET LOCAL search_path=pg_catalog;
DO $guard$
BEGIN
 IF current_database() !~ '^v13_disposable_[0-9]+$' OR session_user<>'v13_test'
    OR current_setting('server_version_num')::integer/10000<>17
    OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1'
    OR host(inet_client_addr()) IS DISTINCT FROM '127.0.0.1'
 THEN RAISE EXCEPTION 'offline_fixture_only'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='private.strata_review_policy_guard()'::regprocedure
     AND NOT prosecdef AND proconfig=ARRAY['search_path=pg_catalog']
     AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='594e25a237d8901b70cf052985899e89bdecb3e2475fe437298b8f9d54fe2c52')
 OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='v13_live_money_policy_entry_mode_check'
     AND conrelid='public.v13_live_money_policy'::regclass AND convalidated
     AND encode(sha256(convert_to(pg_get_constraintdef(oid),'UTF8')),'hex')='edb1e195af1ba96e0464907f640479ec1d10a5b34c5cd15eb7360f0260d1c785')
 THEN RAISE EXCEPTION 'wrong_original_policy_contract'; END IF;
END $guard$;
ALTER TABLE public.v13_live_money_policy ADD CONSTRAINT v13_cash_mode_qualification CHECK (((entry_time_in_force = 'IOC'::text) AND ((entry_limit_source = 'SIGNAL_REFERENCE_OFFER'::text) OR (((entry_limit_source = 'DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'::text) AND (version >= 2) AND (supersedes_policy_id IS NOT NULL) AND (strategy_parameter_set_id = 'v13-champion-2-c52-confirm53'::text) AND (strategy_parameter_hash = '314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'::text) AND (entry_policy_version = 'v13-first-qualifying-cross-v2'::text) AND require_full_depth AND (max_open_positions = 1) AND (((capital_limit_cents = 4500) AND (max_entry_stake_cents = 1500) AND (max_entry_all_in_cents = 1500)) OR
   (max_entry_stake_cents BETWEEN 500 AND 2500000 AND capital_limit_cents=max_entry_stake_cents
    AND max_entry_all_in_cents=max_entry_stake_cents AND max_daily_loss_cents=capital_limit_cents
    AND max_total_loss_cents=capital_limit_cents AND fee_policy_version='owner_attested_historical_terms_v1')) AND ((max_quote_age_ms >= 1) AND (max_quote_age_ms <= 5000)) AND ((max_fee_evidence_age_ms >= 1) AND (max_fee_evidence_age_ms <= 5000)) AND (approved_by = created_by) AND (champion_selected_by = created_by)) IS TRUE))));
ALTER TABLE public.v13_live_money_policy DROP CONSTRAINT v13_live_money_policy_entry_mode_check;
ALTER TABLE public.v13_live_money_policy RENAME CONSTRAINT v13_cash_mode_qualification TO v13_live_money_policy_entry_mode_check;
CREATE OR REPLACE FUNCTION private.strata_review_policy_guard()
 RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE changed text[]:=ARRAY['fee_source_url','id','version','supersedes_policy_id','state','created_at',
 'approved_at','policy_hash','capital_limit_cents','max_entry_stake_cents','max_entry_all_in_cents',
 'max_daily_loss_cents','max_total_loss_cents'];
BEGIN
 IF TG_OP='UPDATE' AND OLD.entry_limit_source<>'SIGNAL_REFERENCE_OFFER' THEN
   IF NEW IS DISTINCT FROM OLD AND NOT (OLD.state='APPROVED' AND NEW.state='REVOKED'
       AND to_jsonb(NEW)-'state'=to_jsonb(OLD)-'state') THEN RAISE EXCEPTION 'immutable_ceiling'; END IF;
 ELSIF TG_OP='INSERT' AND NEW.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
   AND NEW.capital_limit_cents=NEW.max_entry_stake_cents THEN
   IF session_user<>'strata_direct_review_service' OR current_user<>'strata_champion_policy_writer'
    OR NOT EXISTS (
     SELECT 1 FROM private.strata_class_review_v2 c
     JOIN public.v13_live_money_policy p ON p.id=c.predecessor AND p.policy_hash=c.previous_hash AND p.state='REVOKED'
     JOIN private.strata_class_review_v2 prev ON prev.policy_id=p.id AND prev.policy_hash=p.policy_hash
         AND prev.confirmed_at=p.approved_at AND prev.owner_id=c.owner_id AND prev.account_id=c.account_id
     JOIN public.strata_configured_stake st ON st.execution_account_id=c.account_id
     WHERE c.transition_xid=pg_current_xact_id() AND c.policy_id=NEW.id AND c.policy_hash=NEW.policy_hash
       AND c.predecessor=NEW.supersedes_policy_id AND c.owner_id::text=NEW.approved_by
       AND c.account_id=NEW.execution_account_id AND NEW.version=p.version+1 AND NEW.state='APPROVED'
       AND c.confirmed_at=NEW.approved_at AND c.confirmed_at>prev.confirmed_at
       AND p.entry_limit_source=NEW.entry_limit_source AND p.fee_policy_version='owner_attested_historical_terms_v1'
       AND c.decision=encode(sha256(convert_to(c.evidence::text,'UTF8')),'hex')
       AND c.evidence @> jsonb_build_object('previousDecision',prev.decision,'owner',c.owner_id,'account',c.account_id,
          'previous',p.id,'hash',p.policy_hash,'sha',c.release_sha,'version',NEW.entry_limit_source,
          'action','approve','aal','aal2','hold','HOLD_TO_SETTLEMENT_V1',
          'confirmation','APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',
          'stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1',
          'modelConsent','BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
          'entryCents',NEW.max_entry_stake_cents,'allInCents',NEW.max_entry_all_in_cents,
          'capitalCents',NEW.capital_limit_cents,'stakeRevision',st.revision+1,
          'presetId','strata-cash-all-in-no-loss-v1','presetRevision',1,'allocationPercent',100,
          'selectedPresetId','strata-cash-all-in-allocation-100pct-v1',
          'previousFeeMs',p.max_fee_evidence_age_ms,'feeMs',NEW.max_fee_evidence_age_ms)
       AND st.configured_stake_cents=p.max_entry_stake_cents AND st.risk_capital_cents=p.capital_limit_cents
       AND st.risk_preset_revision=1 AND ((st.risk_preset_id='strata-fixed-15-no-loss-cap-v1'
          AND p.capital_limit_cents=4500 AND st.configured_stake_cents=1500)
         OR (st.risk_preset_id='strata-cash-all-in-no-loss-v1' AND prev.evidence->'stakeRevision'=to_jsonb(st.revision)
          AND st.configured_stake_cents=st.risk_capital_cents AND st.configured_stake_cents<>NEW.max_entry_stake_cents))
       AND p.fee_source_url='strata-durable-owner-fee://'||(c.evidence->>'previousModel')
       AND NEW.fee_source_url='strata-durable-owner-fee://'||(c.evidence->>'successorModel')
       AND NEW.fee_source_url<>p.fee_source_url
       AND to_jsonb(NEW)-changed = to_jsonb(p)-changed)
     THEN RAISE EXCEPTION 'cash_transition_unverified'; END IF;
 ELSIF NEW.entry_limit_source<>'SIGNAL_REFERENCE_OFFER' THEN
   IF TG_OP<>'INSERT' OR session_user<>'strata_direct_review_service' OR current_user<>'strata_champion_policy_writer' OR
     NOT EXISTS (SELECT 1 FROM private.strata_class_review_v2 c JOIN public.v13_live_money_policy p
      ON p.id=c.predecessor AND p.policy_hash=c.previous_hash AND p.state='REVOKED'
      WHERE c.transition_xid=pg_current_xact_id() AND c.policy_id=NEW.id AND c.policy_hash=NEW.policy_hash
        AND c.predecessor=NEW.supersedes_policy_id AND c.owner_id::text=NEW.approved_by
        AND c.account_id=NEW.execution_account_id AND NEW.version=p.version+1 AND NEW.state='APPROVED'
        AND NEW.approved_at=c.confirmed_at AND p.entry_limit_source='SIGNAL_REFERENCE_OFFER'
        AND c.evidence->'previousFeeMs'=to_jsonb(p.max_fee_evidence_age_ms)
        AND c.evidence->'feeMs'=to_jsonb(NEW.max_fee_evidence_age_ms)
        AND NEW.max_fee_evidence_age_ms=CASE WHEN p.max_fee_evidence_age_ms=15000 THEN 5000
             ELSE p.max_fee_evidence_age_ms END
        AND CASE WHEN p.fee_policy_version='owner_attested_historical_terms_v1' THEN
          c.evidence->>'modelConsent'='BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1'
          AND p.fee_source_url='strata-durable-owner-fee://'||(c.evidence->>'previousModel')
          AND NEW.fee_source_url='strata-durable-owner-fee://'||(c.evidence->>'successorModel')
          AND NEW.fee_source_url<>p.fee_source_url
         ELSE NEW.fee_source_url=p.fee_source_url END
        AND to_jsonb(NEW)-ARRAY['fee_source_url','id','version','supersedes_policy_id','state','created_at','approved_at','entry_limit_source','policy_hash']
          =jsonb_set(to_jsonb(p),'{max_fee_evidence_age_ms}',to_jsonb(NEW.max_fee_evidence_age_ms))-ARRAY['fee_source_url','id','version','supersedes_policy_id','state','created_at','approved_at','entry_limit_source','policy_hash'])
     THEN RAISE EXCEPTION 'new_owner_policy_required'; END IF;
 END IF;
 RETURN NEW;
END $fn$;
COMMIT;
