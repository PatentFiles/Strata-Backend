-- Standalone PG17 migration, after owner-maintenance.sql. No startup hook,
-- no enrollment, login activation, control writes or owner decisions here.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='5s';
SET LOCAL row_security=off;
DO $$
BEGIN
 IF (session_user='postgres' AND current_user=session_user AND current_database()='postgres'
   AND current_setting('server_version_num')::int/10000=17
   AND current_setting('session_replication_role')='origin'
   AND EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolcreaterole AND NOT rolsuper)
   AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
   AND EXISTS(SELECT FROM pg_class WHERE oid='private.strata_maintenance_window_v1'::regclass AND relowner=current_user::regrole)
   AND (SELECT count(*) FROM pg_trigger WHERE tgfoid='private.strata_pin_fence_v1()'::regprocedure AND tgenabled IN ('O','A'))=5
   AND pg_try_advisory_xact_lock(72521347) AND pg_try_advisory_xact_lock(72521348)
   AND NOT EXISTS(SELECT FROM (SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) x WHERE x.phase<>'CLOSED')
   AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname='strata_maintenance_observer')) IS NOT TRUE
 THEN RAISE EXCEPTION 'shared_install_scope_refused'; END IF;
END $$;
CREATE ROLE strata_maintenance_observer NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;
GRANT USAGE ON SCHEMA private TO strata_maintenance_observer;

-- Fixed by the release operator after independent provider build verification.
-- Inserting a plan cannot open a window, issue consent or enable a worker.
CREATE TABLE private.strata_drain_plan_v1(
 window_id uuid PRIMARY KEY, bridge_sha text NOT NULL CHECK(bridge_sha ~ '^[a-f0-9]{40}$'),
 target_sha text NOT NULL CHECK(target_sha ~ '^[a-f0-9]{40}$' AND target_sha<>bridge_sha),
 bridge_tree text NOT NULL CHECK(bridge_tree ~ '^[a-f0-9]{40}$'),
 target_tree text NOT NULL CHECK(target_tree ~ '^[a-f0-9]{40}$'),
 planned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(window_id,bridge_sha,target_sha,bridge_tree,target_tree)
);
CREATE TABLE private.strata_drain_observation_v1(
 id uuid PRIMARY KEY,window_id uuid NOT NULL,bridge_sha text NOT NULL,target_sha text NOT NULL,
 bridge_tree text NOT NULL,target_tree text NOT NULL,generation bigint NOT NULL CHECK(generation>0),
 account_count integer NOT NULL CHECK(account_count>0),oldest_observation timestamptz NOT NULL,
 observed_digest text NOT NULL UNIQUE CHECK(observed_digest ~ '^[a-f0-9]{64}$'),
 scope_digest text NOT NULL CHECK(scope_digest ~ '^[a-f0-9]{64}$'),
 FOREIGN KEY(window_id,bridge_sha,target_sha,bridge_tree,target_tree)
  REFERENCES private.strata_drain_plan_v1(window_id,bridge_sha,target_sha,bridge_tree,target_tree)
);
ALTER TABLE private.strata_drain_observation_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_drain_plan_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_drain_observation_v1,private.strata_drain_plan_v1 FROM PUBLIC,anon,authenticated,
 service_role,strata_api_runtime,strata_direct_review_service,strata_direct_review_writer,strata_maintenance_observer;
GRANT INSERT ON private.strata_drain_observation_v1 TO strata_maintenance_observer;
CREATE POLICY signed_observation ON private.strata_drain_observation_v1 FOR INSERT TO strata_maintenance_observer
 WITH CHECK(session_user=current_user AND current_user='strata_maintenance_observer' AND current_setting('role')='none');

-- Window phase and generation are locked and checked separately so RELEASE
-- and CLOSED do not invalidate the post-disable seal.
-- Change detector only, never a substitute for authenticated venue history.
-- Include tuple versions so restoring old values cannot restore an old proof.
-- Hash together the complete fixed-table census, never a query or raw row from a caller.
CREATE FUNCTION private.strata_drain_scope_v1() RETURNS text
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM public.v13_production_account),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.kalshi_account_worker_lease),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.strata_owner_arm_attempt),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM public.v13_production_intent),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM public.v13_production_position),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.strata_emergency_exit_reservations),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.strata_owner_maintenance_v1),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM public.v13_live_money_policy),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.strata_protective_exit_local_no_send),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.strata_economic_exit_discharge),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.strata_economic_settlement_receipt),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM public.v13_production_event),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.strata_economic_exit_discharge_cancel),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.strata_economic_settlement_cancel),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.strata_direct_rounding_authority),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM public.v13_production_observation),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM public.strata_configured_stake),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.strata_manual_profit_withdrawals),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.strata_auto_withdrawal_maintenance),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.kalshi_owner_shard_allocations),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.kalshi_owner_pilot_transfers),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.kalshi_owner_topups),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.kalshi_connection_credentials),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM private.provider_connections),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM public.financial_accounts),
  (SELECT encode(sha256(convert_to(coalesce(string_agg(xmin::text||'/'||ctid::text,',' ORDER BY ctid),''),'UTF8')),'hex') FROM auth.users WHERE id IN (SELECT owner_user_id FROM public.v13_production_account))
 )::text,'UTF8')),'hex')
$$;
REVOKE ALL ON FUNCTION private.strata_drain_scope_v1() FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_direct_review_service,strata_direct_review_writer;
GRANT EXECUTE ON FUNCTION private.strata_drain_scope_v1() TO strata_maintenance_observer;

CREATE TABLE private.strata_disable_receipt_v1 (
 observation_id uuid NOT NULL UNIQUE REFERENCES private.strata_drain_observation_v1(id),
 bridge_tree text NOT NULL,target_tree text NOT NULL,
 window_id uuid PRIMARY KEY, bridge_sha text NOT NULL, target_sha text NOT NULL,
 generation bigint NOT NULL UNIQUE, account_count int NOT NULL CHECK(account_count>0),
 post_scope_digest text NOT NULL CHECK(post_scope_digest ~ '^[a-f0-9]{64}$'),
 fences jsonb NOT NULL, observed_digest text NOT NULL CHECK(observed_digest ~ '^[a-f0-9]{64}$'),
 oldest_observation timestamptz NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 operator_name name NOT NULL DEFAULT session_user,
 CHECK(bridge_sha<>target_sha AND oldest_observation BETWEEN recorded_at-interval '5 seconds' AND recorded_at)
);
ALTER TABLE private.strata_disable_receipt_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_disable_receipt_v1 FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_direct_review_service,strata_direct_review_writer;

CREATE FUNCTION private.strata_disable_deadline_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF clock_timestamp()>NEW.oldest_observation+interval '5 seconds' OR clock_timestamp()<NEW.oldest_observation
    OR NOT EXISTS(SELECT FROM private.strata_maintenance_serial_v1 WHERE singleton AND generation=NEW.generation)
 THEN RAISE EXCEPTION 'shared_disable_commit_expired'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER disable_receipt_deadline AFTER INSERT ON private.strata_disable_receipt_v1
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.strata_disable_deadline_v1();
REVOKE ALL ON FUNCTION private.strata_disable_deadline_v1() FROM PUBLIC,anon,authenticated,
 service_role,strata_direct_review_service,strata_direct_review_writer,strata_api_runtime;

-- Activated transactionally. Unconditional guards on final rows cannot be
-- fooled by an earlier snapshot, RLS, stale session flags or a worker restart.
CREATE FUNCTION private.strata_disable_guard_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'shared_disable_history'; END IF;
 IF TG_TABLE_NAME='v13_production_account' THEN
   IF TG_OP='INSERT' OR NEW.execution_enabled IS DISTINCT FROM false OR NEW.kill_switch IS DISTINCT FROM true
      OR (NEW.id,NEW.owner_user_id) IS DISTINCT FROM (OLD.id,OLD.owner_user_id)
      OR NEW.owner_control_epoch<OLD.owner_control_epoch OR NEW.revision<OLD.revision
   THEN RAISE EXCEPTION 'shared_disable_account'; END IF;
 ELSIF TG_TABLE_NAME='kalshi_account_worker_lease' THEN
   IF TG_OP='INSERT' OR NEW.arm_requested IS DISTINCT FROM false
      OR ((NEW.state='released' AND NOT NEW.account_kill AND NOT OLD.account_kill)
          OR (NEW.state='killed' AND NEW.account_kill)) IS NOT TRUE
      OR NEW.fencing_token<OLD.fencing_token
      OR (NEW.execution_account_id,NEW.owner_user_id,NEW.holder_id) IS DISTINCT FROM
         (OLD.execution_account_id,OLD.owner_user_id,OLD.holder_id)
   THEN RAISE EXCEPTION 'shared_disable_claim'; END IF;
 ELSIF TG_TABLE_NAME='strata_owner_arm_attempt' THEN
   IF NEW.state IN ('PREPARING','READY','STARTING','STARTED') THEN RAISE EXCEPTION 'shared_disable_arm'; END IF;
 ELSIF TG_TABLE_NAME='v13_production_intent' THEN
   IF NEW.kind='ENTRY' AND NEW.state IN ('PREPARED','DISPATCHED') THEN RAISE EXCEPTION 'shared_disable_entry'; END IF;
 ELSIF TG_TABLE_NAME='strata_owner_maintenance_v1' THEN
   IF TG_NARGS<>0 OR EXISTS(SELECT FROM private.strata_disable_receipt_v1 d WHERE d.window_id=NEW.window_id)
   THEN RAISE EXCEPTION 'shared_disable_no_owner_receipts'; END IF;
 ELSE RAISE EXCEPTION 'shared_disable_unexpected_relation';
 END IF;
 RETURN NEW;
END $$;

-- Use the existing PIN phase and serial. Freeze all proof inputs before
-- rereading restricted scopes. Caller rolls back on any uncertainty.
CREATE FUNCTION private.strata_disable_lock_v1(p_id uuid,p_bridge text,p_target text,p_generation bigint)
 RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off
 SET lock_timeout='1200ms' AS $$
BEGIN
 IF (session_user IN ('postgres','strata_maintenance_observer') AND current_user='postgres'
   AND current_setting('role')='none' AND current_database()='postgres'
   AND current_setting('transaction_isolation')='read committed'
   AND current_setting('session_replication_role')='origin'
   AND pg_try_advisory_xact_lock(72521347) AND pg_try_advisory_xact_lock(72521348)
   AND pg_try_advisory_xact_lock(hashtextextended('strata:owner-review-install:v1',0))
   AND EXISTS(SELECT FROM pg_class WHERE oid='private.strata_maintenance_window_v1'::regclass AND relowner=current_user::regrole))
    IS NOT TRUE THEN RAISE EXCEPTION 'shared_disable_operator_unavailable'; END IF;
 LOCK TABLE public.v13_production_account,private.kalshi_account_worker_lease,private.strata_owner_arm_attempt,
  public.v13_production_intent,public.v13_production_position,private.strata_emergency_exit_reservations,
  private.strata_owner_maintenance_v1,private.strata_maintenance_window_v1,public.v13_live_money_policy,
  private.strata_protective_exit_local_no_send,private.strata_economic_exit_discharge,
  private.strata_economic_settlement_receipt,public.v13_production_event,
  private.strata_economic_exit_discharge_cancel,private.strata_economic_settlement_cancel,
  private.strata_direct_rounding_authority,public.v13_production_observation,public.strata_configured_stake,
  private.strata_manual_profit_withdrawals,private.strata_auto_withdrawal_maintenance,
  private.kalshi_owner_shard_allocations,private.kalshi_owner_pilot_transfers,private.kalshi_owner_topups,
  private.kalshi_connection_credentials,private.provider_connections,public.financial_accounts,auth.users
  IN SHARE ROW EXCLUSIVE MODE;
 PERFORM FROM private.strata_maintenance_serial_v1 WHERE singleton AND generation=p_generation FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT FROM private.strata_disable_receipt_v1 WHERE window_id=p_id OR generation>=p_generation)
    OR NOT EXISTS(SELECT FROM (SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) w
       WHERE (w.window_id,w.phase,w.bridge_sha,w.target_sha)=(p_id,'PIN',p_bridge,p_target))
    OR EXISTS(SELECT FROM private.strata_owner_maintenance_v1 WHERE window_id=p_id)
    OR EXISTS(SELECT FROM private.strata_owner_maintenance_v1 m WHERE m.action='PIN'
      AND NOT EXISTS(SELECT FROM private.strata_owner_maintenance_v1 r WHERE r.prior_pin=m.request_id))
 THEN RAISE EXCEPTION 'shared_disable_scope_changed'; END IF;
END $$;


-- No client endpoint. Only the separately authenticated read-only venue
-- observer may deposit evidence. Recompute the scope under operator locks.
CREATE FUNCTION private.strata_drain_check_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off SET lock_timeout='1200ms' AS $$
BEGIN
 IF (session_user='strata_maintenance_observer' AND current_setting('role')='none'
     AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcanlogin
       AND NOT (rolsuper OR rolinherit OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
     AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=session_user::regrole OR
       (roleid=session_user::regrole AND (inherit_option OR set_option OR member<>'postgres'::regrole)))) IS NOT TRUE
 THEN RAISE EXCEPTION 'shared_observer_role_changed'; END IF;
 PERFORM private.strata_disable_lock_v1(NEW.window_id,NEW.bridge_sha,NEW.target_sha,NEW.generation);
 IF NEW.oldest_observation NOT BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp()
    OR NEW.account_count IS DISTINCT FROM (SELECT count(*) FROM public.v13_production_account)
    OR NEW.scope_digest IS DISTINCT FROM private.strata_drain_scope_v1()
 THEN RAISE EXCEPTION 'shared_observation_changed'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.strata_drain_check_v1() FROM PUBLIC,anon,authenticated,service_role,
 strata_direct_review_service,strata_direct_review_writer,strata_api_runtime,strata_maintenance_observer;
CREATE TRIGGER check_observation BEFORE INSERT ON private.strata_drain_observation_v1
 FOR EACH ROW EXECUTE FUNCTION private.strata_drain_check_v1();

CREATE FUNCTION private.strata_drain_expiry_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.oldest_observation NOT BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp()
 THEN RAISE EXCEPTION 'shared_observation_commit_expired'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.strata_drain_expiry_v1() FROM PUBLIC,anon,authenticated,service_role,
 strata_direct_review_service,strata_direct_review_writer,strata_api_runtime,strata_maintenance_observer;
CREATE CONSTRAINT TRIGGER drain_expiry AFTER INSERT ON private.strata_drain_observation_v1
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.strata_drain_expiry_v1();

CREATE FUNCTION private.strata_retain_drain_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'shared_evidence_is_immutable'; END $$;
REVOKE ALL ON FUNCTION private.strata_retain_drain_v1() FROM PUBLIC,anon,authenticated,service_role,
 strata_direct_review_service,strata_direct_review_writer,strata_api_runtime,strata_maintenance_observer;
DO $$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['strata_disable_receipt_v1','strata_drain_plan_v1','strata_drain_observation_v1'] LOOP
  EXECUTE format('CREATE TRIGGER retain BEFORE UPDATE OR DELETE OR TRUNCATE ON private.%I
    FOR EACH STATEMENT EXECUTE FUNCTION private.strata_retain_drain_v1()',rel);
 END LOOP;
END $$;

-- Only the controlled installer can consume an observer-issued id. No operator
-- value can substitute for signed evidence, redate it, or reuse it on another tuple.
CREATE FUNCTION private.strata_disable_shared_v1(p_id uuid,p_bridge text,p_target text,p_generation bigint,
 p_observation uuid) RETURNS bigint
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off SET lock_timeout='1200ms' AS $$
DECLARE prior jsonb; n bigint; owners int; affected int;
 observation private.strata_drain_observation_v1%ROWTYPE;
BEGIN
 IF session_user<>'postgres' OR current_user<>session_user THEN RAISE EXCEPTION 'shared_installer_required'; END IF;
 PERFORM private.strata_disable_lock_v1(p_id,p_bridge,p_target,p_generation);
 SELECT * INTO observation FROM private.strata_drain_observation_v1
    WHERE id=p_observation AND (window_id,bridge_sha,target_sha,generation)=(p_id,p_bridge,p_target,p_generation)
    FOR SHARE;
 IF NOT FOUND OR observation.oldest_observation NOT BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp()
    OR observation.account_count IS DISTINCT FROM (SELECT count(*) FROM public.v13_production_account)
    OR observation.scope_digest IS DISTINCT FROM private.strata_drain_scope_v1()
 THEN RAISE EXCEPTION 'shared_disable_observation_changed'; END IF;
 IF EXISTS(SELECT FROM public.v13_production_account a WHERE
        NOT EXISTS(SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id)
        OR a.reserved_micros IS DISTINCT FROM 0 OR a.blocked_reason IS NOT NULL
        OR a.cash_micros<0 OR a.cash_micros IS DISTINCT FROM a.initial_cash_micros+
           COALESCE((to_jsonb(a)->>'net_funding_micros')::bigint,0)+
           COALESCE((SELECT sum(e.cash_delta_micros) FROM public.v13_production_event e WHERE e.account_id=a.id),0)
        OR (a.owner_user_id IS NULL AND (a.execution_enabled IS DISTINCT FROM false OR a.kill_switch IS DISTINCT FROM true))
        OR (a.owner_user_id IS NOT NULL AND (a.commissioned IS DISTINCT FROM true OR
          NOT EXISTS(SELECT FROM private.kalshi_account_worker_lease w
           WHERE w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
           AND w.financial_account_id=a.kalshi_connection_id AND w.credential_fingerprint=a.key_fingerprint))))
    OR EXISTS(SELECT FROM private.kalshi_account_worker_lease w WHERE state IS DISTINCT FROM 'released'
       OR arm_requested IS DISTINCT FROM false OR account_kill IS DISTINCT FROM false
       OR NOT EXISTS(SELECT FROM public.v13_production_account a WHERE a.id=w.execution_account_id AND a.owner_user_id=w.owner_user_id))
    OR EXISTS(SELECT FROM private.strata_owner_arm_attempt r JOIN public.v13_production_account a
       ON r.execution_account_id=a.id AND r.control_epoch=a.owner_control_epoch
       WHERE r.state IN ('PREPARING','READY','STARTING','STARTED'))
    OR EXISTS(SELECT FROM private.strata_direct_rounding_authority d JOIN public.v13_production_account a
       ON d.account_id=a.id WHERE d.state='APPROVED' AND d.revoked_at IS NULL AND d.run_binding IS NOT NULL
         AND d.run_binding->>'epoch'=a.owner_control_epoch::text)
    OR EXISTS(SELECT FROM public.v13_production_position WHERE quantity_hundredths IS DISTINCT FROM 0 OR basis_micros IS DISTINCT FROM 0)
    OR EXISTS(SELECT FROM public.v13_production_intent i WHERE i.reserved_micros IS DISTINCT FROM 0
       OR ((i.terminal AND i.state IN ('TERMINAL','BLOCKED')) IS NOT TRUE AND
        (i.kind IS DISTINCT FROM 'EXIT' OR private.strata_has_economic_exit_discharge(i.account_id,i.client_order_id) IS NOT TRUE)))
    OR EXISTS(SELECT FROM private.strata_emergency_exit_reservations r
       WHERE NOT EXISTS(SELECT FROM public.v13_production_account a WHERE a.id=r.execution_account_id))
    OR EXISTS(SELECT FROM private.strata_manual_profit_withdrawals WHERE state IN ('prepared','attempted','pending','uncertain'))
    OR EXISTS(SELECT FROM private.strata_auto_withdrawal_maintenance WHERE state IS DISTINCT FROM 'completed')
    OR EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE state IN ('prepared','attempted','uncertain'))
    OR EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE state IN ('prepared','attempted','uncertain'))
    OR EXISTS(SELECT FROM private.kalshi_owner_topups WHERE state='active')
 THEN RAISE EXCEPTION 'shared_disable_not_drained'; END IF;
 SELECT count(a.owner_user_id),jsonb_agg(jsonb_build_array(a.id,a.revision,a.owner_control_epoch,w.fencing_token)
   ORDER BY a.id) INTO owners,prior FROM public.v13_production_account a
   LEFT JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id;
 IF owners=0 THEN RAISE EXCEPTION 'shared_disable_empty'; END IF;
 UPDATE public.v13_production_account SET execution_enabled=false,kill_switch=true,
   owner_control_epoch=owner_control_epoch+1,revision=revision+1 WHERE owner_user_id IS NOT NULL;
 GET DIAGNOSTICS affected=ROW_COUNT;
 IF affected<>owners THEN RAISE EXCEPTION 'shared_disable_partial'; END IF;
 UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token+1 WHERE state='released';
 GET DIAGNOSTICS affected=ROW_COUNT;
 IF affected<>owners OR EXISTS(
    SELECT FROM jsonb_array_elements(prior) oldrow
    LEFT JOIN public.v13_production_account a ON a.id=oldrow->>0
    LEFT JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
    WHERE a.id IS NULL OR
     (a.owner_user_id IS NOT NULL AND
       ((a.revision,a.owner_control_epoch,w.fencing_token) IS DISTINCT FROM
       ((oldrow->>1)::bigint+1,(oldrow->>2)::bigint+1,(oldrow->>3)::bigint+1)
       OR w.state IS DISTINCT FROM 'released' OR w.arm_requested IS DISTINCT FROM false
       OR w.account_kill IS DISTINCT FROM false)))
    OR EXISTS(SELECT FROM public.v13_production_account a
     WHERE a.execution_enabled IS DISTINCT FROM false OR a.kill_switch IS DISTINCT FROM true
       OR NOT EXISTS(SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id))
 THEN RAISE EXCEPTION 'shared_disable_partial'; END IF;
 IF NOT EXISTS(SELECT FROM private.strata_disable_receipt_v1) THEN
 CREATE TRIGGER shared_disable_account AFTER INSERT OR UPDATE OR DELETE ON public.v13_production_account
   FOR EACH ROW EXECUTE FUNCTION private.strata_disable_guard_v1();
 CREATE TRIGGER shared_disable_lease AFTER INSERT OR UPDATE OR DELETE ON private.kalshi_account_worker_lease
   FOR EACH ROW EXECUTE FUNCTION private.strata_disable_guard_v1();
 CREATE TRIGGER shared_disable_arm AFTER INSERT OR UPDATE ON private.strata_owner_arm_attempt
   FOR EACH ROW EXECUTE FUNCTION private.strata_disable_guard_v1();
 CREATE TRIGGER shared_disable_entry AFTER INSERT OR UPDATE ON public.v13_production_intent
   FOR EACH ROW EXECUTE FUNCTION private.strata_disable_guard_v1();
 -- Refuse mixing modes for this window only. The standard owner route
 -- remains intact in other windows and cannot remove the deny guards.
 CREATE TRIGGER shared_disable_owner AFTER INSERT ON private.strata_owner_maintenance_v1
   FOR EACH ROW EXECUTE FUNCTION private.strata_disable_guard_v1();
 ELSE
   IF (SELECT count(*) FROM pg_trigger t JOIN (VALUES
      ('shared_disable_account','public.v13_production_account'::regclass,29),
      ('shared_disable_lease','private.kalshi_account_worker_lease'::regclass,29),
      ('shared_disable_arm','private.strata_owner_arm_attempt'::regclass,21),
      ('shared_disable_entry','public.v13_production_intent'::regclass,21),
      ('shared_disable_owner','private.strata_owner_maintenance_v1'::regclass,5)) q(n,r,k)
     ON t.tgname=q.n AND t.tgrelid=q.r AND t.tgtype=q.k
     WHERE t.tgfoid='private.strata_disable_guard_v1()'::regprocedure AND t.tgenabled='O' AND t.tgqual IS NULL)<>5
   THEN RAISE EXCEPTION 'shared_guard_drift'; END IF;
 END IF;
 UPDATE private.strata_maintenance_serial_v1 SET generation=generation+1
   WHERE singleton AND generation=p_generation RETURNING generation INTO STRICT n;
 INSERT INTO private.strata_disable_receipt_v1(window_id,bridge_sha,target_sha,generation,account_count,
   fences,oldest_observation,observed_digest,observation_id,bridge_tree,target_tree,post_scope_digest)
   VALUES(p_id,p_bridge,p_target,n,observation.account_count,prior,observation.oldest_observation,
      observation.observed_digest,observation.id,observation.bridge_tree,observation.target_tree,private.strata_drain_scope_v1());
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION private.strata_disable_guard_v1(),private.strata_disable_lock_v1(uuid,text,text,bigint),
 private.strata_disable_shared_v1(uuid,text,text,bigint,uuid) FROM PUBLIC,anon,authenticated,
 service_role,strata_direct_review_service,strata_direct_review_writer,strata_api_runtime;
COMMIT;
