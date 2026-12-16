-- PG17 after shared-observer-guard.sql. One technical continuation only.
-- No account settings, issuer permissions or owner decisions are created here.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path=pg_catalog;
SET LOCAL row_security=off;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='8s';
DO $install$
BEGIN
 IF (session_user='postgres' AND current_user=session_user AND current_setting('role')='none'
   AND current_database()='postgres' AND current_setting('server_version_num')::int/10000=17
   AND current_setting('transaction_isolation')='read committed' AND current_setting('session_replication_role')='origin'
   AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
   AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
   AND EXISTS(SELECT FROM pg_class WHERE oid='private.strata_maintenance_window_v1'::regclass AND relowner=current_user::regrole)
   AND pg_try_advisory_xact_lock(72521347) AND pg_try_advisory_xact_lock(72521348)
   AND EXISTS(SELECT FROM pg_class WHERE oid='private.strata_drain_trust_v1'::regclass AND relowner=current_user::regrole AND relrowsecurity)
   AND EXISTS(SELECT FROM pg_proc WHERE oid='private.strata_disable_lock_v1(uuid,text,text,bigint)'::regprocedure AND proowner=current_user::regrole AND NOT prosecdef))
 IS NOT TRUE THEN RAISE EXCEPTION 'continuation_installer_required'; END IF;
END $install$;

-- PG17, fixed catalog search path. Compare actual UPDATE columns and WHEN
-- clauses; just counting triggers also accepts a disabled predicate.
CREATE FUNCTION private.strata_handoff_intact_v1() RETURNS boolean
 LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $guard$
 SELECT (SELECT count(*)=5 FROM (VALUES
  ('maintenance_enable','UPDATE OF execution_enabled, kill_switch ON public.v13_production_account','new.execution_enabled OR NOT new.kill_switch'),
  ('maintenance_claim','INSERT ON private.kalshi_account_worker_lease',$q$new.state = 'owned'::text OR new.arm_requested$q$),
  ('maintenance_reclaim','UPDATE OF state, arm_requested, holder_id ON private.kalshi_account_worker_lease',
   $q$new.arm_requested OR new.state = 'owned'::text AND (old.state IS DISTINCT FROM 'owned'::text OR new.holder_id IS DISTINCT FROM old.holder_id)$q$),
  ('maintenance_arm','INSERT OR UPDATE OF state ON private.strata_owner_arm_attempt',
   $q$new.state = ANY (ARRAY['PREPARING'::text, 'READY'::text, 'STARTING'::text, 'STARTED'::text])$q$),
  ('maintenance_entry','INSERT OR UPDATE OF state ON public.v13_production_intent',
   $q$new.kind = 'ENTRY'::text AND (new.state = ANY (ARRAY['PREPARED'::text, 'DISPATCHED'::text]))$q$)
 ) v(n,event_sql,qual) JOIN pg_trigger t ON t.tgname=v.n
  WHERE t.tgfoid='private.strata_pin_fence_v1()'::regprocedure AND t.tgenabled IN ('O','A')
   AND NOT t.tgisinternal AND pg_get_triggerdef(t.oid,true)=
   'CREATE TRIGGER '||v.n||' BEFORE '||v.event_sql||' FOR EACH ROW WHEN ('||v.qual||') EXECUTE FUNCTION private.strata_pin_fence_v1()')
 AND (SELECT count(*)=4 FROM (VALUES
   ('private.strata_inventory_inbox_v1'::regclass,'accept_envelope',7,false,'private.strata_inventory_upload_v1()'::regprocedure),
   ('private.strata_drain_observation_v1'::regclass,'require_boot',7,false,'private.strata_check_boot_v2()'::regprocedure),
   ('private.strata_disable_receipt_v1'::regclass,'require_boot',7,false,'private.strata_check_boot_v2()'::regprocedure),
   ('private.strata_disable_receipt_v1'::regclass,'commit_boot',5,true,'private.strata_check_boot_v2()'::regprocedure)
 ) v(rel,n,k,deferred,fn) JOIN pg_trigger t ON (t.tgrelid,t.tgname,t.tgtype,t.tgfoid)=(v.rel,v.n,v.k,v.fn)
   WHERE t.tgenabled='O' AND NOT t.tgisinternal AND t.tgnargs=0 AND t.tgqual IS NULL
     AND t.tgdeferrable=v.deferred AND t.tginitdeferred=v.deferred)
 AND (SELECT count(*)=2 FROM pg_trigger t WHERE t.tgname='retain' AND t.tgtype=58
  AND t.tgrelid IN ('private.strata_boot_hold_v2'::regclass,'private.strata_inventory_inbox_v1'::regclass)
  AND t.tgfoid='private.strata_retain_drain_v1()'::regprocedure AND t.tgenabled='O' AND t.tgqual IS NULL AND NOT t.tgisinternal)
$guard$;
REVOKE ALL ON FUNCTION private.strata_handoff_intact_v1() FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_inventory_uploader,strata_maintenance_observer,strata_direct_review_service,strata_direct_review_writer;
DO $$ BEGIN
 IF private.strata_handoff_intact_v1() IS NOT TRUE THEN RAISE EXCEPTION 'continuation_install_incomplete'; END IF;
END $$;

CREATE TABLE private.strata_pin_continuation_v1(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 prior_window uuid NOT NULL UNIQUE,prior_release text NOT NULL,prior_target text NOT NULL,
 next_window uuid NOT NULL UNIQUE REFERENCES private.strata_drain_trust_v1(window_id),
 bridge text NOT NULL,target text NOT NULL,bridge_tree text NOT NULL,target_tree text NOT NULL,
 spki text NOT NULL,prior_generation bigint NOT NULL CHECK(prior_generation=1),
 pin_generation bigint NOT NULL CHECK(pin_generation=2),prior_scope text NOT NULL,
 operator_name name NOT NULL DEFAULT session_user,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(prior_target<>bridge AND prior_target<>target AND prior_window<>next_window AND prior_release<>target AND bridge<>target AND bridge<>prior_release),
 FOREIGN KEY(next_window,bridge,target,bridge_tree,target_tree) REFERENCES private.strata_drain_plan_v1
  (window_id,bridge_sha,target_sha,bridge_tree,target_tree)
);
ALTER TABLE private.strata_pin_continuation_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_pin_continuation_v1 FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_direct_review_service,strata_direct_review_writer,strata_maintenance_observer;
CREATE TRIGGER continuation_retained BEFORE UPDATE OR DELETE OR TRUNCATE ON private.strata_pin_continuation_v1
 FOR EACH STATEMENT EXECUTE FUNCTION private.strata_retain_drain_v1();
CREATE TRIGGER continuation_window_retained BEFORE UPDATE OR DELETE OR TRUNCATE ON private.strata_maintenance_window_v1
 FOR EACH STATEMENT EXECUTE FUNCTION private.strata_retain_drain_v1();

-- Refuse mixing manual pins with this shared-only handoff. No authority
-- is granted through the trigger; it can only reject a conflicting insert.
CREATE FUNCTION private.strata_continue_owner_guard_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
BEGIN
 IF EXISTS(SELECT FROM private.strata_pin_continuation_v1 c WHERE NEW.window_id IN (c.prior_window,c.next_window))
 THEN RAISE EXCEPTION 'continuation_no_owner_receipts'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER continuation_no_owner BEFORE INSERT ON private.strata_owner_maintenance_v1
 FOR EACH ROW EXECUTE FUNCTION private.strata_continue_owner_guard_v1();

-- The existing operator phase routine still controls RELEASE and CLOSED.
-- For the continued tuple, require the immutable receipt and the original
-- signed-observation linkage plus the same locked state as successor enrollment.
CREATE FUNCTION private.strata_continue_phase_guard_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off SET lock_timeout='1200ms' AS $$
DECLARE c private.strata_pin_continuation_v1%ROWTYPE;
 d private.strata_disable_receipt_v1%ROWTYPE; last_phase private.strata_maintenance_window_v1%ROWTYPE;
BEGIN
 IF (session_user='postgres' AND current_user=session_user AND current_setting('role')='none'
   AND current_database()='postgres' AND current_setting('server_version_num')::int/10000=17
   AND current_setting('transaction_isolation')='read committed' AND current_setting('session_replication_role')='origin'
   AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
   AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
   AND EXISTS(SELECT FROM pg_class WHERE oid='private.strata_maintenance_window_v1'::regclass AND relowner=current_user::regrole)
   AND pg_try_advisory_xact_lock(72521347) AND pg_try_advisory_xact_lock(72521348)) IS NOT TRUE THEN RAISE EXCEPTION 'continuation_operator_required'; END IF;
 SELECT * INTO c FROM private.strata_pin_continuation_v1 WHERE singleton;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF private.strata_handoff_intact_v1() IS NOT TRUE THEN RAISE EXCEPTION 'continuation_guard_changed'; END IF;
 SELECT * INTO STRICT last_phase FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1;
 IF NEW.window_id=c.prior_window THEN RAISE EXCEPTION 'continuation_prior_frozen'; END IF;
 IF last_phase.window_id=c.prior_window THEN
   IF (last_phase.phase='PIN' AND last_phase.bridge_sha=c.prior_release AND last_phase.target_sha=c.prior_target AND NEW.phase='PIN' AND NEW.window_id=c.next_window AND
     NEW.bridge_sha=c.bridge AND NEW.target_sha=c.target AND NEW.n>last_phase.n) IS NOT TRUE
   THEN RAISE EXCEPTION 'continuation_pin_required'; END IF;
   RETURN NEW;
 END IF;
 IF NEW.window_id<>c.next_window THEN
   IF last_phase.window_id=c.next_window AND last_phase.phase<>'CLOSED'
   THEN RAISE EXCEPTION 'continuation_held'; END IF;
   RETURN NEW;
 END IF;
 IF (last_phase.window_id=c.next_window AND NEW.n>last_phase.n AND NEW.bridge_sha=c.bridge AND NEW.target_sha=c.target
   AND ((NEW.phase='RELEASE' AND last_phase.phase='PIN') OR (NEW.phase='CLOSED' AND last_phase.phase='RELEASE')))
   IS NOT TRUE THEN RAISE EXCEPTION 'continuation_phase_changed'; END IF;
 LOCK TABLE public.v13_production_account,private.kalshi_account_worker_lease,private.strata_owner_arm_attempt,
  public.v13_production_intent,public.v13_production_position,private.strata_emergency_exit_reservations,
  private.strata_owner_maintenance_v1,private.strata_maintenance_window_v1,public.v13_live_money_policy,
  private.strata_protective_exit_local_no_send,private.strata_economic_exit_discharge,
  private.strata_economic_settlement_receipt,public.v13_production_event,
  private.strata_economic_exit_discharge_cancel,private.strata_economic_settlement_cancel,
  private.strata_direct_rounding_authority,public.v13_production_observation,public.strata_configured_stake,
  private.strata_manual_profit_withdrawals,private.strata_auto_withdrawal_maintenance,
  private.kalshi_owner_shard_allocations,private.kalshi_owner_pilot_transfers,private.kalshi_owner_topups,
  private.kalshi_connection_credentials,private.provider_connections,public.financial_accounts,auth.users,
  private.strata_disable_receipt_v1 IN SHARE ROW EXCLUSIVE MODE;

 SELECT r.* INTO d FROM private.strata_disable_receipt_v1 r
 JOIN private.strata_drain_observation_v1 o ON o.id=r.observation_id
 JOIN private.strata_boot_hold_v2 b ON (b.observation_id,b.window_id,b.generation,b.observed_at)=
   (o.id,o.window_id,o.generation,o.oldest_observation)
 JOIN private.strata_inventory_inbox_v1 i ON (i.id,i.window_id,i.generation,i.boot,i.deployment,i.replica,i.observed_at)=
   (b.observation_id,b.window_id,b.generation,b.boot,b.deployment,b.replica,b.observed_at)
 JOIN private.strata_drain_trust_v1 t ON t.window_id=o.window_id
 JOIN private.strata_maintenance_serial_v1 s ON s.singleton
 WHERE (r.window_id,r.bridge_sha,r.target_sha,r.bridge_tree,r.target_tree)=(c.next_window,c.bridge,c.target,c.bridge_tree,c.target_tree)
  AND (o.window_id,o.bridge_sha,o.target_sha,o.bridge_tree,o.target_tree)=(c.next_window,c.bridge,c.target,c.bridge_tree,c.target_tree)
  AND t.spki_sha256=c.spki AND r.operator_name='postgres'
  AND (o.account_count,o.oldest_observation,o.observed_digest)=(r.account_count,r.oldest_observation,r.observed_digest)
  AND o.generation=c.pin_generation AND r.generation=c.pin_generation+1
  AND s.generation=r.generation+CASE WHEN NEW.phase='RELEASE' THEN 0 ELSE 1 END
  AND r.recorded_at BETWEEN o.oldest_observation AND o.oldest_observation+interval '5 seconds'
  AND NOT EXISTS(SELECT FROM private.strata_owner_maintenance_v1 WHERE window_id IN (c.next_window,c.prior_window))
 FOR UPDATE OF s;
 IF NOT FOUND OR d.post_scope_digest IS DISTINCT FROM private.strata_drain_scope_v1()
  OR d.account_count<=0 OR jsonb_array_length(d.fences) IS DISTINCT FROM d.account_count
  OR (SELECT count(DISTINCT rowdata->>0) FROM jsonb_array_elements(d.fences) rowdata)<>d.account_count
  OR EXISTS(SELECT FROM jsonb_array_elements(d.fences) prior_account
    LEFT JOIN public.v13_production_account a ON a.id=prior_account->>0
    LEFT JOIN private.kalshi_account_worker_lease l ON l.execution_account_id=a.id
    WHERE a.id IS NULL OR a.execution_enabled IS DISTINCT FROM false OR a.kill_switch IS DISTINCT FROM true
     OR a.reserved_micros IS DISTINCT FROM 0 OR a.blocked_reason IS NOT NULL
     OR NOT EXISTS(SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id)
     OR (a.owner_user_id IS NOT NULL AND
       (a.commissioned,l.owner_user_id,l.financial_account_id,l.credential_fingerprint,a.revision,a.owner_control_epoch,l.fencing_token)
       IS DISTINCT FROM (true,a.owner_user_id,a.kalshi_connection_id,a.key_fingerprint,
          (prior_account->>1)::bigint+1,(prior_account->>2)::bigint+1,(prior_account->>3)::bigint+1)))
  OR EXISTS(SELECT FROM private.kalshi_account_worker_lease l WHERE l.state IS DISTINCT FROM 'released'
    OR l.arm_requested IS DISTINCT FROM false OR l.account_kill IS DISTINCT FROM false
    OR NOT EXISTS(SELECT FROM public.v13_production_account a WHERE a.id=l.execution_account_id AND a.owner_user_id=l.owner_user_id))
  OR EXISTS(SELECT FROM private.strata_owner_arm_attempt r JOIN public.v13_production_account a
    ON r.execution_account_id=a.id AND r.control_epoch=a.owner_control_epoch
      WHERE r.state IN ('PREPARING','READY','STARTING','STARTED'))
  OR EXISTS(SELECT FROM private.strata_direct_rounding_authority r JOIN public.v13_production_account a
     ON r.account_id=a.id WHERE r.state='APPROVED' AND r.revoked_at IS NULL AND r.run_binding->>'epoch'=a.owner_control_epoch::text)
  OR EXISTS(SELECT FROM private.strata_owner_maintenance_v1 p WHERE p.action='PIN'
    AND NOT EXISTS(SELECT FROM private.strata_owner_maintenance_v1 r WHERE r.prior_pin=p.request_id))
  OR EXISTS(SELECT FROM private.strata_manual_profit_withdrawals WHERE state IN ('prepared','attempted','pending','uncertain'))
  OR EXISTS(SELECT FROM private.strata_auto_withdrawal_maintenance WHERE state IS DISTINCT FROM 'completed')
  OR EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE state IN ('prepared','attempted','uncertain'))
  OR EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE state IN ('prepared','attempted','uncertain'))
  OR EXISTS(SELECT FROM private.kalshi_owner_topups WHERE state='active')
  OR (SELECT count(*) FROM (VALUES
    ('public.v13_production_account'::regclass,'shared_disable_account',29),
    ('private.kalshi_account_worker_lease'::regclass,'shared_disable_lease',29),
    ('private.strata_owner_arm_attempt'::regclass,'shared_disable_arm',21),
    ('public.v13_production_intent'::regclass,'shared_disable_entry',21),
    ('private.strata_owner_maintenance_v1'::regclass,'shared_disable_owner',5)
  ) e(rel,n,k) JOIN pg_trigger t ON (t.tgrelid,t.tgname,t.tgtype)=(e.rel,e.n,e.k)
   WHERE t.tgfoid='private.strata_disable_guard_v1()'::regprocedure AND t.tgenabled='O'
    AND NOT t.tgisinternal AND t.tgqual IS NULL AND t.tgnargs=0)<>5
 THEN RAISE EXCEPTION 'continuation_disable_required'; END IF;

 RETURN NEW;
END $$;
CREATE TRIGGER continuation_phase BEFORE INSERT ON private.strata_maintenance_window_v1
 FOR EACH ROW EXECUTE FUNCTION private.strata_continue_phase_guard_v1();

CREATE FUNCTION private.strata_continue_pin_v1(prior_id uuid,prior_bridge text,current_sha text,
 prior_generation bigint,new_id uuid,new_target text,bridge_tree_sha text,new_tree text,expected_spki text,next_bridge text)
 RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off SET lock_timeout='1200ms' AS $$
DECLARE seal text; g bigint; old_pin private.strata_maintenance_window_v1%ROWTYPE;
BEGIN
 IF (session_user='postgres' AND current_user=session_user AND current_setting('role')='none'
   AND current_database()='postgres' AND current_setting('server_version_num')::int/10000=17
   AND current_setting('transaction_isolation')='read committed' AND current_setting('session_replication_role')='origin'
   AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
   AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
   AND EXISTS(SELECT FROM pg_class WHERE oid='private.strata_maintenance_window_v1'::regclass AND relowner=current_user::regrole)
   AND pg_try_advisory_xact_lock(72521347) AND pg_try_advisory_xact_lock(72521348)
   AND next_bridge NOT IN (current_sha,prior_bridge,new_target) AND new_target<>current_sha
   AND prior_generation=1 AND new_id<>prior_id AND new_target<>prior_bridge AND bridge_tree_sha<>new_tree
   AND expected_spki ~ '^[a-f0-9]{64}$')
 IS NOT TRUE THEN RAISE EXCEPTION 'continuation_scope_required'; END IF;
 PERFORM private.strata_disable_lock_v1(prior_id,prior_bridge,current_sha,prior_generation);
 LOCK TABLE private.strata_pin_continuation_v1,private.strata_drain_plan_v1,private.strata_drain_trust_v1,
  private.strata_drain_observation_v1,private.strata_disable_receipt_v1,private.strata_owner_sha_approvals,
  private.strata_continuous_execution_grants IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO STRICT old_pin FROM private.strata_maintenance_window_v1;
 IF (old_pin.window_id,old_pin.bridge_sha,old_pin.target_sha,old_pin.phase)
       IS DISTINCT FROM (prior_id,prior_bridge,current_sha,'PIN'::text)
  OR EXISTS(SELECT FROM private.strata_pin_continuation_v1)
  OR EXISTS(SELECT FROM private.strata_owner_maintenance_v1)
  OR EXISTS(SELECT FROM private.strata_drain_observation_v1)
  OR EXISTS(SELECT FROM private.strata_disable_receipt_v1)
  OR EXISTS(SELECT FROM private.strata_owner_sha_approvals WHERE revoked_at IS NULL AND
      (release_commit_sha IN (current_sha,next_bridge,new_target) OR confirmed_at>=old_pin.recorded_at))
  OR EXISTS(SELECT FROM private.strata_continuous_execution_grants WHERE revoked_at IS NULL AND
      (release_commit_sha IN (current_sha,next_bridge,new_target) OR consented_at>=old_pin.recorded_at))
  OR EXISTS(SELECT FROM private.strata_direct_rounding_authority WHERE revoked_at IS NULL AND
      (state='PENDING_REVIEW' OR (state='APPROVED' AND (issued_at>=old_pin.recorded_at OR
         (run_binding IS NULL AND expires_at>clock_timestamp()) OR run_binding->>'releaseSha' IN (current_sha,next_bridge,new_target)))))
  OR NOT EXISTS(SELECT FROM private.strata_drain_trust_v1 t
   JOIN private.strata_drain_plan_v1 p USING(window_id,bridge_sha,target_sha,bridge_tree,target_tree)
   WHERE (t.window_id,t.bridge_sha,t.target_sha,t.bridge_tree,t.target_tree,t.spki_sha256)=
         (new_id,next_bridge,new_target,bridge_tree_sha,new_tree,expected_spki))
  OR private.strata_handoff_intact_v1() IS NOT TRUE
  OR NOT EXISTS(SELECT FROM public.v13_production_account WHERE owner_user_id IS NOT NULL)
  OR EXISTS(SELECT FROM public.v13_production_account a WHERE a.owner_user_id IS NOT NULL AND
   (a.subaccount IS DISTINCT FROM 1 OR a.exchange_index IS DISTINCT FROM 2 OR a.cash_precision_verified IS NOT TRUE OR
    NOT EXISTS(SELECT FROM private.kalshi_account_worker_lease w
      JOIN public.financial_accounts fa ON fa.id=w.financial_account_id AND fa.user_id=w.owner_user_id AND fa.provider='kalshi'
      JOIN private.provider_connections pc ON pc.id=w.provider_connection_id AND pc.financial_account_id=fa.id
      JOIN private.kalshi_connection_credentials k ON k.financial_account_id=fa.id AND k.provider_connection_id=pc.id
        AND k.owner_user_id=w.owner_user_id AND k.role='restricted_execution' AND k.revoked_at IS NULL
      WHERE w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id AND w.financial_account_id=a.kalshi_connection_id
       AND w.credential_fingerprint=a.key_fingerprint AND k.key_fingerprint=a.key_fingerprint AND k.vault_secret_id=w.vault_secret_id
       AND k.verified_at<=clock_timestamp() AND k.verification_reason='credential_verified' AND pc.vault_secret_id IS NOT NULL
       AND (SELECT count(*)=4 AND count(DISTINCT x.role)=4 AND count(DISTINCT x.key_fingerprint)=4
              AND count(DISTINCT x.vault_secret_id)=4 AND bool_and((x.verified_at<=clock_timestamp() AND
                  x.verification_reason='credential_verified' AND x.vault_secret_id<>pc.vault_secret_id) IS TRUE)
            FROM private.kalshi_connection_credentials x WHERE x.owner_user_id=w.owner_user_id
              AND x.financial_account_id=fa.id AND x.provider_connection_id=pc.id AND x.revoked_at IS NULL
              AND x.role IN ('restricted_execution','verification','provisioning','account_setup_execution')))))
 THEN RAISE EXCEPTION 'continuation_prior_or_plan_changed'; END IF;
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

 seal:=private.strata_drain_scope_v1();
 INSERT INTO private.strata_pin_continuation_v1(prior_window,prior_release,prior_target,next_window,bridge,target,bridge_tree,
       target_tree,spki,prior_generation,pin_generation,prior_scope)
 VALUES(prior_id,prior_bridge,current_sha,new_id,next_bridge,new_target,bridge_tree_sha,new_tree,expected_spki,prior_generation,2,seal);
 INSERT INTO private.strata_maintenance_window_v1(window_id,phase,bridge_sha,target_sha)
 VALUES(new_id,'PIN',next_bridge,new_target);
 UPDATE private.strata_maintenance_serial_v1 SET generation=generation+1 WHERE singleton AND generation=1
 RETURNING generation INTO STRICT g;
 IF g<>2 OR seal IS DISTINCT FROM private.strata_drain_scope_v1() THEN RAISE EXCEPTION 'continuation_scope_changed'; END IF;
 RETURN g;
END $$;
REVOKE ALL ON FUNCTION private.strata_continue_pin_v1(uuid,text,text,bigint,uuid,text,text,text,text,text),
 private.strata_continue_phase_guard_v1(),private.strata_continue_owner_guard_v1()
 FROM PUBLIC,anon,authenticated,service_role,strata_maintenance_observer,strata_api_runtime,
 strata_direct_review_service,strata_direct_review_writer;
COMMIT;
