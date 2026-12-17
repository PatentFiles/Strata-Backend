-- Install once via the existing database migration owner at a controlled stop.
-- Inert until a verified route is first accepted. No access to trading data is
-- granted. A route is a deployment selector, never an account permission.
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='12s';
SET LOCAL search_path=pg_catalog;
CREATE ROLE strata_api_route_writer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB
 NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT strata_api_route_writer TO CURRENT_USER;
GRANT USAGE, CREATE ON SCHEMA private TO strata_api_route_writer;
-- Expose only two aggregate booleans to the NOLOGIN routing role. Neither
-- account rows nor the private view are readable through the function grant.
DO $check$
BEGIN
 IF row_security_active('private.kalshi_account_worker_lease'::regclass)
    OR row_security_active('private.strata_owner_arm_attempt'::regclass)
    OR row_security_active('public.v13_production_account'::regclass)
 THEN RAISE EXCEPTION 'api_routing_install_requires_unfiltered_owner'; END IF;
END $check$;
CREATE VIEW private.strata_api_route_busy_v1 WITH (security_barrier=true) AS
 SELECT EXISTS(SELECT FROM private.kalshi_account_worker_lease
   WHERE arm_requested IS DISTINCT FROM false OR
    ((state='released' AND NOT account_kill) OR (state='killed' AND account_kill)) IS NOT TRUE) AS workers,
  EXISTS(SELECT FROM private.strata_owner_arm_attempt r
    JOIN public.v13_production_account a ON a.id=r.execution_account_id
    WHERE r.control_epoch=a.owner_control_epoch AND r.state IN ('PREPARING','STARTING','READY')
     AND r.expires_at>statement_timestamp()) AS starts;
REVOKE ALL ON private.strata_api_route_busy_v1 FROM PUBLIC,strata_api_runtime,anon,authenticated,service_role;
GRANT SELECT ON private.strata_api_route_busy_v1 TO strata_api_route_writer;
SET LOCAL ROLE strata_api_route_writer;
CREATE TABLE private.strata_api_route_images_v1 (
 deployment uuid PRIMARY KEY, environment uuid NOT NULL, service uuid NOT NULL,
 revision text NOT NULL CHECK(revision ~ '^[a-f0-9]{40}$'),
 build_tree text NOT NULL CHECK(build_tree ~ '^[a-f0-9]{40}$'),
 source_digest text NOT NULL CHECK(source_digest ~ '^[a-f0-9]{64}$'),
 predecessor uuid REFERENCES private.strata_api_route_images_v1(deployment),
 staged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(deployment IS DISTINCT FROM predecessor)
);
CREATE TABLE private.strata_api_route_head_v1 (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 active_id uuid REFERENCES private.strata_api_route_images_v1(deployment),
 candidate_id uuid REFERENCES private.strata_api_route_images_v1(deployment)
);
INSERT INTO private.strata_api_route_head_v1(singleton) VALUES(true);
ALTER TABLE private.strata_api_route_images_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_api_route_head_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_api_route_head_v1,private.strata_api_route_images_v1
 FROM PUBLIC,strata_api_runtime,anon,authenticated,service_role;

-- Only the launcher's direct authenticated session tags its connections. No
-- decision about owner authority is made from the application name.
CREATE FUNCTION private.strata_route_image_v1(
 phase text, dep uuid, env uuid, svc uuid, rev text, tree_id text, digest text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog SET row_security=on AS $body$
DECLARE h private.strata_api_route_head_v1%ROWTYPE;
        img private.strata_api_route_images_v1%ROWTYPE;
BEGIN
 IF NOT pg_has_role(session_user,'strata_api_runtime','USAGE')
  OR current_setting('application_name') IS DISTINCT FROM ('strata-api:'||dep::text)
  OR current_setting('transaction_isolation')<>'read committed'
  OR current_setting('session_replication_role')<>'origin'
  OR EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND
   (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication))
  OR dep IS NULL OR phase IS NULL OR phase NOT IN ('stage','serve')
 THEN RAISE EXCEPTION 'api_routing_session_invalid'; END IF;
 SELECT * INTO STRICT h FROM private.strata_api_route_head_v1 WHERE singleton FOR UPDATE NOWAIT;
 IF h.active_id IS NOT NULL AND NOT EXISTS (
  SELECT FROM private.strata_api_route_images_v1 WHERE deployment=h.active_id
   AND environment=env AND service=svc)
 THEN RAISE EXCEPTION 'api_routing_service_changed'; END IF;

 SELECT * INTO img FROM private.strata_api_route_images_v1 WHERE deployment=dep;
 IF FOUND THEN
  IF (img.environment,img.service,img.revision,img.build_tree,img.source_digest)
     IS DISTINCT FROM (env,svc,rev,tree_id,digest)
  THEN RAISE EXCEPTION 'api_routing_image_changed'; END IF;
  -- A cold restart of the same deployment never demands flat accounts.
  IF h.active_id=dep THEN RETURN 'current'; END IF;
  IF h.candidate_id IS DISTINCT FROM dep OR img.predecessor IS DISTINCT FROM h.active_id
  THEN RAISE EXCEPTION 'api_routing_superseded'; END IF;
  IF phase='stage' THEN RETURN 'staged'; END IF;
  -- VOLATILE function, READ COMMITTED, a new snapshot after the row lock.
  -- A direct call must also reject an occupied or arming deployment.
  IF NOT EXISTS(SELECT FROM private.strata_api_route_busy_v1 WHERE NOT workers)
  THEN RAISE EXCEPTION 'api_routing_workers_idle_required'; END IF;
  IF NOT EXISTS(SELECT FROM private.strata_api_route_busy_v1 WHERE NOT starts)
  THEN RAISE EXCEPTION 'api_routing_starts_idle_required'; END IF;
  -- The caller must still pass the restricted fleet check in a fresh statement
  -- in this transaction. Rollback retains the running route on any failure.
  UPDATE private.strata_api_route_head_v1 SET active_id=dep,candidate_id=NULL WHERE singleton;
  RETURN 'switching';
 END IF;
 IF phase<>'stage' THEN RAISE EXCEPTION 'api_routing_not_staged'; END IF;
 INSERT INTO private.strata_api_route_images_v1
 (deployment,environment,service,revision,build_tree,source_digest,predecessor)
 VALUES(dep,env,svc,rev,tree_id,digest,h.active_id);
 UPDATE private.strata_api_route_head_v1 SET candidate_id=dep WHERE singleton;
 RETURN 'staged';
END $body$;
REVOKE ALL ON FUNCTION private.strata_route_image_v1(text,uuid,uuid,uuid,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.strata_route_image_v1(text,uuid,uuid,uuid,text,text,text)
 TO strata_api_runtime;

-- Serialize only *new* admissions. This never waits on a timer for an old
-- worker to be declared dead. Existing heartbeat, STOP, DISARM, KILL,
-- reconciliation, shutdown and receipt operations are outside this boundary.
CREATE FUNCTION private.strata_route_transition_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $body$
DECLARE active uuid;
BEGIN
 IF TG_TABLE_NAME='kalshi_account_worker_lease' THEN
  IF NEW.arm_requested IS NOT TRUE AND NEW.state IS DISTINCT FROM 'owned' THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND (OLD.arm_requested OR NEW.arm_requested IS NOT TRUE)
    AND OLD.state=NEW.state AND NEW.holder_id IS NOT DISTINCT FROM OLD.holder_id
    AND NEW.fencing_token IS NOT DISTINCT FROM OLD.fencing_token
  THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='strata_owner_arm_attempt' THEN
  IF NEW.state NOT IN ('PREPARING','READY','STARTING') THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NEW.state=OLD.state THEN RETURN NEW; END IF;
 ELSE RAISE EXCEPTION 'api_routing_unexpected_relation';
 END IF;
 SELECT active_id INTO STRICT active FROM private.strata_api_route_head_v1 WHERE singleton FOR SHARE;
 IF active IS NOT NULL AND current_setting('application_name') IS DISTINCT FROM ('strata-api:'||active::text)
 THEN RAISE EXCEPTION 'api_routing_retired_instance'; END IF;
 RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION private.strata_route_transition_v1()
 FROM PUBLIC,strata_api_runtime,anon,authenticated,service_role;
RESET ROLE;
CREATE TRIGGER strata_api_route_worker AFTER INSERT OR UPDATE
 ON private.kalshi_account_worker_lease FOR EACH ROW EXECUTE FUNCTION private.strata_route_transition_v1();
CREATE TRIGGER strata_api_route_request AFTER INSERT OR UPDATE
 ON private.strata_owner_arm_attempt FOR EACH ROW EXECUTE FUNCTION private.strata_route_transition_v1();
REVOKE CREATE ON SCHEMA private FROM strata_api_route_writer;
REVOKE strata_api_route_writer FROM CURRENT_USER;
COMMIT;
