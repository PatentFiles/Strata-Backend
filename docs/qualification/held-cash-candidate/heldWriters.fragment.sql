-- C52/53 private role delta, included inside the paired installer transaction.
-- The public API and direct service do not acquire table access. Both writers
-- remain NOLOGIN. The first gate can update a held account only. The second
-- can SHARE-lock the chosen settings but cannot edit them.
DO $profile$
BEGIN
 IF NOT (current_user=session_user AND current_setting('role')='none'
   AND current_setting('server_version_num')::int/10000=17 AND NOT pg_is_in_recovery()
   AND current_setting('search_path')='pg_catalog' AND current_setting('row_security')='on'
   AND current_setting('session_replication_role')='origin'
   AND EXISTS(SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND granted
     AND relation='public.strata_configured_stake'::regclass AND mode='AccessExclusiveLock')
   AND (SELECT count(*)=2 FROM pg_roles WHERE rolname IN ('strata_champion_policy_writer','strata_direct_review_writer')
      AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolinherit OR rolcanlogin OR rolbypassrls))
   AND (SELECT count(*)=2 FROM pg_policy
      WHERE polrelid='public.strata_configured_stake'::regclass AND polcmd='w'
       AND ((polname='champion_bound_v2' AND NOT polpermissive) OR (polname='champion_write_v2' AND polpermissive))
       AND polroles=ARRAY['strata_champion_policy_writer'::regrole::oid]
       AND pg_get_expr(polqual,polrelid)='true' AND pg_get_expr(polwithcheck,polrelid)='false'))
 THEN RAISE EXCEPTION 'held_role_predecessor_mismatch'; END IF;
END $profile$;

-- Both predicates must pass. A saved revision must be the very same new
-- revision approved under the database transaction, owner and policy hash.
ALTER POLICY champion_write_v2 ON public.strata_configured_stake
 WITH CHECK (session_user='strata_direct_review_service'
   AND risk_preset_id='strata-cash-all-in-no-loss-v1' AND risk_preset_revision=1
   AND configured_stake_cents BETWEEN 500 AND 2500000 AND risk_capital_cents=configured_stake_cents);
ALTER POLICY champion_bound_v2 ON public.strata_configured_stake
 WITH CHECK (session_user='strata_direct_review_service' AND EXISTS (
   SELECT FROM private.strata_class_review_v2 cr
   JOIN public.v13_production_account acct ON acct.id=cr.account_id AND acct.owner_user_id=cr.owner_id
   JOIN public.v13_live_money_policy pol ON pol.id=cr.policy_id AND pol.execution_account_id=acct.id
    AND pol.policy_hash=cr.policy_hash AND pol.state='APPROVED' AND pol.id=acct.policy_id
   WHERE cr.account_id=strata_configured_stake.execution_account_id AND cr.transition_xid=pg_current_xact_id()
    AND acct.kill_switch AND NOT acct.execution_enabled AND acct.reserved_micros=0
    AND acct.owner_held_policy->>'name'='HOLD_TO_SETTLEMENT_V1'
    AND acct.owner_held_policy->>'policyHash'=cr.policy_hash
    AND cr.confirmed_at=pol.approved_at AND cr.confirmed_at=strata_configured_stake.updated_at
    AND cr.evidence->>'stakeConsent'='APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1'
    AND cr.evidence->>'policyConfirmation'='I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION'
    AND cr.evidence->'stakeRevision'=to_jsonb(strata_configured_stake.revision)
    AND cr.evidence->'entryCents'=to_jsonb(strata_configured_stake.configured_stake_cents)
    AND cr.evidence->'allocationPercent'='100'::jsonb
    AND cr.evidence->>'presetId'=strata_configured_stake.risk_preset_id
    AND cr.evidence->>'selectedPresetId'=strata_configured_stake.risk_preset_id
    AND pol.capital_limit_cents=strata_configured_stake.risk_capital_cents
    AND pol.max_entry_stake_cents=strata_configured_stake.configured_stake_cents
    AND pol.max_entry_all_in_cents=strata_configured_stake.configured_stake_cents
    AND pol.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'));

-- An approval may only be retired. Never create or renew an approval on SAVE.
CREATE POLICY held_retire ON private.strata_owner_sha_approvals FOR UPDATE TO strata_champion_policy_writer
 USING(revoked_at IS NULL) WITH CHECK(revoked_at IS NOT NULL);
CREATE POLICY held_retire_bound ON private.strata_owner_sha_approvals AS RESTRICTIVE FOR UPDATE TO strata_champion_policy_writer
 USING (revoked_at IS NULL) WITH CHECK(session_user='strata_direct_review_service' AND EXISTS (
   SELECT FROM private.strata_class_review_v2 cr WHERE cr.transition_xid=pg_current_xact_id()
    AND cr.owner_id=strata_owner_sha_approvals.owner_user_id
    AND cr.account_id=strata_owner_sha_approvals.execution_account_id
    AND cr.confirmed_at=strata_owner_sha_approvals.revoked_at
    AND cr.evidence->>'stakeConsent'='APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1'));
CREATE POLICY held_audit ON public.v13_production_observation FOR INSERT TO strata_champion_policy_writer
 WITH CHECK(kind IN ('OWNER_STAKE_POLICY_AMENDMENT','OWNER_STAKE_RELEASE_INVALIDATED','OWNER_ACTIVATION_REQUEST'));
CREATE POLICY held_audit_bound ON public.v13_production_observation AS RESTRICTIVE FOR INSERT TO strata_champion_policy_writer
 WITH CHECK(session_user='strata_direct_review_service' AND EXISTS (
   SELECT FROM private.strata_class_review_v2 cr WHERE cr.transition_xid=pg_current_xact_id()
    AND cr.account_id=v13_production_observation.account_id
    AND cr.confirmed_at=v13_production_observation.observed_at
    AND cr.evidence->>'stakeConsent'='APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1'
    AND v13_production_observation.payload->>'accountId'=cr.account_id
    AND CASE WHEN v13_production_observation.kind='OWNER_STAKE_POLICY_AMENDMENT'
     THEN v13_production_observation.payload->>'newPolicyId'=cr.policy_id
      AND v13_production_observation.payload->'newMaxStakeCents'=cr.evidence->'entryCents'
     ELSE v13_production_observation.payload->>'policyId'=cr.policy_id
      AND v13_production_observation.payload->'stakeCents'=cr.evidence->'entryCents' END));

-- Grant the delta only. Activity and funding checks must see every conflicting
-- row. The NOLOGIN writers operate exclusively through the pinned definers.
GRANT SELECT(account_kill,credential_fingerprint,fencing_token,financial_account_id,owner_user_id,provider_connection_id)
 ON private.kalshi_account_worker_lease TO strata_champion_policy_writer;
GRANT UPDATE(execution_account_id)
 ON private.kalshi_account_worker_lease TO strata_champion_policy_writer;
GRANT SELECT(execution_account_id,state)
 ON private.kalshi_owner_pilot_transfers TO strata_champion_policy_writer;
GRANT SELECT(execution_account_id,state)
 ON private.kalshi_owner_shard_allocations TO strata_champion_policy_writer;
GRANT SELECT(execution_account_id,state)
 ON private.kalshi_owner_topups TO strata_champion_policy_writer;
GRANT SELECT(execution_account_id,state)
 ON private.strata_auto_withdrawal_maintenance TO strata_champion_policy_writer;
GRANT SELECT(account_id,revoked_at,run_binding,state)
 ON private.strata_direct_rounding_authority TO strata_champion_policy_writer;
GRANT SELECT(execution_account_id,state)
 ON private.strata_manual_profit_withdrawals TO strata_champion_policy_writer;
GRANT SELECT(execution_account_id,owner_user_id,revoked_at)
 ON private.strata_owner_sha_approvals TO strata_champion_policy_writer;
GRANT UPDATE(revoked_at)
 ON private.strata_owner_sha_approvals TO strata_champion_policy_writer;
GRANT SELECT(id,revision)
 ON public.strata_configured_stake TO strata_champion_policy_writer;
GRANT UPDATE(revision,risk_capital_cents,risk_preset_id,risk_preset_revision,updated_at)
 ON public.strata_configured_stake TO strata_champion_policy_writer;
GRANT SELECT(cash_micros,cash_precision_verified,commissioning_digest,evidence_digest,minimum_exit_micros,reconciled_at,revision)
 ON public.v13_production_account TO strata_champion_policy_writer;
GRANT UPDATE(commissioning_digest,revision)
 ON public.v13_production_account TO strata_champion_policy_writer;
GRANT INSERT(account_id,digest,id,kind,observed_at,payload)
 ON public.v13_production_observation TO strata_champion_policy_writer;
GRANT SELECT(account_id,kind)
 ON public.v13_production_observation TO strata_champion_policy_writer;
GRANT SELECT(account_id,confirmed_at,decision,evidence,owner_id,policy_hash,policy_id,predecessor,previous_hash,release_sha)
 ON private.strata_class_review_v2 TO strata_direct_review_writer;
GRANT SELECT(decision,policy_id)
 ON private.strata_current_class_v2 TO strata_direct_review_writer;
GRANT SELECT(created_at)
 ON private.strata_owner_arm_attempt TO strata_direct_review_writer;
GRANT UPDATE(request_id)
 ON private.strata_owner_arm_attempt TO strata_direct_review_writer;
GRANT SELECT(configured_stake_cents,execution_account_id,revision,risk_capital_cents,risk_preset_id,risk_preset_revision)
 ON public.strata_configured_stake TO strata_direct_review_writer;
GRANT UPDATE(execution_account_id)
 ON public.strata_configured_stake TO strata_direct_review_writer;
GRANT SELECT(approved_at,approved_by,capital_limit_cents,champion_selected_by,created_by,entry_limit_source,entry_policy_version,entry_time_in_force,execution_account_id,fee_formula_version,fee_policy_version,fee_source_url,id,max_daily_loss_cents,max_entry_all_in_cents,max_entry_stake_cents,max_fee_evidence_age_ms,max_open_positions,max_quote_age_ms,max_total_loss_cents,policy_hash,require_full_depth,state,strategy_parameter_hash,strategy_parameter_set_id,strategy_version,supersedes_policy_id,version)
 ON public.v13_live_money_policy TO strata_direct_review_writer;
GRANT UPDATE(id)
 ON public.v13_live_money_policy TO strata_direct_review_writer;
GRANT SELECT(owner_held_policy)
 ON public.v13_production_account TO strata_direct_review_writer;

CREATE POLICY held_read_v1 ON private.kalshi_owner_pilot_transfers FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY held_read_v1 ON private.kalshi_owner_shard_allocations FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY held_read_v1 ON private.kalshi_owner_topups FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY held_read_v1 ON private.strata_auto_withdrawal_maintenance FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY held_read_v1 ON private.strata_direct_rounding_authority FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY held_read_v1 ON private.strata_manual_profit_withdrawals FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY held_read_v1 ON private.strata_owner_sha_approvals FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY held_read_v1 ON public.v13_production_observation FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY held_read_v1 ON private.strata_class_review_v2 FOR SELECT TO strata_direct_review_writer USING(true);
CREATE POLICY held_read_v1 ON public.strata_configured_stake FOR SELECT TO strata_direct_review_writer USING(true);
CREATE POLICY held_read_v1 ON public.v13_live_money_policy FOR SELECT TO strata_direct_review_writer USING(true);

-- Row locks require UPDATE. Both policies reject every modified row.
CREATE POLICY held_lock_v1 ON private.kalshi_account_worker_lease FOR UPDATE TO strata_champion_policy_writer
 USING(true) WITH CHECK(false);
CREATE POLICY held_no_edit_v1 ON private.kalshi_account_worker_lease AS RESTRICTIVE FOR UPDATE TO strata_champion_policy_writer
 USING(true) WITH CHECK(false);
CREATE POLICY held_lock_v1 ON private.strata_owner_arm_attempt FOR UPDATE TO strata_direct_review_writer
 USING(true) WITH CHECK(false);
CREATE POLICY held_no_edit_v1 ON private.strata_owner_arm_attempt AS RESTRICTIVE FOR UPDATE TO strata_direct_review_writer
 USING(true) WITH CHECK(false);
CREATE POLICY held_lock_v1 ON public.strata_configured_stake FOR UPDATE TO strata_direct_review_writer
 USING(true) WITH CHECK(false);
CREATE POLICY held_no_edit_v1 ON public.strata_configured_stake AS RESTRICTIVE FOR UPDATE TO strata_direct_review_writer
 USING(true) WITH CHECK(false);
CREATE POLICY held_lock_v1 ON public.v13_live_money_policy FOR UPDATE TO strata_direct_review_writer
 USING(true) WITH CHECK(false);
CREATE POLICY held_no_edit_v1 ON public.v13_live_money_policy AS RESTRICTIVE FOR UPDATE TO strata_direct_review_writer
 USING(true) WITH CHECK(false);
