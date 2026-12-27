-- First statement inside the controlled transaction. No session role changes,
-- login provisioning, account updates or order settings belong to this file.
SET LOCAL search_path=pg_catalog;
SET LOCAL row_security=on;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
DO $target$
DECLARE
  disposable boolean:=session_user='v13_test' AND current_database() ~ '^v13_disposable_[0-9]+$'
     AND host(inet_server_addr())='127.0.0.1' AND host(inet_client_addr())='127.0.0.1'
     AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolsuper);
BEGIN
 IF (current_user=session_user AND current_setting('role')='none'
     AND current_setting('server_version_num')::int/10000=17
     AND current_setting('transaction_isolation')='serializable'
     AND current_setting('transaction_read_only')='off' AND NOT pg_is_in_recovery()
     AND current_setting('session_replication_role')='origin'
     AND (disposable OR (session_user='postgres' AND current_database()='postgres'
       AND EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolcreaterole AND NOT rolsuper)
       AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)))
     AND pg_try_advisory_xact_lock(72521347)
     AND pg_try_advisory_xact_lock(hashtextextended('strata:owner-review-install:v1',0))
     AND pg_try_advisory_xact_lock(1958371201,1)) IS NOT TRUE
 THEN RAISE EXCEPTION 'held_install_target_refused'; END IF;
 LOCK TABLE public.strata_configured_stake,public.v13_live_money_policy,
   public.v13_production_account,private.kalshi_account_worker_lease,
   private.strata_owner_arm_attempt,private.strata_owner_sha_approvals,
   private.strata_direct_review_custody_v1,private.strata_direct_rounding_authority,
   private.strata_class_review_v2,private.strata_class_revocation_v2,
   public.v13_production_position,public.v13_production_intent,
   private.strata_emergency_exit_reservations,public.v13_production_observation,
   private.strata_manual_profit_withdrawals,private.strata_auto_withdrawal_maintenance,
   private.kalshi_owner_topups,private.kalshi_owner_pilot_transfers,private.kalshi_owner_shard_allocations
   IN ACCESS EXCLUSIVE MODE NOWAIT;
 -- The isolated rehearsal deliberately reuses a completed native scenario.
 -- Managed installations require an idle fleet and an independently held
 -- account with active custody. This migration never edits account flags.
 IF disposable IS NOT TRUE THEN
   IF (SELECT workers_idle AND starts_idle AND capital_idle AND intents_idle AND protective_idle AND withdrawals_idle
       FROM (select clock_timestamp() as checked, NOT EXISTS (SELECT FROM private.kalshi_account_worker_lease
   WHERE arm_requested IS DISTINCT FROM false OR
   ((state='released' AND NOT account_kill) OR (state='killed' AND account_kill)) IS NOT TRUE) AS workers_idle,
 NOT EXISTS (SELECT FROM private.strata_owner_arm_attempt r
   JOIN public.v13_production_account a ON a.id=r.execution_account_id
   WHERE r.control_epoch=a.owner_control_epoch AND r.state IN ('PREPARING','STARTING','READY')
   AND r.expires_at>statement_timestamp()) AS starts_idle,
 NOT EXISTS (SELECT FROM public.v13_production_account WHERE reserved_micros IS DISTINCT FROM 0)
 AND NOT EXISTS (SELECT FROM public.v13_production_position WHERE quantity_hundredths IS DISTINCT FROM 0
   OR basis_micros IS DISTINCT FROM 0) AS capital_idle,
 NOT EXISTS (SELECT FROM public.v13_production_intent i
   WHERE i.reserved_micros IS DISTINCT FROM 0 OR
   ((i.terminal IS DISTINCT FROM true OR i.state IN ('PREPARED','DISPATCHED','UNKNOWN'))
    AND CASE WHEN true AND i.kind='EXIT' AND i.state IN ('DISPATCHED','UNKNOWN')
      AND i.exchange_order_id IS NULL AND i.terminal=false AND i.client_order_id IS NOT NULL
      THEN private.strata_has_economic_exit_discharge(i.account_id,i.client_order_id) IS DISTINCT FROM true
      ELSE true END)) AS intents_idle,
 NOT EXISTS (SELECT FROM private.strata_emergency_exit_reservations x
   WHERE x.state IN ('PREPARED','DISPATCHED','UNKNOWN')
   AND CASE WHEN true AND x.state='UNKNOWN' AND x.client_order_id IS NOT NULL
     THEN private.strata_has_economic_exit_discharge(x.execution_account_id,x.client_order_id) IS DISTINCT FROM true
     ELSE true END) AS protective_idle,
 NOT EXISTS (SELECT FROM private.strata_manual_profit_withdrawals
   WHERE state IN ('prepared','attempted','pending','uncertain'))
 AND NOT EXISTS (SELECT FROM private.strata_auto_withdrawal_maintenance
   WHERE state IS DISTINCT FROM 'completed') AS withdrawals_idle) readiness) IS NOT TRUE
      OR EXISTS(SELECT FROM public.v13_production_account
         WHERE execution_enabled IS DISTINCT FROM false OR kill_switch IS DISTINCT FROM true)
      OR NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1 c
       JOIN public.v13_production_account a ON a.id=c.account_id AND a.owner_user_id=c.owner_user_id
       WHERE c.revoked_at IS NULL AND c.configured_at<=clock_timestamp() AND c.valid_until>clock_timestamp()
        AND c.service_binding->>'mode'='OWNER_ONLY' AND c.service_binding->>'issuerRevision' ~ '^[0-9a-f]{40}$'
        AND a.owner_held_policy->>'name'='HOLD_TO_SETTLEMENT_V1' AND a.blocked_reason IS NULL)
      OR EXISTS(SELECT FROM private.kalshi_owner_topups WHERE state='active')
      OR EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE state IN ('prepared','attempted','uncertain'))
      OR EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE state IN ('prepared','attempted','uncertain'))
   THEN RAISE EXCEPTION 'held_stopped_maintenance_required'; END IF;
 END IF;
 IF EXISTS(SELECT FROM pg_proc WHERE pronamespace='private'::regnamespace AND proname='strata_held_stake_gate_v1')
    OR (SELECT count(*) FROM pg_proc p JOIN pg_roles r ON p.proowner=r.oid
        WHERE p.oid IN ('private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)'::regprocedure,
                     'private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb)'::regprocedure)
        AND p.prosecdef AND cardinality(p.proconfig)=2 AND p.proconfig @> ARRAY['search_path=pg_catalog','row_security=on']
        AND NOT(r.rolsuper OR r.rolbypassrls OR r.rolcanlogin OR r.rolinherit OR r.rolreplication OR r.rolcreaterole OR r.rolcreatedb)
        AND NOT has_schema_privilege(r.oid,'private','CREATE')
        AND has_function_privilege('strata_direct_review_service',p.oid,'EXECUTE')
        AND NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
          WHERE acl.grantee NOT IN (p.proowner,'strata_direct_review_service'::regrole))
        AND (p.proname,r.rolname,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')) IN
        (('strata_direct_run_gate_v2','strata_direct_review_writer','aefcc9cc91ff4ba059b781fa16fcfce35ccdef88cbe61bfbc13e537bf2f03bd1'),
         ('strata_champion_policy_gate_v2','strata_champion_policy_writer','ddf87e5c00dece1eb8d3935c318f6ed64000bfb300418b8a5cd99108405c8ac3'),
         ('strata_champion_policy_gate_v2','strata_champion_policy_writer','5452061ee7d6ff89670ca33f5834ea88ef4e5fd2c22a8f86e7408d9d5eec3f35')))<>2
 THEN RAISE EXCEPTION 'held_private_gate_drift'; END IF;
END $target$;
