-- Separate PG17 migration candidate. Require the managed installer or
-- an isolated loopback fixture. Never reset an EXIT or manufacture a receipt.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='12s';
SET LOCAL row_security=off;
DO $target$
BEGIN
 IF current_user<>session_user OR current_setting('session_replication_role')<>'origin'
    OR current_setting('server_version_num')::int/10000<>17
    OR NOT pg_try_advisory_xact_lock(72521347)
    OR NOT pg_try_advisory_xact_lock(hashtextextended('strata:owner-review-install:v1',0))
    THEN RAISE EXCEPTION 'exclusive_pg17_installer_required'; END IF;
 IF session_user='v13_test' AND current_database() ~ '^v13_disposable_[0-9]+$'
      AND host(inet_server_addr())='127.0.0.1' AND host(inet_client_addr())='127.0.0.1'
      AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolsuper) THEN RETURN; END IF;
 IF session_user<>'postgres' OR current_database()<>'postgres'
    OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolcreaterole AND NOT rolsuper)
    OR NOT EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
    OR NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1
       WHERE service_binding @> '{"projectId":"e254aec8-5b93-4938-b344-1020d5f854b4","environmentId":"76dec66a-693b-41b3-9a28-70278bad6a8f","serviceId":"264f8ac0-fceb-44ce-89ca-febcf35ba30b","authIssuer":"https://wqsmfbzfbiilhtzpqbrb.supabase.co/auth/v1","mode":"OWNER_ONLY"}'::jsonb)
    THEN RAISE EXCEPTION 'managed_installer_or_bound_service_missing'; END IF;
END $target$;
-- Row security off fails on hidden rows. Lock all mutable inputs while deciding,
-- including independent reservations, receipt cancellations and settlement events.
LOCK TABLE public.v13_production_account,private.kalshi_account_worker_lease,private.strata_owner_arm_attempt,
 public.v13_production_intent,public.v13_production_position,public.v13_live_money_policy,
 private.strata_emergency_exit_reservations,private.strata_protective_exit_local_no_send,
 private.strata_economic_exit_discharge,
 private.strata_economic_settlement_receipt,public.v13_production_event,
 private.strata_economic_exit_discharge_cancel,private.strata_economic_settlement_cancel IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.v13_production_account WHERE reserved_micros IS DISTINCT FROM 0
          OR kill_switch IS DISTINCT FROM true OR execution_enabled IS DISTINCT FROM false OR blocked_reason IS NOT NULL)
    OR EXISTS(SELECT 1 FROM private.kalshi_account_worker_lease WHERE state IS DISTINCT FROM 'released' OR arm_requested IS DISTINCT FROM false)
    OR EXISTS(SELECT 1 FROM private.strata_owner_arm_attempt r JOIN public.v13_production_account a
        ON r.execution_account_id=a.id AND r.control_epoch=a.owner_control_epoch
        WHERE r.state IN ('PREPARING','READY','STARTING','STARTED'))
    OR EXISTS(SELECT FROM public.v13_production_account a WHERE NOT EXISTS(
          SELECT FROM private.strata_champion_clear_v2 ok WHERE ok.account_id=a.id))
    OR EXISTS(SELECT FROM private.strata_emergency_exit_reservations r
          WHERE NOT EXISTS(SELECT FROM public.v13_production_account a WHERE a.id=r.execution_account_id))
    OR EXISTS(SELECT FROM public.v13_production_intent i WHERE i.reserved_micros IS DISTINCT FROM 0
          OR ((i.terminal AND i.state IN ('TERMINAL','BLOCKED')) IS NOT TRUE AND
            (i.kind IS DISTINCT FROM 'EXIT' OR private.strata_has_economic_exit_discharge(i.account_id,i.client_order_id) IS NOT TRUE)))
    OR NOT EXISTS(SELECT FROM pg_proc WHERE oid='private.strata_has_economic_exit_discharge(text,text)'::regprocedure
          AND NOT prosecdef AND provolatile='s' AND proconfig @> ARRAY['search_path=pg_catalog, pg_temp']
          AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='2b7575922fe4e910c89fbb481db4c39b3f44ee9056fc7bfe5d78ecab1e949acf')
    OR NOT (SELECT count(DISTINCT (t.tgrelid,t.tgfoid,t.tgtype)) FROM pg_trigger t JOIN pg_proc f ON f.oid=t.tgfoid
      WHERE t.tgenabled IN ('O','A') AND NOT t.tgisinternal AND NOT f.prosecdef AND t.tgqual IS NULL AND
       (t.tgrelid,t.tgfoid,t.tgtype,encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')) IN (
        ('private.strata_emergency_exit_reservations'::regclass,'private.strata_emergency_exit_transition_guard()'::regprocedure,31,'f1f066b6455da72d3966a1c52bdffbd93864d06061bfa3b392ca848b59b63781'),
        ('private.strata_economic_settlement_cancel'::regclass,'private.strata_economic_settlement_cancel_guard()'::regprocedure,27,'7515abac0caeb1764b677693f46df3a42ca9ed05140f3a3fd9b40d5f1b6f155d'),
        ('private.strata_economic_settlement_receipt'::regclass,'private.strata_economic_settlement_receipt_guard()'::regprocedure,31,'ae0819db355a53c569338a4d729b97ac4bd7a74036bee802f7d0a543d22437c8'),
        ('private.strata_economic_exit_discharge'::regclass,'private.strata_economic_exit_discharge_guard()'::regprocedure,7,'0fc462d7ec135e0f1d0bc08966530bd3dad7bd3d38c81a4d310e7af3cb3c72a0'),
        ('private.strata_economic_exit_discharge'::regclass,'private.strata_economic_exit_discharge_immutable()'::regprocedure,27,'79eb3a9b5c1a5f8671e6aae71fe9874ac74b93b389d24d60ee30494f252d2096'),
        ('private.strata_economic_exit_discharge_cancel'::regclass,'private.strata_economic_exit_discharge_immutable()'::regprocedure,27,'79eb3a9b5c1a5f8671e6aae71fe9874ac74b93b389d24d60ee30494f252d2096')))=6
    OR NOT EXISTS(SELECT FROM pg_class v WHERE v.oid='private.strata_champion_clear_v2'::regclass
          AND v.relowner=current_user::regrole AND v.reloptions @> ARRAY['security_barrier=true','security_invoker=false']
          AND encode(sha256(convert_to(pg_get_viewdef(v.oid,false),'UTF8')),'hex')='15f2a36506ea1fab2ed7638507577d64f4d0d06c2b29bccc4fc5bd32efbeb2c3')
    OR EXISTS(SELECT 1 FROM public.v13_production_position WHERE quantity_hundredths<>0 OR basis_micros<>0)
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.v13_production_account'::regclass
         AND tgfoid='public.strata_check_owner_held_policy()'::regprocedure AND tgenabled='O')
    OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)'::regprocedure
        AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='aefcc9cc91ff4ba059b781fa16fcfce35ccdef88cbe61bfbc13e537bf2f03bd1')
    OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='public.strata_check_owner_held_policy()'::regprocedure
        AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='bbb7c5349ac8827414f19a5c4329415b3bc41b5bf5d4dbbc7413561491511264') THEN
   RAISE EXCEPTION 'drained_baseline_required';
 END IF;
END $$;

DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM private.strata_class_review_v2) OR EXISTS(SELECT 1 FROM private.strata_class_revocation_v2)
   OR EXISTS(SELECT 1 FROM public.v13_live_money_policy WHERE entry_limit_source<>'SIGNAL_REFERENCE_OFFER')
   OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb)'::regprocedure
         AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='ddf87e5c00dece1eb8d3935c318f6ed64000bfb300418b8a5cd99108405c8ac3') THEN
   RAISE EXCEPTION 'preserve_policy_history';
 END IF;
END $$;
DO $ownership$
BEGIN
 IF session_user='postgres' THEN
   IF pg_has_role(current_user,'strata_champion_policy_writer','SET')
      OR pg_has_role(current_user,'strata_champion_policy_writer','USAGE')
   THEN RAISE EXCEPTION 'unexpected_writer_membership'; END IF;
   GRANT strata_champion_policy_writer TO postgres WITH SET TRUE, INHERIT FALSE;
 END IF;
END $ownership$;
DROP FUNCTION private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb);
DO $cleanup$
BEGIN
 IF session_user='postgres' THEN
   REVOKE strata_champion_policy_writer FROM postgres;
 END IF;
 IF EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.grantor JOIN pg_roles u ON u.oid=m.member
     WHERE m.member='strata_champion_policy_writer'::regrole OR
       (m.roleid='strata_champion_policy_writer'::regrole AND NOT (
        g.oid=10 AND g.rolname='supabase_admin' AND g.rolsuper AND u.rolname='postgres'
        AND u.rolcreaterole AND NOT u.rolsuper AND m.admin_option AND NOT m.set_option AND NOT m.inherit_option)))
 THEN RAISE EXCEPTION 'writer_membership_drift'; END IF;
END $cleanup$;

DROP VIEW private.strata_current_class_v2;
DROP TRIGGER champion_policy_id_v2 ON public.v13_production_account;
DROP TRIGGER review_immutable_class ON public.v13_live_money_policy;
DROP FUNCTION private.strata_review_policy_guard();
REVOKE SELECT(id,email_confirmed_at,banned_until), UPDATE(id) ON private.strata_runtime_auth_user_v1 FROM strata_champion_policy_writer;
REVOKE SELECT, UPDATE(id) ON private.strata_direct_review_custody_v1 FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON private.strata_direct_review_custody_v1;
DROP POLICY champion_write_v2 ON private.strata_direct_review_custody_v1;
DROP POLICY champion_bound_v2 ON private.strata_direct_review_custody_v1;
REVOKE SELECT(id,owner_user_id,financial_account_id,provider_connection_id,key_fingerprint,role,revoked_at,verified_at,verification_reason), UPDATE(id) ON private.kalshi_connection_credentials FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON private.kalshi_connection_credentials;
DROP POLICY champion_write_v2 ON private.kalshi_connection_credentials;
DROP POLICY champion_bound_v2 ON private.kalshi_connection_credentials;
REVOKE SELECT(execution_account_id,configured_stake_cents,risk_capital_cents,risk_preset_id,risk_preset_revision), UPDATE(configured_stake_cents) ON public.strata_configured_stake FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON public.strata_configured_stake;
DROP POLICY champion_write_v2 ON public.strata_configured_stake;
DROP POLICY champion_bound_v2 ON public.strata_configured_stake;
REVOKE SELECT(id,owner_user_id,kalshi_connection_id,key_fingerprint,commissioned,subaccount,exchange_index,owner_control_epoch,kill_switch,execution_enabled,blocked_reason,fee_artifact_digest,policy_id,reserved_micros,owner_held_policy), UPDATE(policy_id,owner_held_policy) ON public.v13_production_account FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON public.v13_production_account;
DROP POLICY champion_write_v2 ON public.v13_production_account;
DROP POLICY champion_bound_v2 ON public.v13_production_account;
REVOKE SELECT, UPDATE(state), INSERT(id,version,supersedes_policy_id,state,execution_account_id,created_by,strategy_version,strategy_parameter_set_id,strategy_parameter_hash,entry_policy_version,champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_open_positions,max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,require_full_depth,entry_time_in_force,entry_limit_source,policy_hash,approved_by,approved_at) ON public.v13_live_money_policy FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON public.v13_live_money_policy;
DROP POLICY champion_write_v2 ON public.v13_live_money_policy;
DROP POLICY champion_bound_v2 ON public.v13_live_money_policy;
DROP POLICY champion_append_v2 ON public.v13_live_money_policy;
REVOKE SELECT(execution_account_id,state,arm_requested) ON private.kalshi_account_worker_lease FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON private.kalshi_account_worker_lease;
REVOKE SELECT(execution_account_id,control_epoch,state) ON private.strata_owner_arm_attempt FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON private.strata_owner_arm_attempt;
DROP VIEW private.strata_champion_clear_v2;
REVOKE SELECT(account_id,quantity_hundredths,basis_micros) ON public.v13_production_position FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON public.v13_production_position;
REVOKE SELECT, INSERT(policy_id,account_id,owner_id,predecessor,previous_hash,policy_hash,release_sha,decision,evidence,confirmed_at) ON private.strata_class_review_v2 FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON private.strata_class_review_v2;
DROP POLICY champion_append_v2 ON private.strata_class_review_v2;
REVOKE SELECT, INSERT(policy_id,owner_id,decision,evidence) ON private.strata_class_revocation_v2 FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON private.strata_class_revocation_v2;
DROP POLICY champion_append_v2 ON private.strata_class_revocation_v2;
REVOKE SELECT(model_id,owner_user_id,execution_account_id,release_commit_sha,approved_policy_hash,source_capture_id,official_source_digest,policy_version,formula_version,effective_date,confirmation,genuine_source_verified,source_kind,historical_baseline_id,approved_at), INSERT(model_id,owner_user_id,execution_account_id,release_commit_sha,approved_policy_hash,source_capture_id,official_source_digest,policy_version,formula_version,effective_date,confirmation,genuine_source_verified,source_kind,historical_baseline_id) ON private.strata_durable_owner_fee_model FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON private.strata_durable_owner_fee_model;
DROP POLICY champion_append_v2 ON private.strata_durable_owner_fee_model;
REVOKE SELECT(model_id,known_publication_change,entry_revoked,monitor_state), UPDATE(entry_revoked), INSERT(model_id) ON private.strata_durable_owner_fee_state FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON private.strata_durable_owner_fee_state;
DROP POLICY champion_write_v2 ON private.strata_durable_owner_fee_state;
DROP POLICY champion_bound_v2 ON private.strata_durable_owner_fee_state;
DROP POLICY champion_append_v2 ON private.strata_durable_owner_fee_state;
REVOKE SELECT(baseline_id,source_kind,content_sha256,original_bytes,effective_date,formula_version) ON private.strata_durable_historical_baseline FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON private.strata_durable_historical_baseline;
REVOKE SELECT(execution_account_id,content_sha256,captured_at,capture_id) ON private.strata_railway_official_fee_capture_v5 FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON private.strata_railway_official_fee_capture_v5;
REVOKE SELECT(content_sha256,captured_at) ON private.strata_platform_official_fee_capture_v1 FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON private.strata_platform_official_fee_capture_v1;
REVOKE SELECT(upload_id,baseline_id,supported_terms_id) ON private.strata_platform_uploaded_fee_schedule FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON private.strata_platform_uploaded_fee_schedule;
REVOKE SELECT(upload_id) ON private.strata_platform_fee_withdrawal FROM strata_champion_policy_writer;
DROP POLICY champion_read_v2 ON private.strata_platform_fee_withdrawal;
DROP TABLE private.strata_class_revocation_v2, private.strata_class_review_v2;
DROP FUNCTION private.strata_immutable_class_receipt();
REVOKE USAGE ON SCHEMA private,public FROM strata_champion_policy_writer;
DROP ROLE strata_champion_policy_writer;
ALTER TABLE public.v13_live_money_policy DROP CONSTRAINT v13_live_money_policy_entry_mode_check,
 ADD CONSTRAINT v13_live_money_policy_entry_mode_check CHECK (
   entry_time_in_force='IOC' AND entry_limit_source='SIGNAL_REFERENCE_OFFER');
CREATE OR REPLACE FUNCTION public.strata_check_owner_held_policy()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE binding jsonb := NEW.owner_held_policy;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.owner_held_policy IS NOT NULL THEN
    IF binding IS DISTINCT FROM OLD.owner_held_policy OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
       OR NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'owner_held_policy_immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF binding IS NULL THEN RETURN NEW; END IF;

  -- Existing workers and already-issued requests must be drained before any
  -- separately reviewed adoption. This migration exposes no adoption endpoint.
  IF NEW.kill_switch IS DISTINCT FROM true OR NEW.execution_enabled IS DISTINCT FROM false
     OR (TG_OP = 'UPDATE' AND (OLD.kill_switch IS DISTINCT FROM true OR OLD.execution_enabled IS DISTINCT FROM false)) THEN
    RAISE EXCEPTION 'owner_held_policy_requires_disabled_account';
  END IF;
  IF NEW.owner_user_id IS NULL OR NEW.policy_id IS NULL OR (binding->>'policyHash' ~ '^[0-9a-f]{64}$') IS NOT TRUE
     OR binding IS DISTINCT FROM jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',NEW.owner_user_id,
          'accountId',NEW.id,'policyId',NEW.policy_id,'policyHash',binding->>'policyHash') THEN
    RAISE EXCEPTION 'owner_held_policy_scope_changed';
  END IF;
  PERFORM 1 FROM public.v13_live_money_policy p WHERE p.id=NEW.policy_id AND p.execution_account_id=NEW.id
    AND p.state='APPROVED' AND p.policy_hash=binding->>'policyHash' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'owner_held_policy_scope_changed'; END IF;
  RETURN NEW;
END; $$;
COMMIT;
