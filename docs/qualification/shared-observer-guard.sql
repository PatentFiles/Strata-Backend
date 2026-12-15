-- After shared-inventory-inbox.sql, before creating any
-- observation. Neither operator nor observer can consume a detached snapshot.
-- Revocation of a PostgreSQL backend is visible when PostgreSQL releases
-- its session locks. Trading safety comes from the uninterrupted PIN and
-- durable disable guards, not any assumption about remote TCP liveness.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='5s';
SET LOCAL row_security=off;
DO $$
BEGIN
 IF (current_user='postgres' AND session_user=current_user AND current_database()='postgres'
  AND current_setting('role')='none' AND current_setting('server_version_num')::int/10000=17
  AND current_setting('session_replication_role')='origin'
  AND EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolcreaterole AND NOT rolsuper)
  AND pg_try_advisory_xact_lock(72521347) AND pg_try_advisory_xact_lock(72521348)
  AND EXISTS(SELECT FROM pg_class WHERE oid='private.strata_drain_observation_v1'::regclass
   AND relowner=current_user::regrole AND relrowsecurity)) IS NOT TRUE
 THEN RAISE EXCEPTION 'drain_guard_scope'; END IF;
 LOCK TABLE private.strata_drain_observation_v1,private.strata_disable_receipt_v1 IN SHARE ROW EXCLUSIVE MODE;
 IF EXISTS(SELECT FROM private.strata_drain_observation_v1) OR EXISTS(SELECT FROM private.strata_disable_receipt_v1)
 THEN RAISE EXCEPTION 'drain_guard_prior_evidence'; END IF;
END $$;

CREATE TABLE private.strata_boot_hold_v2 (
 observation_id uuid PRIMARY KEY REFERENCES private.strata_inventory_inbox_v1(id),
 window_id uuid NOT NULL, generation bigint NOT NULL, observer_pid int NOT NULL,
 observer_start timestamptz NOT NULL, UNIQUE(window_id,boot), issued_xid xid8 NOT NULL,
 boot uuid NOT NULL, deployment uuid NOT NULL, replica uuid NOT NULL, observed_at timestamptz NOT NULL,
 FOREIGN KEY(observation_id) REFERENCES private.strata_drain_observation_v1(id) DEFERRABLE INITIALLY DEFERRED
);
ALTER TABLE private.strata_boot_hold_v2 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_boot_hold_v2 FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,
 strata_direct_review_service,strata_direct_review_writer,strata_inventory_uploader,strata_maintenance_observer;
CREATE TRIGGER retain BEFORE UPDATE OR DELETE OR TRUNCATE ON private.strata_boot_hold_v2
 FOR EACH STATEMENT EXECUTE FUNCTION private.strata_retain_drain_v1();

-- Only called inside the observer INSERT transaction, after Ed25519, census
-- and all-account signed checks. No password or signing material is stored.
CREATE FUNCTION private.strata_hold_boot_v2(p_id uuid,p_document text) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE i private.strata_inventory_inbox_v1%ROWTYPE;
BEGIN
 IF (session_user='strata_maintenance_observer' AND current_setting('role')='none'
     AND current_setting('session_replication_role')='origin'
     AND current_setting('transaction_isolation')='read committed'
     AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
     AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=session_user::regrole))
     IS NOT TRUE THEN RAISE EXCEPTION 'drain_boot_login'; END IF;
 SELECT * INTO i FROM private.strata_inventory_inbox_v1 WHERE id=p_id AND document=p_document;
 IF NOT FOUND OR i.observed_at NOT BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp()
    OR NOT EXISTS(SELECT FROM (SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) w
      JOIN private.strata_drain_trust_v1 t USING(window_id,bridge_sha,target_sha)
      JOIN private.strata_maintenance_serial_v1 s ON s.singleton AND s.generation=i.generation
      WHERE w.window_id=i.window_id AND w.phase='PIN')
    OR EXISTS(SELECT FROM private.strata_boot_hold_v2 b WHERE b.observer_pid=pg_backend_pid()
        AND (b.issued_xid=pg_current_xact_id() OR b.observed_at>=clock_timestamp()-interval '5 seconds'))
 THEN RAISE EXCEPTION 'drain_boot_invalid'; END IF;
 -- Two independent session locks, one per window and one per signed envelope.
 -- The collector destroys the physical session on any failed attempt.
 IF NOT pg_try_advisory_lock(72521349,hashtext(i.window_id::text))
   OR NOT pg_try_advisory_lock(72521350,hashtext(i.id::text))
 THEN RAISE EXCEPTION 'drain_boot_busy'; END IF;
 INSERT INTO private.strata_boot_hold_v2 VALUES
    (i.id,i.window_id,i.generation,pg_backend_pid(),
     (SELECT backend_start FROM pg_stat_activity WHERE pid=pg_backend_pid() AND usename=session_user AND datname=current_database()),
     pg_current_xact_id(),i.boot,i.deployment,i.replica,i.observed_at);
END $$;
REVOKE ALL ON FUNCTION private.strata_hold_boot_v2(uuid,text) FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_direct_review_service,strata_direct_review_writer,strata_inventory_uploader;
GRANT EXECUTE ON FUNCTION private.strata_hold_boot_v2(uuid,text) TO strata_maintenance_observer;

CREATE FUNCTION private.strata_check_boot_v2() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE ob private.strata_drain_observation_v1%ROWTYPE;
        b private.strata_boot_hold_v2%ROWTYPE;
        consuming boolean:=TG_TABLE_NAME='strata_disable_receipt_v1';
BEGIN
 IF consuming THEN
  IF session_user<>'postgres' OR current_setting('role')<>'none' THEN RAISE EXCEPTION 'drain_operator_required'; END IF;
  SELECT * INTO STRICT ob FROM private.strata_drain_observation_v1 WHERE id=NEW.observation_id;
  IF (NEW.window_id,NEW.generation,NEW.bridge_sha,NEW.target_sha,NEW.bridge_tree,NEW.target_tree,NEW.observed_digest)
    IS DISTINCT FROM (ob.window_id,ob.generation+1,ob.bridge_sha,ob.target_sha,ob.bridge_tree,ob.target_tree,ob.observed_digest)
  THEN RAISE EXCEPTION 'drain_boot_mismatch'; END IF;
 ELSE
  ob:=NEW;
 END IF;
 PERFORM pg_stat_clear_snapshot();
 SELECT * INTO b FROM private.strata_boot_hold_v2 WHERE observation_id=ob.id;
 IF NOT FOUND OR (b.window_id,b.generation,b.observed_at) IS DISTINCT FROM
      (ob.window_id,ob.generation,ob.oldest_observation)
   OR (NOT consuming AND (b.issued_xid<>pg_current_xact_id() OR b.observer_pid<>pg_backend_pid()
      OR session_user<>'strata_maintenance_observer'))
   OR b.observed_at NOT BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp()
   OR NOT EXISTS(SELECT FROM (SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) w
     JOIN private.strata_maintenance_serial_v1 s ON s.singleton
     WHERE w.phase='PIN' AND (w.window_id,w.bridge_sha,w.target_sha,s.generation)=
        (ob.window_id,ob.bridge_sha,ob.target_sha,NEW.generation))
   OR NOT EXISTS(SELECT FROM pg_stat_activity a JOIN pg_stat_ssl tls USING(pid)
       WHERE a.pid=b.observer_pid AND a.backend_start=b.observer_start AND a.usename='strata_maintenance_observer'
         AND a.datname=current_database() AND a.backend_type='client backend' AND tls.ssl)
   OR (SELECT count(*) FROM pg_locks l WHERE l.locktype='advisory' AND l.pid=b.observer_pid
        AND l.database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND l.objsubid=2
        AND l.granted AND l.mode='ExclusiveLock' AND
        ((l.classid=72521349 AND l.objid=hashtext(b.window_id::text)::oid)
          OR (l.classid=72521350 AND l.objid=hashtext(b.observation_id::text)::oid)))<>2
 THEN RAISE EXCEPTION 'drain_boot_gone_or_expired'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.strata_check_boot_v2() FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_direct_review_service,strata_direct_review_writer,strata_inventory_uploader,strata_maintenance_observer;
CREATE TRIGGER require_boot BEFORE INSERT ON private.strata_drain_observation_v1
 FOR EACH ROW EXECUTE FUNCTION private.strata_check_boot_v2();
CREATE TRIGGER require_boot BEFORE INSERT ON private.strata_disable_receipt_v1
 FOR EACH ROW EXECUTE FUNCTION private.strata_check_boot_v2();
CREATE CONSTRAINT TRIGGER commit_boot AFTER INSERT ON private.strata_disable_receipt_v1
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.strata_check_boot_v2();
COMMIT;
