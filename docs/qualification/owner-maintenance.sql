-- Standalone maintenance bridge, before the price migration. One atomic install.
-- Use a controlled schema owner. No identity, settings or receipts are seeded.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='12s';
DO $$
BEGIN
 IF current_user<>session_user OR current_user='strata_api_runtime'
    OR current_setting('server_version_num')::int/10000<>17
    OR current_setting('session_replication_role')<>'origin'
    OR NOT pg_try_advisory_xact_lock(72521347)
    OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='strata_api_runtime'
          AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcanlogin)
 THEN RAISE EXCEPTION 'maintenance_install_scope_refused'; END IF;
END $$;
-- The installer proof is copied exactly, except for the two control flags
-- which are the purpose of the pin. Pending or contradictory history blocks.
CREATE VIEW private.strata_maintenance_flat_v1 WITH (security_barrier=true,security_invoker=false) AS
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
 WHERE a.blocked_reason IS NULL AND a.reserved_micros=0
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

REVOKE ALL ON private.strata_maintenance_flat_v1 FROM PUBLIC,anon,authenticated,service_role,strata_direct_review_service,strata_api_runtime;
GRANT SELECT(account_id) ON private.strata_maintenance_flat_v1 TO strata_api_runtime;

-- Append-only technical freeze. Only the installer can operate it. Opening
-- the window cannot disarm, disable a lease, or supply an owner's decision.
CREATE TABLE private.strata_maintenance_window_v1(
 n bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 window_id uuid NOT NULL,
 phase text NOT NULL CHECK(phase IN ('PIN','RELEASE','CLOSED')),
 bridge_sha text NOT NULL CHECK(bridge_sha ~ '^[a-f0-9]{40}$'),
 target_sha text NOT NULL CHECK(target_sha ~ '^[a-f0-9]{40}$' AND bridge_sha<>target_sha),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(window_id,phase)
);
REVOKE ALL ON private.strata_maintenance_window_v1 FROM PUBLIC,anon,authenticated,service_role,strata_direct_review_service,strata_api_runtime;
GRANT SELECT ON private.strata_maintenance_window_v1 TO strata_api_runtime;

-- The serial changes on every technical transition. Lock-only privilege on a
-- constant key lets a pre-existing serializable or repeatable-read transaction
-- detect its stale snapshot. RLS rejects even an update to the same value.
CREATE TABLE private.strata_maintenance_serial_v1 (
 singleton boolean PRIMARY KEY CHECK(singleton), generation bigint NOT NULL
);
INSERT INTO private.strata_maintenance_serial_v1 VALUES(true,0);
ALTER TABLE private.strata_maintenance_serial_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_maintenance_serial_v1 FROM PUBLIC,anon,authenticated,service_role,strata_direct_review_service,strata_api_runtime;
GRANT SELECT,UPDATE(singleton) ON private.strata_maintenance_serial_v1 TO strata_api_runtime;
CREATE POLICY serial_read ON private.strata_maintenance_serial_v1 FOR SELECT TO strata_api_runtime USING(true);
CREATE POLICY serial_lock ON private.strata_maintenance_serial_v1 FOR UPDATE TO strata_api_runtime USING(true) WITH CHECK(false);
CREATE POLICY serial_no_write ON private.strata_maintenance_serial_v1 AS RESTRICTIVE FOR UPDATE TO strata_api_runtime USING(true) WITH CHECK(false);
CREATE TABLE private.strata_owner_maintenance_v1 (
 request_id uuid PRIMARY KEY,
 window_id uuid NOT NULL,
 owner_user_id uuid NOT NULL,
 execution_account_id text NOT NULL,
 action text NOT NULL CHECK(action IN ('PIN','RELEASE')),
 prior_pin uuid REFERENCES private.strata_owner_maintenance_v1(request_id),
 release_sha text NOT NULL CHECK(release_sha ~ '^[a-f0-9]{40}$'),
 target_sha text NOT NULL CHECK(target_sha ~ '^[a-f0-9]{40}$'),
 scope_digest text NOT NULL CHECK(scope_digest ~ '^[a-f0-9]{64}$'),
 proof_digest text NOT NULL CHECK(proof_digest ~ '^[a-f0-9]{64}$'),
 decision_digest text NOT NULL CHECK(decision_digest ~ '^[a-f0-9]{64}$'),
 epoch bigint NOT NULL CHECK(epoch>0),
 revision bigint NOT NULL CHECK(revision>0),
 worker_fence bigint NOT NULL CHECK(worker_fence>=0),
 signed_at timestamptz NOT NULL,
 issued_at timestamptz NOT NULL,
 deadline timestamptz NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 trading_authorized boolean NOT NULL DEFAULT false CHECK(NOT trading_authorized),
 CHECK((action='PIN')=(prior_pin IS NULL)),
 CHECK(isfinite(signed_at) AND isfinite(issued_at) AND isfinite(deadline)
       AND issued_at<=signed_at AND deadline>signed_at AND deadline<=issued_at+interval '120 seconds'),
 UNIQUE(execution_account_id,epoch), UNIQUE(prior_pin)
);
ALTER TABLE private.strata_owner_maintenance_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_owner_maintenance_v1 FROM PUBLIC,anon,authenticated,service_role,strata_direct_review_service,strata_api_runtime;
GRANT SELECT, INSERT(request_id,window_id,owner_user_id,execution_account_id,action,prior_pin,release_sha,target_sha,
 scope_digest,proof_digest,decision_digest,epoch,revision,worker_fence,signed_at,issued_at,deadline)
 ON private.strata_owner_maintenance_v1 TO strata_api_runtime;
CREATE POLICY read_maintenance ON private.strata_owner_maintenance_v1 FOR SELECT TO strata_api_runtime USING(true);
CREATE POLICY append_maintenance ON private.strata_owner_maintenance_v1 FOR INSERT TO strata_api_runtime
 WITH CHECK(NOT trading_authorized AND current_user=session_user AND pg_has_role(session_user,'strata_api_runtime','USAGE')
  AND NOT EXISTS(SELECT FROM pg_roles p WHERE pg_has_role(session_user,p.oid,'SET')
      AND (p.rolsuper OR p.rolbypassrls OR p.rolcreaterole OR p.rolreplication
           OR p.rolname IN ('strata_direct_review_service','strata_direct_review_writer','strata_champion_policy_writer'))));

-- Explicit technical phase transitions under separate operator authorization.
-- No grants to a web, worker or issuer identity. Even on abandonment the
-- release phase requires each owner to remove their own maintenance pin.
CREATE FUNCTION private.strata_maintenance_phase_v1(p_id uuid,p_phase text,p_bridge text,p_target text)
 RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off
 SET lock_timeout='1500ms' SET statement_timeout='10s' AS $$
DECLARE prior private.strata_maintenance_window_v1%ROWTYPE;
BEGIN
 IF current_user<>session_user OR current_setting('transaction_isolation')<>'read committed'
    OR current_setting('session_replication_role')<>'origin' OR NOT pg_try_advisory_xact_lock(72521347)
    OR NOT pg_try_advisory_xact_lock(72521348)
    OR NOT EXISTS(SELECT FROM pg_class WHERE oid='private.strata_maintenance_window_v1'::regclass
        AND relowner=current_user::regrole)
 THEN RAISE EXCEPTION 'maintenance_operator_unavailable'; END IF;
 LOCK TABLE public.v13_production_account,private.kalshi_account_worker_lease,private.strata_owner_arm_attempt,
   public.v13_production_intent,public.v13_production_position,private.strata_emergency_exit_reservations,
   private.strata_owner_maintenance_v1,private.strata_maintenance_window_v1 IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO prior FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1;
 IF ((p_phase='PIN' AND (prior.phase IS NULL OR prior.phase='CLOSED')) OR
   (prior.window_id=p_id AND p_bridge=prior.bridge_sha AND p_target=prior.target_sha AND
     ((p_phase='RELEASE' AND prior.phase='PIN') OR (p_phase='CLOSED' AND prior.phase='RELEASE')))) IS NOT TRUE
 THEN RAISE EXCEPTION 'maintenance_window_changed'; END IF;
 IF EXISTS(SELECT FROM public.v13_production_account a WHERE NOT EXISTS
        (SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id))
    OR EXISTS(SELECT FROM private.kalshi_account_worker_lease WHERE state IS DISTINCT FROM 'released' OR arm_requested IS DISTINCT FROM false)
    OR EXISTS(SELECT FROM private.strata_owner_arm_attempt r JOIN public.v13_production_account a
         ON r.execution_account_id=a.id AND r.control_epoch=a.owner_control_epoch
          WHERE r.state IN ('PREPARING','READY','STARTING','STARTED'))
    OR EXISTS(SELECT FROM private.strata_owner_maintenance_v1 m WHERE m.action='PIN'
         AND NOT EXISTS(SELECT FROM private.strata_owner_maintenance_v1 r WHERE r.prior_pin=m.request_id)
         AND (p_phase<>'RELEASE' OR m.window_id<>p_id))
 THEN RAISE EXCEPTION 'maintenance_unresolved'; END IF;
 INSERT INTO private.strata_maintenance_window_v1(window_id,phase,bridge_sha,target_sha)
   VALUES(p_id,p_phase,p_bridge,p_target);
 UPDATE private.strata_maintenance_serial_v1 SET generation=generation+1 WHERE singleton;
 IF NOT FOUND THEN RAISE EXCEPTION 'maintenance_serial_missing'; END IF;
END $$;
REVOKE ALL ON FUNCTION private.strata_maintenance_phase_v1(uuid,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role,strata_direct_review_service,strata_api_runtime;

-- Never grant an account write via this trigger. Use the same restricted API
-- session and its existing account control permissions. Lock account first.
CREATE FUNCTION private.strata_pin_apply_v1() RETURNS trigger LANGUAGE plpgsql
 SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE prior private.strata_owner_maintenance_v1%ROWTYPE;
BEGIN
 IF NOT pg_has_role(session_user,'strata_api_runtime','USAGE') OR current_user<>session_user OR
    current_setting('transaction_isolation')<>'read committed' THEN
   RAISE EXCEPTION 'maintenance_session_refused'; END IF;
 PERFORM pg_advisory_xact_lock_shared(72521348);
 IF NOT EXISTS(SELECT FROM (SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) w
    WHERE w.window_id=NEW.window_id AND w.phase=NEW.action AND w.target_sha=NEW.target_sha
    AND (NEW.release_sha=w.bridge_sha OR (NEW.action='RELEASE' AND NEW.release_sha=w.target_sha)))
 THEN RAISE EXCEPTION 'maintenance_window_changed'; END IF;
 PERFORM 1 FROM public.v13_production_account a WHERE a.id=NEW.execution_account_id
   AND a.owner_user_id=NEW.owner_user_id AND a.commissioned AND a.blocked_reason IS NULL
   AND a.reserved_micros=0 AND a.owner_control_epoch=NEW.epoch-1 AND a.revision=NEW.revision-1
   AND (NEW.action='PIN' OR (NOT a.execution_enabled AND a.kill_switch)) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'maintenance_account_changed'; END IF;
 SELECT * INTO prior FROM private.strata_owner_maintenance_v1
  WHERE execution_account_id=NEW.execution_account_id AND request_id<>NEW.request_id ORDER BY epoch DESC LIMIT 1;
 IF (NEW.action='PIN' AND prior.action='PIN') OR
    (NEW.action='RELEASE' AND (prior.action IS DISTINCT FROM 'PIN' OR prior.request_id IS DISTINCT FROM NEW.prior_pin
     OR prior.window_id IS DISTINCT FROM NEW.window_id OR prior.owner_user_id IS DISTINCT FROM NEW.owner_user_id OR prior.target_sha IS DISTINCT FROM NEW.target_sha
     OR NEW.release_sha NOT IN (prior.target_sha,prior.release_sha))) OR prior.epoch>=NEW.epoch
 THEN RAISE EXCEPTION 'maintenance_pin_changed'; END IF;
 PERFORM 1 FROM private.kalshi_account_worker_lease w
  WHERE w.execution_account_id=NEW.execution_account_id AND w.owner_user_id=NEW.owner_user_id
    AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill AND w.fencing_token=NEW.worker_fence
  FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT FROM private.strata_owner_arm_attempt r WHERE r.execution_account_id=NEW.execution_account_id
    AND r.control_epoch=NEW.epoch-1 AND r.state IN ('PREPARING','READY','STARTING','STARTED'))
 THEN RAISE EXCEPTION 'maintenance_control_changed'; END IF;
 IF NOT EXISTS(SELECT FROM private.strata_maintenance_flat_v1 WHERE account_id=NEW.execution_account_id)
 THEN RAISE EXCEPTION 'maintenance_unresolved'; END IF;
 UPDATE public.v13_production_account SET execution_enabled=false,kill_switch=true,
   owner_control_epoch=NEW.epoch,revision=NEW.revision
  WHERE id=NEW.execution_account_id AND owner_user_id=NEW.owner_user_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'maintenance_write_refused'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER maintenance_apply AFTER INSERT ON private.strata_owner_maintenance_v1
 FOR EACH ROW EXECUTE FUNCTION private.strata_pin_apply_v1();

-- Include time spent waiting for locks and deferred work. No stale receipt
-- survives a late failure. No provider I/O is permitted under these locks.
CREATE FUNCTION private.strata_pin_deadline_v1() RETURNS trigger LANGUAGE plpgsql
 SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF clock_timestamp()<NEW.signed_at OR clock_timestamp()>=NEW.deadline
  OR clock_timestamp()>NEW.signed_at+interval '5 seconds'
 THEN RAISE EXCEPTION 'maintenance_decision_expired'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER maintenance_deadline AFTER INSERT ON private.strata_owner_maintenance_v1
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.strata_pin_deadline_v1();

-- Older writers must also honor a pin. The phase command locks each protected
-- relation against writers. A stale serializable snapshot fails on the serial
-- row before it can miss an active phase. Never gate STOP, exits or accounting.
CREATE FUNCTION private.strata_pin_fence_v1() RETURNS trigger LANGUAGE plpgsql
 SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE k text; pinned boolean;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
   PERFORM 1 FROM private.strata_maintenance_serial_v1 WHERE singleton FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'maintenance_serial_missing'; END IF;
 END IF;
 IF TG_TABLE_NAME='v13_production_account' THEN k:=NEW.id;
 ELSIF TG_TABLE_NAME='v13_production_intent' THEN k:=NEW.account_id;
 ELSE k:=NEW.execution_account_id; END IF;
 IF (SELECT phase FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) IN ('PIN','RELEASE')
 THEN RAISE EXCEPTION 'owner_maintenance_pinned'; END IF;
 SELECT action='PIN' INTO pinned FROM private.strata_owner_maintenance_v1
  WHERE execution_account_id=k ORDER BY epoch DESC LIMIT 1;
 IF pinned THEN RAISE EXCEPTION 'owner_maintenance_pinned'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER maintenance_enable BEFORE UPDATE OF execution_enabled,kill_switch ON public.v13_production_account
 FOR EACH ROW WHEN (NEW.execution_enabled OR NOT NEW.kill_switch) EXECUTE FUNCTION private.strata_pin_fence_v1();
CREATE TRIGGER maintenance_claim BEFORE INSERT ON private.kalshi_account_worker_lease
 FOR EACH ROW WHEN (NEW.state='owned' OR NEW.arm_requested) EXECUTE FUNCTION private.strata_pin_fence_v1();
CREATE TRIGGER maintenance_reclaim BEFORE UPDATE OF state,arm_requested,holder_id ON private.kalshi_account_worker_lease
 FOR EACH ROW WHEN (NEW.arm_requested OR (NEW.state='owned' AND
   (OLD.state IS DISTINCT FROM 'owned' OR NEW.holder_id IS DISTINCT FROM OLD.holder_id)))
 EXECUTE FUNCTION private.strata_pin_fence_v1();
CREATE TRIGGER maintenance_arm BEFORE INSERT OR UPDATE OF state ON private.strata_owner_arm_attempt
 FOR EACH ROW WHEN (NEW.state IN ('PREPARING','READY','STARTING','STARTED')) EXECUTE FUNCTION private.strata_pin_fence_v1();
CREATE TRIGGER maintenance_entry BEFORE INSERT OR UPDATE OF state ON public.v13_production_intent
 FOR EACH ROW WHEN (NEW.kind='ENTRY' AND NEW.state IN ('PREPARED','DISPATCHED')) EXECUTE FUNCTION private.strata_pin_fence_v1();
REVOKE ALL ON FUNCTION private.strata_pin_apply_v1(), private.strata_pin_deadline_v1(), private.strata_pin_fence_v1()
 FROM PUBLIC,anon,authenticated,service_role,strata_direct_review_service,strata_api_runtime;
COMMIT;
