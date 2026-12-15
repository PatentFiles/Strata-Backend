-- Optional transport only, after shared-drain-trust.sql. The sender cannot
-- issue evidence. Every document remains untrusted until verified by the collector.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='5s';
DO $$
BEGIN
 IF (session_user='postgres' AND current_user=session_user AND current_setting('role')='none'
   AND current_database()='postgres' AND current_setting('server_version_num')::int/10000=17
   AND current_setting('session_replication_role')='origin'
   AND pg_has_role(session_user,'pg_read_all_stats','USAGE')
   AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
   AND EXISTS(SELECT FROM pg_class WHERE oid='private.strata_drain_trust_v1'::regclass
       AND relowner=current_user::regrole AND relrowsecurity)
   AND pg_try_advisory_xact_lock(72521347) AND pg_try_advisory_xact_lock(72521348)
   AND NOT EXISTS(SELECT FROM private.strata_owner_maintenance_v1)
   AND NOT EXISTS(SELECT FROM private.strata_drain_observation_v1)
   AND NOT EXISTS(SELECT FROM private.strata_disable_receipt_v1)
   AND (NOT EXISTS(SELECT FROM private.strata_maintenance_window_v1) OR
       ((SELECT count(*) FROM private.strata_maintenance_window_v1)=1
         AND EXISTS(SELECT FROM private.strata_maintenance_window_v1 WHERE phase='PIN')
         AND EXISTS(SELECT FROM private.strata_maintenance_serial_v1 WHERE singleton AND generation=1)
         AND (SELECT count(*) FROM pg_trigger WHERE tgfoid='private.strata_pin_fence_v1()'::regprocedure
           AND tgenabled IN ('O','A') AND NOT tgisinternal)=5))) IS NOT TRUE
 THEN RAISE EXCEPTION 'inventory_install_refused'; END IF;
END $$;

CREATE ROLE strata_inventory_uploader NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;
GRANT USAGE ON SCHEMA private TO strata_inventory_uploader;
CREATE TABLE private.strata_inventory_inbox_v1(
 id uuid PRIMARY KEY, document text NOT NULL CHECK(octet_length(document) BETWEEN 1 AND 4096),
 boot uuid NOT NULL, slot int NOT NULL CHECK(slot BETWEEN 1 AND 32), UNIQUE(boot,slot),
 window_id uuid NOT NULL REFERENCES private.strata_drain_trust_v1(window_id),
 generation bigint NOT NULL CHECK(generation>0), deployment uuid NOT NULL, replica uuid NOT NULL,
 observed_at timestamptz NOT NULL
);
ALTER TABLE private.strata_inventory_inbox_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_inventory_inbox_v1 FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_direct_review_service,strata_direct_review_writer,
 strata_inventory_uploader,strata_maintenance_observer;
CREATE TRIGGER retain BEFORE UPDATE OR DELETE OR TRUNCATE ON private.strata_inventory_inbox_v1
 FOR EACH STATEMENT EXECUTE FUNCTION private.strata_retain_drain_v1();

CREATE FUNCTION private.strata_inbox_session_v1(principal name) RETURNS boolean
 LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT session_user=principal AND current_setting('role')='none' AND current_setting('row_security')='on'
   AND current_setting('session_replication_role')='origin'
   AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
   AND EXISTS(SELECT FROM pg_roles r WHERE r.rolname=session_user AND r.rolcanlogin AND NOT
      (r.rolsuper OR r.rolinherit OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
     AND NOT EXISTS(SELECT FROM pg_auth_members m WHERE m.member=r.oid OR
        (m.roleid=r.oid AND (m.inherit_option OR m.set_option OR m.member<>'postgres'::regrole))))
$$;
REVOKE ALL ON FUNCTION private.strata_inbox_session_v1(name) FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_inventory_uploader,strata_maintenance_observer;

CREATE FUNCTION private.strata_inventory_upload_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on SET lock_timeout='1200ms' AS $$
DECLARE obj jsonb; p jsonb; t private.strata_drain_trust_v1%ROWTYPE;
BEGIN
 IF (private.strata_inbox_session_v1('strata_inventory_uploader')
   AND current_setting('transaction_isolation')='read committed'
   AND octet_length(NEW.document) BETWEEN 1 AND 4096
   AND NEW.document IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN
   RAISE EXCEPTION 'inventory_upload_refused';
 END IF;
 obj:=NEW.document::jsonb;
 p:=obj->'payload';
 NEW.id:=(p->>'id')::uuid;
 NEW.boot:=(p->>'boot')::uuid;
 NEW.deployment:=(p->>'deployment')::uuid;
 NEW.replica:=(p->>'replica')::uuid;
 NEW.window_id:=(p->>'windowId')::uuid;
 NEW.generation:=(p->>'generation')::bigint;
 NEW.observed_at:=to_timestamp((p->>'observedAtMs')::bigint/1000.0);
 PERFORM FROM private.strata_maintenance_serial_v1 WHERE singleton AND generation=NEW.generation FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'inventory_generation_refused'; END IF;
 SELECT trust.* INTO STRICT t FROM private.strata_drain_trust_v1 trust
 JOIN (SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) w
 USING(window_id,bridge_sha,target_sha)
 WHERE w.phase='PIN' AND w.window_id=NEW.window_id;
 IF (NEW.observed_at BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp()
   AND obj-'payload'-'signature'='{}'::jsonb AND jsonb_typeof(obj->'signature')='string'
   AND obj->>'signature' ~ '^[A-Za-z0-9+/]{86}==$'
   AND p=jsonb_build_object('version','STRATA_DRAIN_INVENTORY_V1','id',NEW.id,'boot',NEW.boot,
      'observedAtMs',(p->>'observedAtMs')::bigint,'windowId',t.window_id,'generation',NEW.generation::text,
      'bridge',t.bridge_sha,'target',t.target_sha,'bridgeTree',t.bridge_tree,'targetTree',t.target_tree,
      'project',t.project_id,'environment',t.environment_id,'service',t.service_id,
      'deployment',NEW.deployment,'replica',NEW.replica,'activeReplicas',jsonb_build_array(NEW.replica),
      'processes',1,'previousReplicasDrained',true,'deploymentFrozen',true)
   AND pg_try_advisory_xact_lock(hashtextextended('strata:inventory:'||NEW.boot::text,0))) IS NOT TRUE
 THEN RAISE EXCEPTION 'inventory_scope_refused'; END IF;
 -- UNIQUE and CHECK enforce the bound independently of snapshot visibility.
 SELECT coalesce(max(slot),0)+1 INTO NEW.slot FROM private.strata_inventory_inbox_v1 WHERE boot=NEW.boot;
 IF NEW.slot>32 THEN RAISE EXCEPTION 'inventory_limit'; END IF;
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'inventory_upload_refused';
END $$;
REVOKE ALL ON FUNCTION private.strata_inventory_upload_v1() FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_inventory_uploader,strata_maintenance_observer;
CREATE TRIGGER accept_envelope BEFORE INSERT ON private.strata_inventory_inbox_v1
 FOR EACH ROW EXECUTE FUNCTION private.strata_inventory_upload_v1();
CREATE POLICY delivery ON private.strata_inventory_inbox_v1 FOR INSERT TO strata_inventory_uploader
 WITH CHECK(session_user=current_user AND current_user='strata_inventory_uploader');
GRANT INSERT(document) ON private.strata_inventory_inbox_v1 TO strata_inventory_uploader;

CREATE FUNCTION private.strata_read_inventory_v1(b text,t text,bt text,tt text,p uuid,e uuid,s uuid,d uuid,r uuid,k uuid)
 RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $$
 SELECT i.document FROM private.strata_inventory_inbox_v1 i
 JOIN private.strata_drain_trust_v1 a ON a.window_id=i.window_id
 JOIN (SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) w
 ON (w.window_id,w.phase,w.bridge_sha,w.target_sha)=(a.window_id,'PIN',a.bridge_sha,a.target_sha)
 JOIN private.strata_maintenance_serial_v1 g ON g.singleton AND g.generation=i.generation
 WHERE private.strata_inbox_session_v1('strata_maintenance_observer')
   AND (a.bridge_sha,a.target_sha,a.bridge_tree,a.target_tree,a.project_id,a.environment_id,a.service_id)=(b,t,bt,tt,p,e,s)
   AND (i.boot,i.deployment,i.replica)=(k,d,r)
   AND i.observed_at BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp()
 ORDER BY i.slot DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION private.strata_read_inventory_v1(text,text,text,text,uuid,uuid,uuid,uuid,uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,strata_inventory_uploader,strata_maintenance_observer;
GRANT EXECUTE ON FUNCTION private.strata_read_inventory_v1(text,text,text,text,uuid,uuid,uuid,uuid,uuid,uuid)
 TO strata_maintenance_observer;
COMMIT;
