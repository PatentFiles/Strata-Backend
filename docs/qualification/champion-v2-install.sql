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
-- This is a positive result per account, not access to economic history.
-- Use the exact relational proof from 20261126113609. Its original function
-- is SECURITY INVOKER, so calling it as the writer would require raw grants.
-- Also require coherent fences, no cancellation and no conflicting event.
CREATE VIEW private.strata_champion_clear_v2 WITH (security_barrier=true,security_invoker=false) AS
 WITH proof AS MATERIALIZED (
 SELECT d.execution_account_id AS account_id,d.exit_intent_id,d.reservation_id,d.client_order_id,
        d.request_id,d.booking_request_id
 FROM private.strata_economic_exit_discharge d
 JOIN private.strata_economic_settlement_receipt b ON b.request_id=d.booking_request_id
  AND b.execution_account_id=d.execution_account_id AND b.owner_user_id=d.owner_user_id
  AND b.entry_intent_id=d.entry_intent_id AND b.exit_intent_id=d.exit_intent_id AND b.reservation_id=d.reservation_id
  AND b.settlement_event_id=d.settlement_event_id AND b.settlement_digest=d.settlement_digest AND b.payload_digest=d.booking_digest
  AND b.transport_outcome='UNKNOWN' AND NOT b.trading_authorized
 JOIN public.v13_production_account a ON a.id=d.execution_account_id AND a.owner_user_id=d.owner_user_id
 JOIN public.v13_production_intent i ON i.id=d.exit_intent_id AND i.account_id=a.id
  AND i.parent_id=d.entry_intent_id AND i.client_order_id=d.client_order_id AND i.kind='EXIT'
  AND i.state IN ('DISPATCHED','UNKNOWN') AND NOT i.terminal AND i.exchange_order_id IS NULL
  AND i.filled_hundredths=0 AND i.reserved_micros=0 AND i.request=d.exit_request
  AND i.capability_digest=d.exit_capability_digest AND i.dispatch_at=d.exit_dispatch_at
 JOIN private.strata_emergency_exit_reservations r ON r.reservation_id=d.reservation_id AND r.execution_account_id=a.id
  AND r.owner_user_id=d.owner_user_id AND r.client_order_id=i.client_order_id AND r.state='UNKNOWN'
  AND NOT r.trading_authorized AND r.order_digest=d.marker_order_digest
 JOIN public.v13_production_intent parent ON parent.id=d.entry_intent_id AND parent.account_id=a.id
  AND parent.kind='ENTRY' AND parent.state='TERMINAL' AND parent.terminal AND parent.reserved_micros=0
 JOIN public.v13_production_position p ON p.id=parent.id AND p.account_id=a.id AND p.quantity_hundredths=0 AND p.basis_micros=0
 JOIN public.v13_production_event e ON e.account_id=a.id AND e.event_id=d.settlement_event_id
  AND e.intent_id=parent.id AND e.kind='SETTLEMENT' AND e.digest=d.settlement_digest AND e.payload=b.payload->'settlement'
  AND e.cash_delta_micros::text=b.payload->>'cashDeltaMicros'
  AND e.pnl_micros::text=b.payload->>'pnlMicros'
  AND extract(epoch FROM e.occurred_at)*1000=(b.payload->'settlement'->>'occurredAtMs')::numeric
 WHERE d.transport_outcome='UNKNOWN' AND NOT d.trading_authorized
  AND r.worker_fencing_token=b.worker_fencing_token AND b.worker_fencing_token=d.prior_worker_fence
  AND b.posted_revision<=d.prior_revision AND b.control_epoch<=d.prior_control_epoch
  AND a.revision>=d.posted_revision AND a.owner_control_epoch>=d.control_epoch
  AND EXISTS(SELECT FROM private.kalshi_account_worker_lease w
     WHERE w.execution_account_id=a.id AND w.owner_user_id=d.owner_user_id AND w.fencing_token>=d.worker_fence)
  AND NOT EXISTS(SELECT FROM private.strata_protective_exit_local_no_send n
     WHERE n.reservation_id=r.reservation_id OR n.client_order_id=i.client_order_id)
  AND NOT EXISTS(SELECT FROM private.strata_economic_exit_discharge_cancel c
     WHERE c.owner_user_id=d.owner_user_id AND c.request_id=d.request_id)
  AND NOT EXISTS(SELECT FROM private.strata_economic_settlement_cancel c
     WHERE c.owner_user_id=d.owner_user_id AND c.request_id=b.request_id)
  AND NOT EXISTS(SELECT FROM public.v13_production_event other WHERE other.account_id=a.id
     AND (other.intent_id=i.id OR (other.intent_id=parent.id AND other.kind='SETTLEMENT' AND other.event_id<>e.event_id)))
 )
 SELECT a.id AS account_id FROM public.v13_production_account a
 WHERE a.kill_switch AND NOT a.execution_enabled AND a.blocked_reason IS NULL AND a.reserved_micros=0
 AND NOT EXISTS(SELECT FROM public.v13_production_position p WHERE p.account_id=a.id
      AND (p.quantity_hundredths IS DISTINCT FROM 0 OR p.basis_micros IS DISTINCT FROM 0))
 AND NOT EXISTS(SELECT FROM public.v13_production_intent i WHERE i.account_id=a.id
      AND (i.reserved_micros IS DISTINCT FROM 0 OR
        ((i.terminal AND i.state IN ('TERMINAL','BLOCKED')) IS NOT TRUE AND NOT EXISTS(
          SELECT FROM proof p WHERE p.account_id=a.id AND p.exit_intent_id=i.id AND p.client_order_id=i.client_order_id))))
 AND NOT EXISTS(SELECT FROM private.strata_emergency_exit_reservations r WHERE r.execution_account_id=a.id
      AND ((r.state IN ('VOID','RECONCILED')) IS NOT TRUE OR r.trading_authorized IS DISTINCT FROM false)
      AND NOT EXISTS(SELECT FROM proof p WHERE p.account_id=a.id AND p.reservation_id=r.reservation_id))
 AND NOT EXISTS(SELECT FROM private.strata_economic_exit_discharge d WHERE d.execution_account_id=a.id
      AND NOT EXISTS(SELECT FROM proof p WHERE p.account_id=a.id AND p.request_id=d.request_id))
 AND NOT EXISTS(SELECT FROM private.strata_economic_settlement_receipt b WHERE b.execution_account_id=a.id
      AND NOT EXISTS(SELECT FROM proof p WHERE p.account_id=a.id AND p.booking_request_id=b.request_id));
REVOKE ALL ON private.strata_champion_clear_v2 FROM PUBLIC,anon,authenticated,service_role,strata_direct_review_service,strata_api_runtime;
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
        AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='f286648e0f0540e7b5365d1199ece46f43d2afeec600d0615700b96a688f201e') THEN
   RAISE EXCEPTION 'drained_baseline_required';
 END IF;
END $$;
CREATE TABLE private.strata_class_review_v2 (
 policy_id text PRIMARY KEY, account_id text NOT NULL, owner_id uuid NOT NULL,
 predecessor text UNIQUE NOT NULL, previous_hash text NOT NULL CHECK(previous_hash ~ '^[0-9a-f]{64}$'),
 policy_hash text UNIQUE NOT NULL CHECK(policy_hash ~ '^[0-9a-f]{64}$' AND policy_hash<>previous_hash),
 release_sha text NOT NULL CHECK(release_sha ~ '^[0-9a-f]{40}$'),
 decision text UNIQUE NOT NULL CHECK(decision ~ '^[0-9a-f]{64}$'),
 evidence jsonb NOT NULL, confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 transition_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
 CHECK (policy_id='class-v2-'||release_sha||'-'||decision),
 CHECK ((evidence->>'version'='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1' AND evidence->>'owner'=owner_id::text
   AND evidence->>'account'=account_id AND evidence->>'previous'=predecessor AND evidence->>'hash'=previous_hash
   AND evidence->>'sha'=release_sha AND evidence->>'confirmation'='APPROVE_CHAMPION_CEILING_V2_WITH_HOLD'
   AND jsonb_typeof(evidence->'previousFeeMs')='number' AND jsonb_typeof(evidence->'feeMs')='number'
   AND (evidence->>'feeMs')::int BETWEEN 1 AND 5000
   AND CASE WHEN evidence->'previousFeeMs'='15000'::jsonb THEN
        evidence->'feeMs'='5000'::jsonb AND evidence->>'feeConsent'='ACCEPT_CHAMPION_MAX_FEE_EVIDENCE_15000_TO_5000_MS_V1'
       ELSE evidence->'previousFeeMs'=evidence->'feeMs' AND evidence->'feeConsent'='null'::jsonb END
   AND evidence->>'aal'='aal2' AND (evidence->>'issued')::timestamptz<=confirmed_at
   AND (evidence->>'issued')::timestamptz>confirmed_at-interval '2 minutes') IS TRUE)
);
CREATE FUNCTION private.strata_immutable_class_receipt() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 RAISE EXCEPTION 'immutable_class_receipt';
END $$;
REVOKE ALL ON FUNCTION private.strata_immutable_class_receipt() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER immutable_class_receipt BEFORE UPDATE OR DELETE ON private.strata_class_review_v2
 FOR EACH ROW EXECUTE FUNCTION private.strata_immutable_class_receipt();
REVOKE ALL ON private.strata_class_review_v2 FROM PUBLIC,anon,authenticated,service_role,strata_direct_review_service,strata_api_runtime;
ALTER TABLE private.strata_class_review_v2 ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON private.strata_class_review_v2 TO strata_api_runtime;
CREATE POLICY read_class_receipt ON private.strata_class_review_v2 FOR SELECT TO strata_api_runtime USING (true);
ALTER TABLE public.v13_live_money_policy DROP CONSTRAINT v13_live_money_policy_entry_mode_check,
 ADD CONSTRAINT v13_live_money_policy_entry_mode_check CHECK (
  entry_time_in_force='IOC' AND (entry_limit_source='SIGNAL_REFERENCE_OFFER' OR
   (entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1' AND version>=2 AND supersedes_policy_id IS NOT NULL
    AND strategy_parameter_set_id='v13-champion-2-c52-confirm53'
    AND strategy_parameter_hash='314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'
    AND entry_policy_version='v13-first-qualifying-cross-v2' AND require_full_depth AND max_open_positions=1
    AND capital_limit_cents=4500 AND max_entry_stake_cents=1500 AND max_entry_all_in_cents=1500
    AND max_quote_age_ms BETWEEN 1 AND 5000 AND max_fee_evidence_age_ms BETWEEN 1 AND 5000
    AND approved_by=created_by AND champion_selected_by=created_by) IS TRUE));
CREATE FUNCTION private.strata_review_policy_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.entry_limit_source<>'SIGNAL_REFERENCE_OFFER' THEN
   IF NEW IS DISTINCT FROM OLD AND NOT (OLD.state='APPROVED' AND NEW.state='REVOKED'
       AND to_jsonb(NEW)-'state'=to_jsonb(OLD)-'state') THEN RAISE EXCEPTION 'immutable_ceiling'; END IF;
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
        AND to_jsonb(NEW)-ARRAY['id','version','supersedes_policy_id','state','created_at','approved_at','entry_limit_source','policy_hash']
          =jsonb_set(to_jsonb(p),'{max_fee_evidence_age_ms}',to_jsonb(NEW.max_fee_evidence_age_ms))-ARRAY['id','version','supersedes_policy_id','state','created_at','approved_at','entry_limit_source','policy_hash'])
     THEN RAISE EXCEPTION 'new_owner_policy_required'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.strata_review_policy_guard() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER review_immutable_class BEFORE INSERT OR UPDATE ON public.v13_live_money_policy
 FOR EACH ROW EXECUTE FUNCTION private.strata_review_policy_guard();

-- Keep all 0052 checks. Only an exact same-transaction, disabled, flat
-- HOLD -> HOLD transition may replace a bound hash. No unbinding operation.
CREATE OR REPLACE FUNCTION public.strata_check_owner_held_policy()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE binding jsonb := NEW.owner_held_policy;
BEGIN
 IF TG_OP='UPDATE' AND OLD.owner_held_policy IS NOT NULL THEN
   IF binding IS NOT DISTINCT FROM OLD.owner_held_policy AND NEW.owner_user_id IS NOT DISTINCT FROM OLD.owner_user_id
       AND NEW.id IS NOT DISTINCT FROM OLD.id AND NEW.policy_id IS NOT DISTINCT FROM OLD.policy_id THEN RETURN NEW; END IF;
   IF session_user<>'strata_direct_review_service' OR current_user<>'strata_champion_policy_writer' OR binding IS NULL
      OR to_jsonb(NEW)-ARRAY['owner_held_policy','policy_id'] IS DISTINCT FROM to_jsonb(OLD)-ARRAY['owner_held_policy','policy_id']
      OR OLD.reserved_micros IS DISTINCT FROM 0 OR OLD.blocked_reason IS NOT NULL
      OR NOT EXISTS(SELECT 1 FROM private.strata_class_review_v2 c
        WHERE c.account_id=OLD.id AND c.owner_id=OLD.owner_user_id AND c.transition_xid=pg_current_xact_id()
        AND c.predecessor=OLD.policy_id AND c.policy_id=NEW.policy_id AND c.policy_hash=binding->>'policyHash'
        AND OLD.owner_held_policy=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',OLD.owner_user_id,
          'accountId',OLD.id,'policyId',OLD.policy_id,'policyHash',c.previous_hash)) THEN
     RAISE EXCEPTION 'owner_held_policy_immutable';
   END IF;
 END IF;
 IF NEW.policy_id LIKE 'class-v2-%' AND
    (TG_OP<>'UPDATE' OR OLD.owner_held_policy IS NULL OR binding IS NULL) THEN
   RAISE EXCEPTION 'held_predecessor_required'; END IF;
 IF binding IS NULL THEN RETURN NEW; END IF;
 IF NEW.kill_switch IS DISTINCT FROM true OR NEW.execution_enabled IS DISTINCT FROM false OR
    (TG_OP='UPDATE' AND (OLD.kill_switch IS DISTINCT FROM true OR OLD.execution_enabled IS DISTINCT FROM false)) THEN
    RAISE EXCEPTION 'owner_held_policy_requires_disabled_account'; END IF;
 IF NEW.owner_user_id IS NULL OR NEW.policy_id IS NULL OR (binding->>'policyHash' ~ '^[0-9a-f]{64}$') IS NOT TRUE
    OR binding IS DISTINCT FROM jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',NEW.owner_user_id,
          'accountId',NEW.id,'policyId',NEW.policy_id,'policyHash',binding->>'policyHash') THEN
   RAISE EXCEPTION 'owner_held_policy_scope_changed'; END IF;
 PERFORM 1 FROM public.v13_live_money_policy p WHERE p.id=NEW.policy_id AND p.execution_account_id=NEW.id
    AND p.state='APPROVED' AND p.policy_hash=binding->>'policyHash' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'owner_held_policy_scope_changed'; END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.strata_check_owner_held_policy() FROM PUBLIC;
-- 0052 fires only for changes to the HOLD itself, the ID or the owner. Also
-- cover a policy-only reassignment into or out of a class binding.
CREATE TRIGGER champion_policy_id_v2 BEFORE UPDATE OF policy_id ON public.v13_production_account
 FOR EACH ROW WHEN (NEW.policy_id LIKE 'class-v2-%' OR OLD.owner_held_policy->>'policyId' LIKE 'class-v2-%')
 EXECUTE FUNCTION public.strata_check_owner_held_policy();
CREATE ROLE strata_champion_policy_writer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA private,public TO strata_champion_policy_writer;
CREATE TABLE private.strata_class_revocation_v2 (
 policy_id text PRIMARY KEY REFERENCES private.strata_class_review_v2(policy_id),
 owner_id uuid NOT NULL,decision text UNIQUE NOT NULL CHECK(decision ~ '^[a-f0-9]{64}$'),
 evidence jsonb NOT NULL,revoked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK ((evidence->>'owner'=owner_id::text AND evidence->>'previous'=policy_id
  AND evidence->>'confirmation'='REVOKE_CHAMPION_CEILING_V2_KEEP_HOLD' AND evidence->>'aal'='aal2') IS TRUE)
);
CREATE TRIGGER immutable_class_revocation BEFORE UPDATE OR DELETE ON private.strata_class_revocation_v2
 FOR EACH ROW EXECUTE FUNCTION private.strata_immutable_class_receipt();
REVOKE ALL ON private.strata_class_revocation_v2 FROM PUBLIC,anon,authenticated,service_role,strata_direct_review_service,strata_api_runtime;
ALTER TABLE private.strata_class_revocation_v2 ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON private.strata_class_revocation_v2 TO strata_api_runtime;
CREATE POLICY read_class_revocation ON private.strata_class_revocation_v2 FOR SELECT TO strata_api_runtime USING (true);
-- The worker requires a positive match. The same database owner holds both
-- immutable tables and this read-only barrier. Worker RLS cannot hide only
-- the revocation and revive a decision.
CREATE VIEW private.strata_current_class_v2 WITH (security_barrier=true) AS
 SELECT c.policy_id,c.decision FROM private.strata_class_review_v2 c
 WHERE NOT EXISTS(SELECT 1 FROM private.strata_class_revocation_v2 r WHERE r.policy_id=c.policy_id);
REVOKE ALL ON private.strata_current_class_v2 FROM PUBLIC,anon,authenticated,service_role,strata_direct_review_service,strata_api_runtime;
GRANT SELECT ON private.strata_current_class_v2 TO strata_api_runtime;
GRANT SELECT(id,email_confirmed_at,banned_until), UPDATE(id) ON private.strata_runtime_auth_user_v1 TO strata_champion_policy_writer;
GRANT SELECT, UPDATE(id) ON private.strata_direct_review_custody_v1 TO strata_champion_policy_writer;
CREATE POLICY champion_read_v2 ON private.strata_direct_review_custody_v1 FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY champion_write_v2 ON private.strata_direct_review_custody_v1 FOR UPDATE TO strata_champion_policy_writer USING(true) WITH CHECK(false);
CREATE POLICY champion_bound_v2 ON private.strata_direct_review_custody_v1 AS RESTRICTIVE FOR UPDATE TO strata_champion_policy_writer USING(true) WITH CHECK(false);
GRANT SELECT(id,owner_user_id,financial_account_id,provider_connection_id,key_fingerprint,role,revoked_at,verified_at,verification_reason), UPDATE(id) ON private.kalshi_connection_credentials TO strata_champion_policy_writer;
CREATE POLICY champion_read_v2 ON private.kalshi_connection_credentials FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY champion_write_v2 ON private.kalshi_connection_credentials FOR UPDATE TO strata_champion_policy_writer USING(true) WITH CHECK(false);
CREATE POLICY champion_bound_v2 ON private.kalshi_connection_credentials AS RESTRICTIVE FOR UPDATE TO strata_champion_policy_writer USING(true) WITH CHECK(false);
GRANT SELECT(execution_account_id,configured_stake_cents,risk_capital_cents,risk_preset_id,risk_preset_revision), UPDATE(configured_stake_cents) ON public.strata_configured_stake TO strata_champion_policy_writer;
CREATE POLICY champion_read_v2 ON public.strata_configured_stake FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY champion_write_v2 ON public.strata_configured_stake FOR UPDATE TO strata_champion_policy_writer USING(true) WITH CHECK(false);
CREATE POLICY champion_bound_v2 ON public.strata_configured_stake AS RESTRICTIVE FOR UPDATE TO strata_champion_policy_writer USING(true) WITH CHECK(false);
GRANT SELECT(id,owner_user_id,kalshi_connection_id,key_fingerprint,commissioned,subaccount,exchange_index,owner_control_epoch,kill_switch,execution_enabled,blocked_reason,fee_artifact_digest,policy_id,reserved_micros,owner_held_policy), UPDATE(policy_id,owner_held_policy) ON public.v13_production_account TO strata_champion_policy_writer;
CREATE POLICY champion_read_v2 ON public.v13_production_account FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY champion_write_v2 ON public.v13_production_account FOR UPDATE TO strata_champion_policy_writer USING(true) WITH CHECK(kill_switch AND NOT execution_enabled AND reserved_micros=0 AND owner_held_policy IS NOT NULL);
CREATE POLICY champion_bound_v2 ON public.v13_production_account AS RESTRICTIVE FOR UPDATE TO strata_champion_policy_writer USING(true) WITH CHECK(kill_switch AND NOT execution_enabled AND reserved_micros=0 AND owner_held_policy IS NOT NULL);
GRANT SELECT, UPDATE(state), INSERT(id,version,supersedes_policy_id,state,execution_account_id,created_by,strategy_version,strategy_parameter_set_id,strategy_parameter_hash,entry_policy_version,champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_open_positions,max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,require_full_depth,entry_time_in_force,entry_limit_source,policy_hash,approved_by,approved_at) ON public.v13_live_money_policy TO strata_champion_policy_writer;
CREATE POLICY champion_read_v2 ON public.v13_live_money_policy FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY champion_write_v2 ON public.v13_live_money_policy FOR UPDATE TO strata_champion_policy_writer USING(true) WITH CHECK(state='REVOKED');
CREATE POLICY champion_bound_v2 ON public.v13_live_money_policy AS RESTRICTIVE FOR UPDATE TO strata_champion_policy_writer USING(true) WITH CHECK(state='REVOKED');
CREATE POLICY champion_append_v2 ON public.v13_live_money_policy FOR INSERT TO strata_champion_policy_writer WITH CHECK(entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1' AND state='APPROVED');
GRANT SELECT(execution_account_id,state,arm_requested) ON private.kalshi_account_worker_lease TO strata_champion_policy_writer;
CREATE POLICY champion_read_v2 ON private.kalshi_account_worker_lease FOR SELECT TO strata_champion_policy_writer USING(true);
GRANT SELECT(execution_account_id,control_epoch,state) ON private.strata_owner_arm_attempt TO strata_champion_policy_writer;
CREATE POLICY champion_read_v2 ON private.strata_owner_arm_attempt FOR SELECT TO strata_champion_policy_writer USING(true);
GRANT SELECT(account_id) ON private.strata_champion_clear_v2 TO strata_champion_policy_writer;
GRANT SELECT(account_id,quantity_hundredths,basis_micros) ON public.v13_production_position TO strata_champion_policy_writer;
CREATE POLICY champion_read_v2 ON public.v13_production_position FOR SELECT TO strata_champion_policy_writer USING(true);
GRANT SELECT, INSERT(policy_id,account_id,owner_id,predecessor,previous_hash,policy_hash,release_sha,decision,evidence,confirmed_at) ON private.strata_class_review_v2 TO strata_champion_policy_writer;
CREATE POLICY champion_read_v2 ON private.strata_class_review_v2 FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY champion_append_v2 ON private.strata_class_review_v2 FOR INSERT TO strata_champion_policy_writer WITH CHECK(true);
GRANT SELECT, INSERT(policy_id,owner_id,decision,evidence) ON private.strata_class_revocation_v2 TO strata_champion_policy_writer;
CREATE POLICY champion_read_v2 ON private.strata_class_revocation_v2 FOR SELECT TO strata_champion_policy_writer USING(true);
CREATE POLICY champion_append_v2 ON private.strata_class_revocation_v2 FOR INSERT TO strata_champion_policy_writer WITH CHECK(true);
CREATE FUNCTION private.strata_champion_policy_gate_v2(
 p_custody uuid,p_binding jsonb,p_subject uuid,p_account text,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $gate$
DECLARE
 mode text:=p_input->>'action';
 issue boolean:=mode IN ('approve','revoke');
 c private.strata_direct_review_custody_v1%ROWTYPE;
 p public.v13_live_money_policy%ROWTYPE;
 next_row public.v13_live_money_policy%ROWTYPE;
 pair record;
 sha text:=p_binding->>'issuerRevision';
 issued timestamptz:=(p_input->>'issued')::timestamptz;
 at_time timestamptz:=(p_input->>'confirmedAt')::timestamptz;
 next_hash text:=p_input->>'nextHash';
 next_id text;
 proof jsonb;
 fingerprint text;
 action_name text;
 fee_ms integer;
 fee_consent text;
 version_name constant text:='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1';
BEGIN
 IF (session_user='strata_direct_review_service' AND current_user='strata_champion_policy_writer'
   AND current_setting('transaction_isolation')='read committed' AND current_setting('session_replication_role')='origin'
   AND current_setting('transaction_read_only')=CASE WHEN issue THEN 'off' ELSE 'on' END
   AND mode IN ('preview','approve','revoke') AND p_subject IS NOT NULL AND p_account IS NOT NULL
   AND sha ~ '^[0-9a-f]{40}$' AND p_binding->>'mode'='OWNER_ONLY' AND p_input->>'sha'=sha
   AND p_input->>'documentation'=p_binding->>'documentationPolicyDigest'
   AND p_input->>'rules' ~ '^[0-9a-f]{64}$' AND (p_input->>'nonce')::uuid IS NOT NULL
   AND issued<=clock_timestamp() AND issued>clock_timestamp()-interval '120 seconds') IS NOT TRUE THEN RETURN NULL; END IF;
 IF issue THEN
   PERFORM 1 FROM public.v13_production_account a JOIN private.strata_direct_review_custody_v1 w
    ON w.account_id=a.id AND w.owner_user_id=a.owner_user_id
    WHERE w.id=p_custody AND a.id=p_account AND w.owner_user_id=p_subject AND w.service_binding=p_binding
      AND w.revoked_at IS NULL AND w.valid_until>clock_timestamp() FOR UPDATE OF a;
   IF NOT FOUND THEN RETURN NULL; END IF;
   SELECT * INTO STRICT c FROM private.strata_direct_review_custody_v1 WHERE id=p_custody FOR SHARE;
 ELSE
   SELECT * INTO STRICT c FROM private.strata_direct_review_custody_v1 WHERE id=p_custody;
 END IF;
 IF c.service_binding IS DISTINCT FROM p_binding OR c.owner_user_id<>p_subject OR c.account_id<>p_account
   OR c.revoked_at IS NOT NULL OR c.configured_at>issued OR c.valid_until<=clock_timestamp() THEN RETURN NULL; END IF;
 IF issue THEN
   PERFORM 1 FROM private.strata_runtime_auth_user_v1 WHERE id=p_subject FOR SHARE;
   PERFORM 1 FROM private.kalshi_connection_credentials k WHERE k.owner_user_id=p_subject
       AND k.financial_account_id=c.financial_account_id AND k.revoked_at IS NULL
       AND k.role IN ('restricted_execution','verification') FOR SHARE;
   PERFORM 1 FROM public.strata_configured_stake WHERE execution_account_id=p_account FOR SHARE;
   PERFORM 1 FROM public.v13_live_money_policy WHERE execution_account_id=p_account AND state='APPROVED' FOR UPDATE;
 END IF;
 SELECT a.fee_artifact_digest AS fee,a.owner_control_epoch::text AS epoch,a.policy_id AS policy,
   e.id::text AS exec_id,v.id::text AS verify_id,
   extract(epoch FROM e.verified_at)::text AS exec_at,extract(epoch FROM v.verified_at)::text AS verify_at,
   a.owner_held_policy AS held, a.kill_switch AND NOT a.execution_enabled AND a.blocked_reason IS NULL
     AND a.reserved_micros=0 AS disabled
   INTO STRICT pair FROM public.v13_production_account a
   JOIN private.strata_runtime_auth_user_v1 u ON u.id=a.owner_user_id AND u.email_confirmed_at IS NOT NULL
     AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp())
   JOIN private.kalshi_connection_credentials e ON e.owner_user_id=a.owner_user_id AND e.role='restricted_execution'
     AND e.financial_account_id=c.financial_account_id AND e.revoked_at IS NULL AND e.key_fingerprint=a.key_fingerprint
     AND e.verified_at<=clock_timestamp() AND e.verification_reason='credential_verified'
   JOIN private.kalshi_connection_credentials v ON v.owner_user_id=a.owner_user_id AND v.role='verification'
     AND v.financial_account_id=e.financial_account_id AND v.revoked_at IS NULL
     AND v.verified_at<=clock_timestamp() AND v.verification_reason='credential_verified'
   WHERE a.id=p_account AND a.owner_user_id=p_subject AND a.commissioned AND a.subaccount=1 AND a.exchange_index=2
     AND a.kalshi_connection_id=c.financial_account_id AND e.provider_connection_id=c.provider_connection_id
     AND v.provider_connection_id=c.provider_connection_id AND e.key_fingerprint=c.execution_fingerprint
     AND v.key_fingerprint=c.verification_fingerprint AND v.key_fingerprint<>e.key_fingerprint;
 SELECT * INTO STRICT p FROM public.v13_live_money_policy
  WHERE id=pair.policy AND execution_account_id=p_account AND state='APPROVED' AND approved_by=p_subject::text
    AND created_by=approved_by AND champion_selected_by=approved_by;
 IF pair.held IS DISTINCT FROM jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',p_subject,
    'accountId',p_account,'policyId',p.id,'policyHash',p.policy_hash) THEN RETURN NULL; END IF;
 IF p.entry_limit_source='SIGNAL_REFERENCE_OFFER' THEN
   IF pair.disabled IS NOT TRUE OR NOT EXISTS(SELECT 1 FROM public.strata_configured_stake s
          WHERE s.execution_account_id=p_account AND s.configured_stake_cents=1500 AND s.risk_capital_cents=4500
          AND s.risk_preset_id='strata-fixed-15-no-loss-cap-v1' AND s.risk_preset_revision=1)
     OR EXISTS(SELECT 1 FROM private.kalshi_account_worker_lease l WHERE l.execution_account_id=p_account
          AND (l.state IS DISTINCT FROM 'released' OR l.arm_requested IS DISTINCT FROM false))
     OR EXISTS(SELECT 1 FROM private.strata_owner_arm_attempt r WHERE r.execution_account_id=p_account
          AND r.control_epoch=pair.epoch::bigint AND r.state IN ('PREPARING','READY','STARTING','STARTED'))
     OR NOT EXISTS(SELECT FROM private.strata_champion_clear_v2 WHERE account_id=p_account)
     OR encode(sha256(convert_to(pg_get_viewdef('private.strata_champion_clear_v2'::regclass,false),'UTF8')),'hex')
          IS DISTINCT FROM '15f2a36506ea1fab2ed7638507577d64f4d0d06c2b29bccc4fc5bd32efbeb2c3'
     OR EXISTS(SELECT 1 FROM public.v13_production_position z WHERE z.account_id=p_account
          AND (z.quantity_hundredths<>0 OR z.basis_micros<>0)) THEN RETURN NULL; END IF;
   action_name:='approve';
 ELSIF p.entry_limit_source=version_name AND EXISTS(SELECT 1 FROM private.strata_class_review_v2 r
     WHERE r.policy_id=p.id AND r.owner_id=p_subject AND r.policy_hash=p.policy_hash AND r.release_sha=sha
       AND r.account_id=p_account AND r.confirmed_at=p.approved_at) THEN
   action_name:=CASE WHEN EXISTS(SELECT 1 FROM private.strata_class_revocation_v2 WHERE policy_id=p.id)
     THEN 'revoked' ELSE 'revoke' END;
 ELSE RETURN NULL; END IF;
 -- The old cap is part of the locked predecessor. No caller chooses a new limit.
 IF action_name='approve' AND p.max_fee_evidence_age_ms=15000 THEN
   fee_ms:=5000;
   fee_consent:='ACCEPT_CHAMPION_MAX_FEE_EVIDENCE_15000_TO_5000_MS_V1';
 ELSIF p.max_fee_evidence_age_ms BETWEEN 1 AND 5000 THEN
   fee_ms:=p.max_fee_evidence_age_ms;
 ELSE RETURN NULL; END IF;
 IF issue AND (CASE WHEN fee_consent IS NULL THEN NOT (p_input ? 'feeConsent')
                     ELSE p_input->'feeConsent'=to_jsonb(fee_consent) END) IS NOT TRUE THEN RETURN NULL; END IF;
 proof:=jsonb_build_object('version',version_name,'owner',p_subject,'account',p_account,'previous',p.id,
   'hash',p.policy_hash,'sha',sha,'rules',p_input->>'rules','documentation',p_input->>'documentation',
   'diagnostic',p_binding#>>'{diagnostic,receiptDigest}','custody',p_custody,'source',p_binding->>'issuerSourceDigest',
   'feeDigest',pair.fee,'feeVersion',p.fee_policy_version,'formula',p.fee_formula_version,
   'champion',p.strategy_parameter_set_id,'parameters',p.strategy_parameter_hash,'brtiMs',3000,
   'quoteMs',p.max_quote_age_ms,'previousFeeMs',p.max_fee_evidence_age_ms,
   'feeMs',fee_ms,'feeConsent',fee_consent,'scoutMicros',520000,'confirmMicros',530000,
   'observedOffer','IMMUTABLE_QUALIFICATION','sizing','WORST_PRICE_ALL_IN','timeInForce','IOC',
   'native','ONE_DISTINCT_SIGNED_TERMINAL_ZERO_SAME_CLASS','hold','HOLD_TO_SETTLEMENT_V1',
   'entryCents',1500,'capitalCents',4500,'connection',c.financial_account_id,'provider',c.provider_connection_id,
   'epoch',pair.epoch,'executionId',pair.exec_id,'verificationId',pair.verify_id,'executionAt',pair.exec_at,
   'verificationAt',pair.verify_at,'execution',c.execution_fingerprint,'verification',c.verification_fingerprint,
   'confirmation',CASE WHEN action_name='approve' THEN 'APPROVE_CHAMPION_CEILING_V2_WITH_HOLD'
      ELSE 'REVOKE_CHAMPION_CEILING_V2_KEEP_HOLD' END,
   'issued',p_input->>'issued','nonce',p_input->>'nonce','aal','aal2','action',action_name);
 fingerprint:=encode(sha256(convert_to(proof::text,'UTF8')),'hex');
 IF NOT issue THEN
   RETURN jsonb_build_object('policy',to_jsonb(p),'fee',pair.fee,'digest',fingerprint,'action',action_name,
     'previousFeeMs',p.max_fee_evidence_age_ms,'feeMs',fee_ms,'feeConsent',fee_consent);
 END IF;
 IF (mode=action_name AND p_input->>'digest'=fingerprint AND p_input->>'confirmation'=proof->>'confirmation'
     AND issued<=at_time AND issued>clock_timestamp()-interval '120 seconds' AND at_time<=clock_timestamp()
     AND at_time>clock_timestamp()-interval '10 seconds' AND c.valid_until>clock_timestamp()) IS NOT TRUE THEN RETURN NULL; END IF;
 IF mode='revoke' THEN
   INSERT INTO private.strata_class_revocation_v2(policy_id,owner_id,decision,evidence)
     VALUES(p.id,p_subject,fingerprint,proof);
   RETURN jsonb_build_object('digest',fingerprint,'revoked',true,'id',p.id);
 END IF;
 next_id:='class-v2-'||sha||'-'||fingerprint;
 INSERT INTO private.strata_class_review_v2
   (policy_id,account_id,owner_id,predecessor,previous_hash,policy_hash,release_sha,decision,evidence,confirmed_at)
   VALUES (next_id,p_account,p_subject,p.id,p.policy_hash,next_hash,sha,fingerprint,proof,at_time);
 UPDATE public.v13_live_money_policy SET state='REVOKED' WHERE id=p.id AND state='APPROVED' AND policy_hash=p.policy_hash;
 IF NOT FOUND THEN RAISE EXCEPTION 'predecessor_changed'; END IF;
 INSERT INTO public.v13_live_money_policy
       (id,version,supersedes_policy_id,state,execution_account_id,created_by,
        strategy_version,strategy_parameter_set_id,strategy_parameter_hash,entry_policy_version,
        champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
        capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_open_positions,
        max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,
        fee_policy_version,fee_source_url,fee_formula_version,require_full_depth,
        entry_time_in_force,entry_limit_source,policy_hash,approved_by,approved_at)
       SELECT next_id,version+1,id,'APPROVED',execution_account_id,created_by,
        strategy_version,strategy_parameter_set_id,strategy_parameter_hash,entry_policy_version,
        champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
        capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_open_positions,
        max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,fee_ms,
        fee_policy_version,fee_source_url,fee_formula_version,require_full_depth,
        entry_time_in_force,version_name,next_hash,approved_by,at_time FROM public.v13_live_money_policy
        WHERE id=p.id AND state='REVOKED' RETURNING * INTO STRICT next_row;
 UPDATE public.v13_production_account SET policy_id=next_id,
   owner_held_policy=owner_held_policy||jsonb_build_object('policyId',next_id,'policyHash',next_hash)
   WHERE id=p_account AND policy_id=p.id AND kill_switch AND NOT execution_enabled;
 IF NOT FOUND THEN RAISE EXCEPTION 'hold_transition_failed'; END IF;
 RETURN jsonb_build_object('digest',fingerprint,'policy',to_jsonb(next_row),'id',next_id);
END;
$gate$;
DO $ownership$
BEGIN
 IF session_user='postgres' THEN
   IF pg_has_role(current_user,'strata_champion_policy_writer','SET')
      OR pg_has_role(current_user,'strata_champion_policy_writer','USAGE')
   THEN RAISE EXCEPTION 'unexpected_writer_membership'; END IF;
   GRANT strata_champion_policy_writer TO postgres WITH SET TRUE, INHERIT FALSE;
 END IF;
END $ownership$;
GRANT CREATE ON SCHEMA private TO strata_champion_policy_writer;
REVOKE ALL ON FUNCTION private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,strata_direct_review_service;
ALTER FUNCTION private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb) OWNER TO strata_champion_policy_writer;
REVOKE CREATE ON SCHEMA private FROM strata_champion_policy_writer;
SET LOCAL ROLE strata_champion_policy_writer;
GRANT EXECUTE ON FUNCTION private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb) TO strata_direct_review_service;
RESET ROLE;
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
COMMIT;
