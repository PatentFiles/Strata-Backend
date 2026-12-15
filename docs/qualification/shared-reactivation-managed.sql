-- Managed PG17, one installation after the first verified technical CLOSED.
-- Run as the database owner. No credentials, grant decisions, trading settings
-- or account history are supplied. Enrollment is a separate later transaction.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='12s';
SET LOCAL row_security=off;
DO $install$
BEGIN
 IF (session_user='postgres' AND current_user=session_user AND current_database()='postgres'
   AND current_setting('server_version_num')::int/10000=17
   AND current_setting('session_replication_role')='origin'
   AND current_setting('role')='none'
   AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
   AND pg_try_advisory_xact_lock(72521347) AND pg_try_advisory_xact_lock(72521348)
   AND (SELECT relowner=current_user::regrole FROM pg_class WHERE oid='private.strata_maintenance_window_v1'::regclass)
   AND (SELECT proowner=current_user::regrole FROM pg_proc WHERE oid='private.strata_disable_guard_v1()'::regprocedure)
   AND to_regrole('strata_generation_writer') IS NULL) IS NOT TRUE
 THEN RAISE EXCEPTION 'shared_successor_install_scope'; END IF;
END $install$;

-- Serial, account, lease and retained obligation state must agree at installation
-- and again when enrolling each new worker. A failed attempt cannot unfreeze.
CREATE FUNCTION private.strata_closed_release_v2() RETURNS private.strata_disable_receipt_v1
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off SET lock_timeout='1200ms' AS $$
DECLARE d private.strata_disable_receipt_v1%ROWTYPE;
BEGIN
 IF session_user<>'postgres' OR current_user<>session_user OR current_setting('role')<>'none'
  OR current_setting('transaction_isolation')<>'read committed' OR current_setting('session_replication_role')<>'origin'
  OR NOT pg_try_advisory_xact_lock(72521347) OR NOT pg_try_advisory_xact_lock(72521348)
  OR NOT EXISTS(SELECT FROM pg_class WHERE oid='private.strata_maintenance_window_v1'::regclass AND relowner=current_user::regrole)
 THEN RAISE EXCEPTION 'shared_successor_operator_required'; END IF;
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
 JOIN (SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) w
    USING(window_id,bridge_sha,target_sha)
 JOIN private.strata_maintenance_serial_v1 s ON s.singleton AND s.generation=r.generation+2
 WHERE w.phase='CLOSED' AND r.account_count=(SELECT count(*) FROM public.v13_production_account) FOR UPDATE OF s;
 IF NOT FOUND OR d.post_scope_digest IS DISTINCT FROM private.strata_drain_scope_v1()
  OR d.account_count<=0 OR jsonb_array_length(d.fences) IS DISTINCT FROM d.account_count
  OR (SELECT count(DISTINCT rowdata->>0) FROM jsonb_array_elements(d.fences) rowdata)<>d.account_count
  OR EXISTS(SELECT FROM jsonb_array_elements(d.fences) old
    LEFT JOIN public.v13_production_account a ON a.id=old->>0
    LEFT JOIN private.kalshi_account_worker_lease l ON l.execution_account_id=a.id
    WHERE a.id IS NULL OR a.execution_enabled IS DISTINCT FROM false OR a.kill_switch IS DISTINCT FROM true
     OR a.reserved_micros IS DISTINCT FROM 0 OR a.blocked_reason IS NOT NULL
     OR NOT EXISTS(SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id)
     OR (a.owner_user_id IS NOT NULL AND
       (a.commissioned,l.owner_user_id,l.financial_account_id,l.credential_fingerprint,a.revision,a.owner_control_epoch,l.fencing_token)
       IS DISTINCT FROM (true,a.owner_user_id,a.kalshi_connection_id,a.key_fingerprint,
          (old->>1)::bigint+1,(old->>2)::bigint+1,(old->>3)::bigint+1)))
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
 THEN RAISE EXCEPTION 'shared_successor_not_closed'; END IF;
 RETURN d;
END $$;
REVOKE ALL ON FUNCTION private.strata_closed_release_v2() FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_direct_review_service,strata_direct_review_writer;
DO $$ BEGIN PERFORM private.strata_closed_release_v2(); END $$;

-- Immutable enrollments and separate irrevocable retirement facts. A login,
-- release, generation or window can never be repurposed for a later launch.
CREATE TABLE private.strata_successor_v2(
 generation bigint PRIMARY KEY CHECK(generation>0),
 window_id uuid NOT NULL UNIQUE REFERENCES private.strata_disable_receipt_v1(window_id),
 release_sha text NOT NULL UNIQUE CHECK(release_sha ~ '^[0-9a-f]{40}$'),
 tree_sha text NOT NULL CHECK(tree_sha ~ '^[0-9a-f]{40}$'),
 login_oid oid NOT NULL UNIQUE, login_name name NOT NULL UNIQUE,
 enrolled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(login_name::text='strata_successor_'||release_sha), UNIQUE(generation,window_id)
);
CREATE TABLE private.strata_successor_revocation_v2(
 generation bigint PRIMARY KEY,window_id uuid NOT NULL UNIQUE,
 revoked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(generation,window_id) REFERENCES private.strata_successor_v2(generation,window_id)
);
CREATE FUNCTION private.strata_successor_immutable_v2() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'shared_release_immutable'; END $$;
REVOKE ALL ON FUNCTION private.strata_successor_immutable_v2() FROM PUBLIC;
CREATE TRIGGER release_retained BEFORE UPDATE OR DELETE OR TRUNCATE ON private.strata_successor_v2
 FOR EACH STATEMENT EXECUTE FUNCTION private.strata_successor_immutable_v2();
CREATE TRIGGER release_revocation_retained BEFORE UPDATE OR DELETE OR TRUNCATE ON private.strata_successor_revocation_v2
 FOR EACH STATEMENT EXECUTE FUNCTION private.strata_successor_immutable_v2();

CREATE TABLE private.strata_generation_run_v2(
 request uuid PRIMARY KEY, account text NOT NULL, owner_id uuid NOT NULL,
 epoch bigint NOT NULL, generation bigint NOT NULL REFERENCES private.strata_successor_v2(generation), auth_digest text NOT NULL CHECK(auth_digest ~ '^[0-9a-f]{64}$'),
 reviewed_scope text NOT NULL CHECK(reviewed_scope ~ '^[0-9a-f]{64}$'),
 ready_token bigint, holder text, token bigint, claimed_at timestamptz,
 key_digest text NOT NULL, prepared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(account,epoch), CHECK((holder IS NULL)=(token IS NULL))
);
CREATE TABLE private.strata_generation_entry_v2(
 intent_id text PRIMARY KEY, request uuid NOT NULL REFERENCES private.strata_generation_run_v2(request),
 prepared xid8 NOT NULL, dispatched xid8, admitted xid8
);
-- Per-request transaction ticket. No row can authorize a second transaction.
CREATE TABLE private.strata_generation_ticket_v2(
 request uuid PRIMARY KEY REFERENCES private.strata_generation_run_v2(request),
 xid xid8 NOT NULL UNIQUE, purpose text NOT NULL, auth_expiry timestamptz, intent text
);

REVOKE ALL ON private.strata_successor_v2,private.strata_successor_revocation_v2,
 private.strata_generation_run_v2,private.strata_generation_entry_v2,private.strata_generation_ticket_v2
 FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,strata_direct_review_service,strata_direct_review_writer;
CREATE ROLE strata_generation_writer NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;
GRANT USAGE ON SCHEMA private,public TO strata_generation_writer;
DO $rights$
DECLARE rel regclass;
BEGIN
 FOREACH rel IN ARRAY ARRAY[
 'private.strata_successor_v2'::regclass,'private.strata_successor_revocation_v2'::regclass,
 'private.strata_generation_run_v2'::regclass,'private.strata_generation_entry_v2'::regclass,
 'private.strata_generation_ticket_v2'::regclass] LOOP
   EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
   EXECUTE format('GRANT SELECT ON %s TO strata_generation_writer',rel);
   EXECUTE format('CREATE POLICY shared_read_v2 ON %s FOR SELECT TO strata_generation_writer USING(true)',rel);
   IF rel IN ('private.strata_generation_run_v2'::regclass,'private.strata_generation_entry_v2'::regclass,
              'private.strata_generation_ticket_v2'::regclass) THEN
     EXECUTE format('CREATE POLICY shared_create_v2 ON %s FOR INSERT TO strata_generation_writer WITH CHECK(true)',rel);
     EXECUTE format('CREATE POLICY shared_edit_v2 ON %s FOR UPDATE TO strata_generation_writer USING(true) WITH CHECK(true)',rel);
   END IF;
 END LOOP;
 FOR rel IN SELECT unnest(ARRAY['private.strata_maintenance_serial_v1'::regclass,
   'public.v13_production_account'::regclass,'private.kalshi_account_worker_lease'::regclass,
   'private.strata_owner_arm_attempt'::regclass,'public.v13_production_intent'::regclass,
   'public.v13_live_money_policy'::regclass,'public.strata_configured_stake'::regclass]) LOOP
   IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=rel)
   THEN RAISE EXCEPTION 'shared_writer_requires_rls'; END IF;
   EXECUTE format('CREATE POLICY shared_read_v2 ON %s FOR SELECT TO strata_generation_writer USING(true)',rel);
   EXECUTE format('CREATE POLICY shared_lock_v2 ON %s FOR UPDATE TO strata_generation_writer USING(true) WITH CHECK(false)',rel);
   EXECUTE format('CREATE POLICY shared_no_write_v2 ON %s AS RESTRICTIVE FOR UPDATE TO strata_generation_writer USING(true) WITH CHECK(false)',rel);
 END LOOP;
END $rights$;
GRANT INSERT(request,account,owner_id,epoch,generation,auth_digest,reviewed_scope,key_digest),
 UPDATE(ready_token,holder,token,claimed_at) ON private.strata_generation_run_v2 TO strata_generation_writer;
GRANT INSERT(intent_id,request,prepared), UPDATE(dispatched,admitted) ON private.strata_generation_entry_v2 TO strata_generation_writer;
GRANT INSERT, UPDATE(xid,purpose,auth_expiry,intent) ON private.strata_generation_ticket_v2 TO strata_generation_writer;
GRANT SELECT(account_id) ON private.strata_maintenance_flat_v1 TO strata_generation_writer;
GRANT SELECT(window_id,target_sha,bridge_sha,generation,target_tree) ON private.strata_disable_receipt_v1 TO strata_generation_writer;
CREATE POLICY shared_read_v2 ON private.strata_disable_receipt_v1 FOR SELECT TO strata_generation_writer USING(true);
GRANT SELECT(n,window_id,phase,target_sha,bridge_sha) ON private.strata_maintenance_window_v1 TO strata_generation_writer;
CREATE POLICY shared_read_v2 ON private.strata_maintenance_window_v1 FOR SELECT TO strata_generation_writer USING(true);
-- UPDATE on one immutable identifier permits row locks. Restrictive policies
-- guarantee that no base-table modification can commit under this principal.
GRANT SELECT(singleton,generation), UPDATE(singleton) ON private.strata_maintenance_serial_v1 TO strata_generation_writer;
GRANT SELECT(id,owner_user_id,owner_control_epoch,key_fingerprint,kalshi_connection_id,reserved_micros,execution_enabled,kill_switch,
 commissioned,blocked_reason,policy_id,fee_artifact_digest), UPDATE(id) ON public.v13_production_account TO strata_generation_writer;
GRANT SELECT(execution_account_id,owner_user_id,account_kill,financial_account_id,credential_fingerprint,state,
 arm_requested,fencing_token,holder_id), UPDATE(execution_account_id) ON private.kalshi_account_worker_lease TO strata_generation_writer;
GRANT SELECT(request_id,execution_account_id,owner_user_id,control_epoch,release_commit_sha,scope_digest,expires_at,
 state,final_fee_digest,final_key_fingerprint,final_policy_hash,final_stake_cents), UPDATE(request_id)
 ON private.strata_owner_arm_attempt TO strata_generation_writer;
GRANT SELECT(id,account_id,kind,state,terminal), UPDATE(id) ON public.v13_production_intent TO strata_generation_writer;
GRANT SELECT(id,execution_account_id,state,policy_hash), UPDATE(id) ON public.v13_live_money_policy TO strata_generation_writer;
GRANT SELECT(execution_account_id,configured_stake_cents), UPDATE(execution_account_id)
 ON public.strata_configured_stake TO strata_generation_writer;

-- An inherited login dedicated to one exact build. No role impersonation
-- and no access to the owner, reviewer, observation or installer roles.
CREATE FUNCTION private.strata_successor_login_v2(login oid,sha text) RETURNS boolean
 LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT FROM pg_roles r WHERE r.oid=login AND r.rolname::text='strata_successor_'||sha
    AND r.rolcanlogin AND r.rolinherit AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolreplication OR r.rolcreatedb OR r.rolbypassrls)
    AND (r.rolvaliduntil IS NULL OR r.rolvaliduntil>clock_timestamp())
    AND pg_has_role(r.oid,'strata_api_runtime','USAGE'))
 AND EXISTS(SELECT FROM pg_auth_members m WHERE m.member=login AND m.roleid='strata_api_runtime'::regrole
   AND m.inherit_option AND NOT m.admin_option AND NOT m.set_option)
 AND NOT EXISTS(SELECT FROM pg_auth_members m WHERE m.member=login AND
   (m.roleid<>'strata_api_runtime'::regrole OR m.set_option OR m.admin_option))
 AND NOT EXISTS(SELECT FROM pg_roles p WHERE (pg_has_role(login,p.oid,'USAGE') OR pg_has_role(login,p.oid,'SET'))
   AND (p.rolsuper OR p.rolbypassrls OR p.rolcreaterole OR p.rolcreatedb OR p.rolreplication
    OR p.rolname IN ('strata_direct_review_service','strata_direct_review_writer','strata_champion_policy_writer',
       'strata_generation_writer','strata_maintenance_observer','postgres','service_role','anon','authenticated')))
$$;
REVOKE ALL ON FUNCTION private.strata_successor_login_v2(oid,text) FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_direct_review_service,strata_direct_review_writer;
GRANT EXECUTE ON FUNCTION private.strata_successor_login_v2(oid,text) TO strata_generation_writer;

-- Also callable under READ ONLY. The result carries no customer or session
-- data and cannot act as a ticket. Writes must still acquire the serial lock.
CREATE FUNCTION private.strata_generation_status_v2()
 RETURNS TABLE(generation bigint,window_id uuid,release_sha text,tree_sha text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $$
 SELECT s.generation,p.window_id,p.release_sha,p.tree_sha
 FROM private.strata_maintenance_serial_v1 s
 JOIN private.strata_successor_v2 p ON p.generation=s.generation
 JOIN private.strata_disable_receipt_v1 d ON d.window_id=p.window_id AND d.generation+2=s.generation
 JOIN (SELECT n,window_id,phase,bridge_sha,target_sha FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) w
    ON w.window_id=d.window_id AND w.bridge_sha=d.bridge_sha AND w.target_sha=d.target_sha
 WHERE s.singleton AND w.phase='CLOSED' AND d.target_sha=p.release_sha AND d.target_tree=p.tree_sha
   AND NOT EXISTS(SELECT FROM private.strata_successor_revocation_v2 r WHERE r.generation=p.generation)
   AND p.login_oid=session_user::regrole::oid AND p.login_name=session_user AND current_setting('role')='none'
   AND current_setting('session_replication_role')='origin' AND private.strata_successor_login_v2(p.login_oid,p.release_sha)
$$;
CREATE FUNCTION private.strata_generation_current_v2(revision text,tree text) RETURNS bigint
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $$
DECLARE n bigint;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR NOT pg_try_advisory_xact_lock_shared(72521348)
 THEN RAISE EXCEPTION 'shared_successor_login_required'; END IF;
 SELECT s.generation INTO n FROM private.strata_maintenance_serial_v1 s
 JOIN private.strata_generation_status_v2() p ON p.generation=s.generation
 WHERE s.singleton AND p.release_sha=revision AND p.tree_sha=tree FOR SHARE OF s;
 IF NOT FOUND THEN RAISE EXCEPTION 'shared_successor_not_current'; END IF;
 RETURN n;
END $$;

CREATE FUNCTION private.strata_generation_admit_v2(
 step text,revision_sha text,tree_sha text,g bigint,u uuid,a text,id uuid,e bigint,
 auth text,deadline timestamptz,review text,h text,f bigint,i text) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $$
DECLARE r private.strata_generation_run_v2%ROWTYPE; w record;
 x record; attempt record;
 now_xid xid8:=pg_current_xact_id(); work boolean:=step IN ('PREPARE','DISPATCH','FINAL');
BEGIN
 IF private.strata_generation_current_v2(revision_sha,tree_sha) IS DISTINCT FROM g
    OR step IS NULL OR step NOT IN ('BEGIN','PREPARING','START','STARTING','READ','PREPARE','DISPATCH','FINAL')
    OR (NOT work AND (auth IS NULL OR deadline IS NULL OR NOT isfinite(deadline) OR deadline<=clock_timestamp()))
 THEN RAISE EXCEPTION 'shared_generation_invalid'; END IF;
 SELECT p.kalshi_connection_id,p.key_fingerprint,p.reserved_micros,p.execution_enabled,p.kill_switch,p.fee_artifact_digest,p.policy_id INTO x FROM public.v13_production_account p WHERE p.id=a AND p.owner_user_id=u
     AND p.owner_control_epoch=e AND p.commissioned AND p.blocked_reason IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'shared_owner_epoch_changed'; END IF;
 SELECT l.state,l.arm_requested,l.fencing_token,l.holder_id INTO w FROM private.kalshi_account_worker_lease l WHERE l.execution_account_id=a AND l.owner_user_id=u
   AND NOT l.account_kill AND l.financial_account_id=x.kalshi_connection_id AND l.credential_fingerprint=x.key_fingerprint FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'shared_holder_changed'; END IF;
 IF step='BEGIN' THEN
   IF w.state<>'released' OR w.arm_requested OR x.reserved_micros<>0 OR e<=0 OR EXISTS(
      SELECT FROM private.strata_owner_arm_attempt p WHERE p.execution_account_id=a AND p.control_epoch=e-1
         AND p.state IN ('PREPARING','READY','STARTING','STARTED'))
     OR NOT EXISTS(SELECT FROM private.strata_maintenance_flat_v1 t WHERE t.account_id=a)
   THEN RAISE EXCEPTION 'shared_prior_run_unresolved'; END IF;
   INSERT INTO private.strata_generation_run_v2(request,account,owner_id,epoch,generation,auth_digest,reviewed_scope,key_digest)
     VALUES(id,a,u,e,g,auth,review,x.key_fingerprint);
 ELSE
   SELECT * INTO r FROM private.strata_generation_run_v2 b WHERE b.request=id AND b.account=a AND b.owner_id=u
     AND b.epoch=e AND b.generation=g AND b.key_digest=x.key_fingerprint AND (work OR b.auth_digest=auth) FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'shared_request_unbound'; END IF;
   SELECT state,expires_at,final_key_fingerprint,final_fee_digest,final_policy_hash,final_stake_cents INTO attempt FROM private.strata_owner_arm_attempt p WHERE request_id=id AND execution_account_id=a
     AND owner_user_id=u AND control_epoch=e AND release_commit_sha=revision_sha AND scope_digest=r.reviewed_scope FOR SHARE;
   IF NOT FOUND OR (NOT work AND attempt.expires_at<=clock_timestamp())
    OR attempt.state<>(CASE WHEN work THEN 'STARTED' WHEN step IN ('READ','START') THEN 'READY' ELSE step END)
   THEN RAISE EXCEPTION 'shared_attempt_interrupted'; END IF;
   IF step IN ('START','READ') AND (w.state='released' AND NOT w.arm_requested
       AND w.fencing_token=r.ready_token AND r.claimed_at IS NULL AND x.execution_enabled AND NOT x.kill_switch
       AND x.key_fingerprint=attempt.final_key_fingerprint AND x.fee_artifact_digest=attempt.final_fee_digest
       AND EXISTS(SELECT FROM public.v13_live_money_policy p JOIN public.strata_configured_stake st
          ON st.execution_account_id=p.execution_account_id WHERE p.id=x.policy_id AND p.execution_account_id=a
          AND p.state='APPROVED' AND p.policy_hash=attempt.final_policy_hash AND st.configured_stake_cents=attempt.final_stake_cents
          FOR SHARE OF p,st)) IS NOT TRUE
     THEN RAISE EXCEPTION 'shared_ready_lease_changed'; END IF;
   IF step='READ' THEN RETURN true; END IF;
   IF work THEN
     IF (h=r.holder AND f=r.token AND w.holder_id=h AND w.fencing_token=f AND w.arm_requested AND w.state='owned'
        AND x.execution_enabled AND NOT x.kill_switch AND r.claimed_at IS NOT NULL AND i<>''
        AND x.key_fingerprint=attempt.final_key_fingerprint AND x.fee_artifact_digest=attempt.final_fee_digest
        AND EXISTS(SELECT FROM public.v13_live_money_policy p JOIN public.strata_configured_stake st
          ON st.execution_account_id=p.execution_account_id WHERE p.id=x.policy_id AND p.execution_account_id=a
           AND p.state='APPROVED' AND p.policy_hash=attempt.final_policy_hash AND st.configured_stake_cents=attempt.final_stake_cents
           FOR SHARE OF p,st)) IS NOT TRUE THEN RAISE EXCEPTION 'shared_worker_stale'; END IF;
     IF step='FINAL' THEN
       UPDATE private.strata_generation_entry_v2 b SET admitted=now_xid WHERE b.intent_id=i AND b.request=id
         AND b.dispatched IS NOT NULL AND b.dispatched<>now_xid AND b.admitted IS NULL AND EXISTS(
          SELECT FROM public.v13_production_intent p WHERE p.id=i AND p.account_id=a AND p.kind='ENTRY'
           AND p.state='DISPATCHED' AND NOT p.terminal FOR UPDATE);
       IF NOT FOUND THEN RAISE EXCEPTION 'shared_dispatch_unbound'; END IF;
     END IF;
   END IF;
 END IF;
 INSERT INTO private.strata_generation_ticket_v2(request,xid,purpose,auth_expiry,intent)
   VALUES(id,now_xid,step,deadline,i) ON CONFLICT(request) DO UPDATE SET
    xid=EXCLUDED.xid,purpose=EXCLUDED.purpose,auth_expiry=EXCLUDED.auth_expiry,intent=EXCLUDED.intent;
 RETURN true;
END $$;
-- Keep the existing five triggers. Only make an exception for a request
-- enrolled on the closed pair in the same transaction as the guarded write.
CREATE OR REPLACE FUNCTION private.strata_disable_guard_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $$
DECLARE k text; r private.strata_generation_run_v2%ROWTYPE;
 t private.strata_generation_ticket_v2%ROWTYPE; pinned private.strata_successor_v2%ROWTYPE;
 beat boolean:=false; a record;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'shared_disable_history'; END IF;
 IF TG_TABLE_NAME='strata_owner_maintenance_v1' THEN
    IF TG_NARGS<>0 OR EXISTS (SELECT FROM private.strata_disable_receipt_v1 d WHERE d.window_id=NEW.window_id)
     THEN RAISE EXCEPTION 'shared_disable_no_owner_receipts'; END IF;
    RETURN NEW;
 ELSIF TG_TABLE_NAME='v13_production_account' THEN
    IF TG_OP='INSERT' OR NEW.owner_control_epoch<OLD.owner_control_epoch OR NEW.revision<OLD.revision
      OR (NEW.id,NEW.owner_user_id) IS DISTINCT FROM (OLD.id,OLD.owner_user_id)
    THEN RAISE EXCEPTION 'shared_disable_account'; END IF;
    -- STOP or accounting must not depend on an available release.
    IF (NEW.kill_switch AND NOT NEW.execution_enabled) OR
       (NEW.execution_enabled,NEW.kill_switch) IS NOT DISTINCT FROM (OLD.execution_enabled,OLD.kill_switch)
    THEN RETURN NEW; END IF;
    IF NOT NEW.execution_enabled OR NEW.kill_switch THEN RAISE EXCEPTION 'shared_disable_account'; END IF;
    k:=NEW.id;
 ELSIF TG_TABLE_NAME='kalshi_account_worker_lease' THEN
    IF TG_OP='INSERT' OR NEW.fencing_token<OLD.fencing_token OR
       (NEW.execution_account_id,NEW.owner_user_id) IS DISTINCT FROM (OLD.execution_account_id,OLD.owner_user_id)
    THEN RAISE EXCEPTION 'shared_disable_claim'; END IF;
    IF NEW.holder_id=OLD.holder_id AND NOT NEW.arm_requested AND
     ((NEW.state='killed' AND NEW.account_kill) OR
      (NOT OLD.account_kill AND NOT NEW.account_kill AND (NEW.state='released'
       OR (NEW.state='owned' AND OLD.state='owned' AND NEW.fencing_token=OLD.fencing_token))))
    THEN RETURN NEW; END IF;
    beat:=OLD.state='owned' AND NEW.state='owned' AND OLD.arm_requested AND NEW.arm_requested
      AND (to_jsonb(NEW)-'heartbeat_at')=(to_jsonb(OLD)-'heartbeat_at');
    k:=NEW.execution_account_id;
 ELSIF TG_TABLE_NAME='strata_owner_arm_attempt' THEN
    IF NEW.state NOT IN ('PREPARING','READY','STARTING','STARTED') THEN RETURN NEW; END IF;
    k:=NEW.execution_account_id;
 ELSIF TG_TABLE_NAME='v13_production_intent' THEN
    IF NEW.kind<>'ENTRY' OR NEW.state NOT IN ('PREPARED','DISPATCHED') THEN RETURN NEW; END IF;
    k:=NEW.account_id;
 ELSE RAISE EXCEPTION 'shared_disable_unexpected_relation'; END IF;
 SELECT p.* INTO pinned FROM private.strata_successor_v2 p
  JOIN private.strata_maintenance_serial_v1 s ON s.singleton AND s.generation=p.generation;
 IF NOT FOUND OR private.strata_generation_current_v2(pinned.release_sha,pinned.tree_sha) IS DISTINCT FROM pinned.generation
    THEN RAISE EXCEPTION 'shared_generation_invalid'; END IF;
 SELECT owner_user_id,owner_control_epoch,key_fingerprint,execution_enabled,kill_switch INTO STRICT a FROM public.v13_production_account WHERE id=k FOR UPDATE;
 SELECT * INTO r FROM private.strata_generation_run_v2 WHERE account=k AND owner_id=a.owner_user_id
   AND epoch=a.owner_control_epoch AND generation=pinned.generation AND key_digest=a.key_fingerprint FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'shared_request_unbound'; END IF;
 IF beat THEN
   IF (r.holder=NEW.holder_id AND r.token=NEW.fencing_token AND NEW.credential_fingerprint=r.key_digest
    AND a.execution_enabled AND NOT a.kill_switch AND EXISTS(SELECT FROM private.strata_owner_arm_attempt
       WHERE request_id=r.request AND state IN ('STARTING','STARTED'))) IS TRUE THEN RETURN NEW; END IF;
   RAISE EXCEPTION 'shared_heartbeat_unbound';
 END IF;
 SELECT * INTO t FROM private.strata_generation_ticket_v2 WHERE request=r.request AND xid=pg_current_xact_id();
 IF NOT FOUND OR t.auth_expiry<=clock_timestamp() THEN RAISE EXCEPTION 'shared_transaction_unbound'; END IF;
 IF TG_TABLE_NAME='strata_owner_arm_attempt' THEN
   IF (NEW.request_id,NEW.owner_user_id,NEW.control_epoch,NEW.release_commit_sha,NEW.scope_digest)
      IS DISTINCT FROM (r.request,r.owner_id,r.epoch,pinned.release_sha,r.reviewed_scope)
    OR NEW.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'shared_attempt_changed'; END IF;
   IF NEW.state='PREPARING' AND ((TG_OP='INSERT' AND t.purpose='BEGIN')
       OR (TG_OP='UPDATE' AND t.purpose='PREPARING')) THEN RETURN NEW; END IF;
   IF NEW.state='READY' AND TG_OP='UPDATE' AND t.purpose='PREPARING' THEN
     UPDATE private.strata_generation_run_v2 b SET ready_token=w.fencing_token
       FROM private.kalshi_account_worker_lease w WHERE b.request=r.request AND b.ready_token IS NULL
       AND w.execution_account_id=k AND w.owner_user_id=r.owner_id AND w.state='released' AND NOT w.account_kill
       AND NOT w.arm_requested AND a.execution_enabled AND NOT a.kill_switch;
     IF FOUND THEN RETURN NEW; END IF;
   ELSIF NEW.state='STARTING' AND t.purpose='START' AND r.ready_token IS NOT NULL THEN RETURN NEW;
   ELSIF NEW.state='STARTED' AND t.purpose='STARTING' AND r.claimed_at IS NOT NULL AND EXISTS(
     SELECT FROM private.kalshi_account_worker_lease w WHERE w.execution_account_id=k AND w.state='owned'
     AND w.arm_requested AND NOT w.account_kill AND w.holder_id=r.holder AND w.fencing_token=r.token)
    THEN RETURN NEW;
   END IF;
 ELSIF TG_TABLE_NAME='v13_production_account' THEN
    IF t.purpose='PREPARING' AND NEW.commissioned AND NEW.reserved_micros=0 AND NEW.blocked_reason IS NULL
      AND NEW.owner_control_epoch=OLD.owner_control_epoch AND r.ready_token IS NULL
      AND EXISTS(SELECT FROM private.strata_maintenance_flat_v1 WHERE account_id=k)
    THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='kalshi_account_worker_lease' THEN
    IF t.purpose='STARTING' AND r.claimed_at IS NULL AND OLD.state='released'
       AND NOT OLD.account_kill AND NOT NEW.account_kill AND NEW.arm_requested
       AND OLD.fencing_token=r.ready_token AND a.execution_enabled AND NOT a.kill_switch
       AND (NEW.financial_account_id,NEW.provider_connection_id,NEW.vault_secret_id,NEW.credential_fingerprint)
       IS NOT DISTINCT FROM (OLD.financial_account_id,OLD.provider_connection_id,OLD.vault_secret_id,r.key_digest)
    THEN
     IF NOT OLD.arm_requested AND NEW.state='released' AND NEW.fencing_token=OLD.fencing_token
        AND NEW.holder_id=OLD.holder_id THEN
       UPDATE private.strata_generation_ticket_v2 SET purpose='CLAIM' WHERE request=r.request;
       RETURN NEW;
     END IF;
    ELSIF t.purpose='CLAIM' AND r.claimed_at IS NULL AND OLD.arm_requested AND OLD.state='released'
       AND NOT OLD.account_kill AND NOT NEW.account_kill AND NEW.arm_requested AND NEW.state='owned'
       AND OLD.fencing_token=r.ready_token AND NEW.fencing_token=r.ready_token+1
       AND a.execution_enabled AND NOT a.kill_switch AND
        (NEW.financial_account_id,NEW.provider_connection_id,NEW.vault_secret_id,NEW.credential_fingerprint)
        IS NOT DISTINCT FROM (OLD.financial_account_id,OLD.provider_connection_id,OLD.vault_secret_id,r.key_digest)
    THEN
      UPDATE private.strata_generation_run_v2 SET holder=NEW.holder_id,token=NEW.fencing_token,claimed_at=clock_timestamp()
        WHERE request=r.request AND claimed_at IS NULL;
      IF FOUND THEN RETURN NEW; END IF;
    END IF;
 ELSIF TG_TABLE_NAME='v13_production_intent' AND t.intent=NEW.id THEN
   IF t.purpose='PREPARE' AND TG_OP='INSERT' AND NEW.state='PREPARED' THEN
     INSERT INTO private.strata_generation_entry_v2(intent_id,request,prepared)
       VALUES(NEW.id,r.request,t.xid);
     RETURN NEW;
   ELSIF t.purpose='DISPATCH' AND TG_OP='UPDATE' AND OLD.state='PREPARED' AND NEW.state='DISPATCHED' THEN
     UPDATE private.strata_generation_entry_v2 SET dispatched=t.xid WHERE intent_id=NEW.id AND request=r.request
       AND prepared<>t.xid AND dispatched IS NULL;
     IF FOUND THEN RETURN NEW; END IF;
   END IF;
 END IF;
 RAISE EXCEPTION 'shared_transition_denied';
END $$;
-- A transaction that arms a released lease must finish the matching
-- claim or roll back. The same rule rejects orphan begin/start tickets.
CREATE FUNCTION private.strata_generation_seal_v2() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $$
DECLARE b private.strata_generation_run_v2%ROWTYPE; p record;
BEGIN
 IF NEW.auth_expiry IS NOT NULL AND clock_timestamp()>=NEW.auth_expiry THEN
   RAISE EXCEPTION 'shared_session_expired';
 END IF;
 SELECT * INTO STRICT b FROM private.strata_generation_run_v2 WHERE request=NEW.request;
 SELECT state,expires_at INTO STRICT p FROM private.strata_owner_arm_attempt WHERE request_id=b.request;
 IF (NEW.purpose='CLAIM' AND b.claimed_at IS NULL) OR
    (NEW.purpose='BEGIN' AND p.state<>'PREPARING') OR
    (NEW.purpose='START' AND p.state<>'STARTING') OR
    (NEW.auth_expiry IS NOT NULL AND (p.expires_at<=clock_timestamp() OR NOT EXISTS(
       SELECT FROM public.v13_production_account a WHERE a.id=b.account AND a.owner_user_id=b.owner_id
         AND a.owner_control_epoch=b.epoch)))
 THEN RAISE EXCEPTION 'shared_incomplete_transition'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.strata_generation_seal_v2() FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_direct_review_service,strata_direct_review_writer;
CREATE CONSTRAINT TRIGGER shared_generation_seal AFTER INSERT OR UPDATE ON private.strata_generation_ticket_v2
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.strata_generation_seal_v2();


-- Only the installer role receives grant options on the three session gates.
-- The temporary SET edge exists solely to finish transferring ownership here.
GRANT strata_generation_writer TO postgres WITH SET TRUE, INHERIT FALSE;
GRANT CREATE ON SCHEMA private TO strata_generation_writer;
REVOKE ALL ON FUNCTION private.strata_generation_current_v2(text,text), private.strata_generation_admit_v2(text,text,text,bigint,uuid,text,uuid,bigint,text,timestamptz,text,text,bigint,text), private.strata_generation_status_v2(),
 private.strata_disable_guard_v1(), private.strata_generation_seal_v2()
 FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,strata_direct_review_service,strata_direct_review_writer;
ALTER FUNCTION private.strata_disable_guard_v1() OWNER TO strata_generation_writer;
ALTER FUNCTION private.strata_generation_seal_v2() OWNER TO strata_generation_writer;
ALTER FUNCTION private.strata_generation_current_v2(text,text) OWNER TO strata_generation_writer;
ALTER FUNCTION private.strata_generation_admit_v2(text,text,text,bigint,uuid,text,uuid,bigint,text,timestamptz,text,text,bigint,text) OWNER TO strata_generation_writer;
ALTER FUNCTION private.strata_generation_status_v2() OWNER TO strata_generation_writer;
REVOKE CREATE ON SCHEMA private FROM strata_generation_writer;
SET LOCAL ROLE strata_generation_writer;
GRANT EXECUTE ON FUNCTION private.strata_generation_current_v2(text,text), private.strata_generation_admit_v2(text,text,text,bigint,uuid,text,uuid,bigint,text,timestamptz,text,text,bigint,text), private.strata_generation_status_v2() TO postgres WITH GRANT OPTION;
RESET ROLE;
REVOKE strata_generation_writer FROM postgres;
DO $cleanup$
BEGIN
 IF EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.grantor JOIN pg_roles u ON u.oid=m.member
     WHERE m.member='strata_generation_writer'::regrole OR
       (m.roleid='strata_generation_writer'::regrole AND NOT (
        g.oid=10 AND g.rolsuper AND u.rolname='postgres' AND u.rolcreaterole AND NOT u.rolsuper
        AND m.admin_option AND NOT m.set_option AND NOT m.inherit_option)))
 THEN RAISE EXCEPTION 'shared_writer_membership_drift'; END IF;
END $cleanup$;

-- Compare with the authenticated release tuple recorded by the drain. Neither
-- a login name nor a caller-supplied revision creates release authority.
CREATE FUNCTION private.strata_enroll_successor_v2(id uuid,bridge text,target text,tree text,newlogin name)
 RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE d private.strata_disable_receipt_v1%ROWTYPE; who oid;
BEGIN
 d:=private.strata_closed_release_v2();
 SELECT oid INTO who FROM pg_roles WHERE rolname=newlogin;
 IF (id,bridge,target,tree) IS DISTINCT FROM (d.window_id,d.bridge_sha,d.target_sha,d.target_tree)
    OR who IS NULL OR private.strata_successor_login_v2(who,target) IS NOT TRUE
    OR EXISTS(SELECT FROM private.strata_successor_v2 p WHERE
      p.login_oid=who OR p.login_name=newlogin OR p.generation>=d.generation+2 OR p.release_sha=target
      OR NOT EXISTS(SELECT FROM private.strata_successor_revocation_v2 r WHERE r.generation=p.generation))
    OR EXISTS(SELECT FROM pg_roles p WHERE (p.oid=who OR pg_has_role(who,p.oid,'USAGE') OR pg_has_role(who,p.oid,'SET'))
      AND (has_function_privilege(p.oid,'private.strata_maintenance_phase_v1(uuid,text,text,text)','EXECUTE')
       OR has_function_privilege(p.oid,'private.strata_generation_current_v2(text,text)','EXECUTE')
       OR has_function_privilege(p.oid,'private.strata_generation_admit_v2(text,text,text,bigint,uuid,text,uuid,bigint,text,timestamptz,text,text,bigint,text)','EXECUTE')
       OR has_function_privilege(p.oid,'private.strata_generation_status_v2()','EXECUTE')))
 THEN RAISE EXCEPTION 'shared_successor_enrollment_denied'; END IF;
 INSERT INTO private.strata_successor_v2(generation,window_id,release_sha,tree_sha,login_oid,login_name)
   VALUES(d.generation+2,id,target,tree,who,newlogin);
 EXECUTE format('GRANT EXECUTE ON FUNCTION private.strata_generation_current_v2(text,text), private.strata_generation_admit_v2(text,text,text,bigint,uuid,text,uuid,bigint,text,timestamptz,text,text,bigint,text), private.strata_generation_status_v2() TO %I',newlogin);
 IF NOT EXISTS(SELECT FROM pg_roles WHERE oid=who AND rolname=newlogin
    AND has_function_privilege(who,'private.strata_generation_current_v2(text,text)','EXECUTE')
    AND has_function_privilege(who,'private.strata_generation_admit_v2(text,text,text,bigint,uuid,text,uuid,bigint,text,timestamptz,text,text,bigint,text)','EXECUTE')
    AND has_function_privilege(who,'private.strata_generation_status_v2()','EXECUTE'))
 THEN RAISE EXCEPTION 'shared_successor_acl_drift'; END IF;
 RETURN d.generation+2;
END $$;

-- A safety retirement needs no live worker, valid credential or open window.
-- All generation admissions share this xact lock up to their wire boundary.
CREATE FUNCTION private.strata_revoke_successor_v2(id uuid,g bigint)
 RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off SET lock_timeout='1200ms' AS $$
DECLARE principal name;
BEGIN
 IF current_user<>session_user OR session_user<>'postgres' OR current_setting('role')<>'none'
    OR current_setting('transaction_isolation')<>'read committed' OR current_setting('session_replication_role')<>'origin'
    OR NOT EXISTS(SELECT FROM pg_class WHERE oid='private.strata_maintenance_window_v1'::regclass AND relowner=current_user::regrole)
 THEN RAISE EXCEPTION 'shared_successor_operator_required'; END IF;
 PERFORM pg_advisory_xact_lock(72521348);
 INSERT INTO private.strata_successor_revocation_v2(window_id,generation)
  SELECT p.window_id,p.generation FROM private.strata_successor_v2 p WHERE p.window_id=id AND p.generation=g
   AND NOT EXISTS(SELECT FROM private.strata_successor_revocation_v2 r WHERE r.generation=g);
 IF NOT FOUND THEN RAISE EXCEPTION 'shared_successor_revocation_denied'; END IF;
 SELECT login.rolname INTO principal FROM private.strata_successor_v2 p
  JOIN pg_roles login ON login.oid=p.login_oid WHERE p.generation=g;
 IF FOUND THEN
   EXECUTE format('REVOKE EXECUTE ON FUNCTION private.strata_generation_current_v2(text,text), private.strata_generation_admit_v2(text,text,text,bigint,uuid,text,uuid,bigint,text,timestamptz,text,text,bigint,text), private.strata_generation_status_v2() FROM %I',principal);
 END IF;
 RETURN g;
END $$;
REVOKE ALL ON FUNCTION private.strata_enroll_successor_v2(uuid,text,text,text,name),
 private.strata_revoke_successor_v2(uuid,bigint)
 FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,strata_direct_review_service,strata_direct_review_writer;
COMMIT;
