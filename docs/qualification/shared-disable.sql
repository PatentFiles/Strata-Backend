-- Offline design review only. No application grant, route, automatic install,
-- owner decision or unlock. This refuses managed databases even if copied.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='5s';
DO $$
BEGIN
 IF (session_user='v13_test' AND current_user=session_user
     AND current_database() ~ '^v13_disposable_[0-9]+$'
     AND current_setting('server_version_num')::int/10000=17
     AND host(inet_client_addr())='127.0.0.1' AND host(inet_server_addr())='127.0.0.1'
     AND current_setting('session_replication_role')='origin') IS NOT TRUE
 THEN RAISE EXCEPTION 'shared_disable_disposable_only'; END IF;
END $$;

CREATE TABLE private.strata_disable_receipt_v1 (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 window_id uuid NOT NULL UNIQUE, bridge_sha text NOT NULL, target_sha text NOT NULL,
 generation bigint NOT NULL, account_count int NOT NULL CHECK(account_count>0),
 fences jsonb NOT NULL, observed_digest text NOT NULL CHECK(observed_digest ~ '^[a-f0-9]{64}$'),
 oldest_observation timestamptz NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 operator_name name NOT NULL DEFAULT session_user,
 CHECK(bridge_sha<>target_sha AND oldest_observation BETWEEN recorded_at-interval '5 seconds' AND recorded_at)
);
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
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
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
   IF TG_NARGS<>1 OR NEW.window_id::text IS NOT DISTINCT FROM TG_ARGV[0]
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
 IF (session_user='v13_test' AND current_user=session_user AND current_database() ~ '^v13_disposable_[0-9]+$'
   AND host(inet_client_addr())='127.0.0.1' AND host(inet_server_addr())='127.0.0.1'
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
 IF NOT FOUND OR EXISTS(SELECT FROM private.strata_disable_receipt_v1)
    OR NOT EXISTS(SELECT FROM (SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) w
       WHERE (w.window_id,w.phase,w.bridge_sha,w.target_sha)=(p_id,'PIN',p_bridge,p_target))
    OR EXISTS(SELECT FROM private.strata_owner_maintenance_v1 WHERE window_id=p_id)
    OR EXISTS(SELECT FROM private.strata_owner_maintenance_v1 m WHERE m.action='PIN'
      AND NOT EXISTS(SELECT FROM private.strata_owner_maintenance_v1 r WHERE r.prior_pin=m.request_id))
 THEN RAISE EXCEPTION 'shared_disable_scope_changed'; END IF;
END $$;

-- Proof inputs here are only a freshness bound and digest for the offline
-- coordinator. They cannot establish authenticated exchange origin in SQL.
CREATE FUNCTION private.strata_disable_shared_v1(p_id uuid,p_bridge text,p_target text,p_generation bigint,
 p_count integer,p_oldest timestamptz,p_digest text) RETURNS bigint
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off SET lock_timeout='1200ms' AS $$
DECLARE prior jsonb; n bigint; owners int; affected int;
BEGIN
 PERFORM private.strata_disable_lock_v1(p_id,p_bridge,p_target,p_generation);
 IF (p_count>0 AND p_count=(SELECT count(*) FROM public.v13_production_account)
      AND p_oldest BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp()
      AND p_digest ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN RAISE EXCEPTION 'shared_disable_observation_changed'; END IF;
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
 EXECUTE format('CREATE TRIGGER shared_disable_owner AFTER INSERT ON private.strata_owner_maintenance_v1
   FOR EACH ROW EXECUTE FUNCTION private.strata_disable_guard_v1(%L)',p_id::text);
 UPDATE private.strata_maintenance_serial_v1 SET generation=generation+1
   WHERE singleton AND generation=p_generation RETURNING generation INTO STRICT n;
 INSERT INTO private.strata_disable_receipt_v1(window_id,bridge_sha,target_sha,generation,account_count,
   fences,oldest_observation,observed_digest) VALUES(p_id,p_bridge,p_target,n,p_count,prior,p_oldest,p_digest);
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION private.strata_disable_guard_v1(),private.strata_disable_lock_v1(uuid,text,text,bigint),
 private.strata_disable_shared_v1(uuid,text,text,bigint,integer,timestamptz,text) FROM PUBLIC,anon,authenticated,
 service_role,strata_direct_review_service,strata_direct_review_writer,strata_api_runtime;
COMMIT;
