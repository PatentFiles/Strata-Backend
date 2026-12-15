-- Disposable-only successor to the shared-disable experiment. Run after
-- CLOSED. Neither an installation nor closure enables any account.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='5s';
DO $$
BEGIN
 IF (session_user='v13_test' AND current_user=session_user AND
     current_database() ~ '^v13_disposable_[0-9]+$' AND current_setting('server_version_num')::int/10000=17
     AND host(inet_client_addr())='127.0.0.1' AND host(inet_server_addr())='127.0.0.1'
     AND current_setting('session_replication_role')='origin' AND current_setting('transaction_isolation')='read committed'
     AND pg_try_advisory_xact_lock(72521347) AND pg_try_advisory_xact_lock(72521348)) IS NOT TRUE
 THEN RAISE EXCEPTION 'shared_successor_disposable_only'; END IF;
 LOCK TABLE public.v13_production_account,private.kalshi_account_worker_lease,private.strata_owner_arm_attempt,
   public.v13_production_intent,private.strata_maintenance_window_v1 IN SHARE ROW EXCLUSIVE MODE;
 IF NOT EXISTS(SELECT FROM private.strata_disable_receipt_v1 d JOIN
       (SELECT * FROM private.strata_maintenance_window_v1 t ORDER BY t.n DESC LIMIT 1) w
       USING(window_id,bridge_sha,target_sha) JOIN private.strata_maintenance_serial_v1 s
       ON s.singleton AND s.generation=d.generation+2
       WHERE w.phase='CLOSED' AND d.account_count=(SELECT count(*) FROM public.v13_production_account))
    OR EXISTS(SELECT FROM public.v13_production_account a WHERE a.execution_enabled OR NOT a.kill_switch OR
           NOT EXISTS(SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id))
    OR EXISTS(SELECT FROM private.kalshi_account_worker_lease WHERE state<>'released' OR account_kill OR arm_requested)
    OR (SELECT count(*) FROM pg_trigger WHERE tgfoid='private.strata_disable_guard_v1()'::regprocedure AND tgenabled='O')<>5
 THEN RAISE EXCEPTION 'shared_successor_not_closed'; END IF;
END $$;

-- No credential, public role or release attestation is provisioned here.
-- Only the disposable test operator supplies an isolated per-release role.
CREATE TABLE private.strata_successor_v2(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 generation bigint NOT NULL CHECK(generation>0), window_id uuid NOT NULL,
 release_sha text NOT NULL CHECK(release_sha ~ '^[0-9a-f]{40}$'),
 tree_sha text NOT NULL CHECK(tree_sha ~ '^[0-9a-f]{40}$'),
 login_oid oid NOT NULL, revoked_at timestamptz
);
CREATE FUNCTION private.strata_successor_revoke_only_v2() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP<>'UPDATE' OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
   OR (to_jsonb(OLD)-'revoked_at')<>(to_jsonb(NEW)-'revoked_at')
 THEN RAISE EXCEPTION 'shared_release_immutable'; END IF;
 NEW.revoked_at:=clock_timestamp();
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.strata_successor_revoke_only_v2() FROM PUBLIC;
CREATE TRIGGER release_retained BEFORE UPDATE OR DELETE ON private.strata_successor_v2
 FOR EACH ROW EXECUTE FUNCTION private.strata_successor_revoke_only_v2();
CREATE TABLE private.strata_generation_run_v2(
 request uuid PRIMARY KEY, account text NOT NULL, owner_id uuid NOT NULL,
 epoch bigint NOT NULL, generation bigint NOT NULL, auth_digest text NOT NULL CHECK(auth_digest ~ '^[0-9a-f]{64}$'),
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
REVOKE ALL ON private.strata_successor_v2,private.strata_generation_run_v2,private.strata_generation_entry_v2,
 private.strata_generation_ticket_v2 FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,
 strata_direct_review_service,strata_direct_review_writer,maintenance_successor;

CREATE FUNCTION private.strata_generation_current_v2(revision text,tree text) RETURNS bigint
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE n bigint;
BEGIN
 IF (session_user='maintenance_successor' AND current_setting('role')='none'
    AND current_setting('transaction_isolation')='read committed'
    AND current_setting('session_replication_role')='origin'
    AND pg_has_role(session_user,'strata_api_runtime','USAGE')
    AND pg_try_advisory_xact_lock_shared(72521348)
    AND NOT EXISTS(SELECT FROM pg_roles p WHERE pg_has_role(session_user,p.oid,'SET') AND
     (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication
       OR rolname IN ('strata_direct_review_service','strata_direct_review_writer')))) IS NOT TRUE
 THEN RAISE EXCEPTION 'shared_successor_login_required'; END IF;
 SELECT s.generation INTO n FROM private.strata_maintenance_serial_v1 s
 JOIN private.strata_successor_v2 p ON p.generation=s.generation AND p.singleton
 JOIN private.strata_disable_receipt_v1 d ON d.window_id=p.window_id AND d.generation+2=s.generation
 JOIN (SELECT * FROM private.strata_maintenance_window_v1 t ORDER BY t.n DESC LIMIT 1) w
  ON w.window_id=d.window_id AND w.bridge_sha=d.bridge_sha AND w.target_sha=d.target_sha
 WHERE s.singleton AND w.phase='CLOSED' AND p.revoked_at IS NULL AND p.release_sha=revision
  AND p.tree_sha=tree AND d.target_sha=revision AND p.login_oid=session_user::regrole::oid
 FOR SHARE OF s,p;
 IF NOT FOUND THEN RAISE EXCEPTION 'shared_successor_not_current'; END IF;
 RETURN n;
END $$;

CREATE FUNCTION private.strata_generation_admit_v2(
 step text,revision_sha text,tree_sha text,g bigint,u uuid,a text,id uuid,e bigint,
 auth text,deadline timestamptz,review text,h text,f bigint,i text) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE r private.strata_generation_run_v2%ROWTYPE; w private.kalshi_account_worker_lease%ROWTYPE;
 x public.v13_production_account%ROWTYPE; attempt private.strata_owner_arm_attempt%ROWTYPE;
 now_xid xid8:=pg_current_xact_id(); work boolean:=step IN ('PREPARE','DISPATCH','FINAL');
BEGIN
 IF private.strata_generation_current_v2(revision_sha,tree_sha) IS DISTINCT FROM g
    OR step IS NULL OR step NOT IN ('BEGIN','PREPARING','START','STARTING','READ','PREPARE','DISPATCH','FINAL')
    OR (NOT work AND (auth IS NULL OR deadline IS NULL OR NOT isfinite(deadline) OR deadline<=clock_timestamp()))
 THEN RAISE EXCEPTION 'shared_generation_invalid'; END IF;
 SELECT * INTO x FROM public.v13_production_account p WHERE p.id=a AND p.owner_user_id=u
     AND p.owner_control_epoch=e AND p.commissioned AND p.blocked_reason IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'shared_owner_epoch_changed'; END IF;
 SELECT * INTO w FROM private.kalshi_account_worker_lease l WHERE l.execution_account_id=a AND l.owner_user_id=u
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
   SELECT * INTO attempt FROM private.strata_owner_arm_attempt p WHERE request_id=id AND execution_account_id=a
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
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE k text; r private.strata_generation_run_v2%ROWTYPE;
 t private.strata_generation_ticket_v2%ROWTYPE; pinned private.strata_successor_v2%ROWTYPE;
 beat boolean:=false; a public.v13_production_account%ROWTYPE;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'shared_disable_history'; END IF;
 IF TG_TABLE_NAME='strata_owner_maintenance_v1' THEN
    IF TG_NARGS<>1 OR NEW.window_id::text IS NOT DISTINCT FROM TG_ARGV[0]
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
 SELECT * INTO STRICT pinned FROM private.strata_successor_v2 WHERE singleton;
 IF private.strata_generation_current_v2(pinned.release_sha,pinned.tree_sha)<>pinned.generation
    THEN RAISE EXCEPTION 'shared_generation_invalid'; END IF;
 SELECT * INTO STRICT a FROM public.v13_production_account WHERE id=k FOR UPDATE;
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
REVOKE ALL ON FUNCTION private.strata_generation_current_v2(text,text),
 private.strata_generation_admit_v2(text,text,text,bigint,uuid,text,uuid,bigint,text,timestamptz,text,text,bigint,text)
 FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,strata_direct_review_service,strata_direct_review_writer;
GRANT EXECUTE ON FUNCTION private.strata_generation_current_v2(text,text),
 private.strata_generation_admit_v2(text,text,text,bigint,uuid,text,uuid,bigint,text,timestamptz,text,text,bigint,text)
 TO maintenance_successor;
-- A transaction that arms a released lease must finish the matching
-- claim or roll back. The same rule rejects orphan begin/start tickets.
CREATE FUNCTION private.strata_generation_seal_v2() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE b private.strata_generation_run_v2%ROWTYPE; p private.strata_owner_arm_attempt%ROWTYPE;
BEGIN
 IF NEW.auth_expiry IS NOT NULL AND clock_timestamp()>=NEW.auth_expiry THEN
   RAISE EXCEPTION 'shared_session_expired';
 END IF;
 SELECT * INTO STRICT b FROM private.strata_generation_run_v2 WHERE request=NEW.request;
 SELECT * INTO STRICT p FROM private.strata_owner_arm_attempt WHERE request_id=b.request;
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
 strata_api_runtime,strata_direct_review_service,strata_direct_review_writer,maintenance_successor;
CREATE CONSTRAINT TRIGGER shared_generation_seal AFTER INSERT OR UPDATE ON private.strata_generation_ticket_v2
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.strata_generation_seal_v2();
COMMIT;
