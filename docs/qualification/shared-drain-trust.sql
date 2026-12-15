-- Apply once after shared-disable-managed.sql. No service credentials,
-- issuance, window transition, activation, account write or trading grants.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='5s';
DO $install$
BEGIN
 IF (session_user='postgres' AND current_user=session_user AND current_setting('role')='none'
   AND current_database()='postgres' AND current_setting('server_version_num')::int/10000=17
   AND current_setting('session_replication_role')='origin'
   AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
   AND EXISTS(SELECT FROM pg_class WHERE oid='private.strata_drain_plan_v1'::regclass
       AND relowner=current_user::regrole AND relrowsecurity)
   AND EXISTS(SELECT FROM pg_roles WHERE rolname='strata_maintenance_observer'
       AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication OR rolinherit))
   AND pg_try_advisory_xact_lock(72521347) AND pg_try_advisory_xact_lock(72521348)
   AND NOT EXISTS(SELECT FROM (SELECT phase FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) w
       WHERE phase<>'CLOSED')) IS NOT TRUE
 THEN RAISE EXCEPTION 'drain_trust_install_refused'; END IF;
END $install$;

-- One independently reviewed SPKI and provider location per immutable plan.
-- No signer private material, payload, caller-selected endpoint or role.
CREATE TABLE private.strata_drain_trust_v1(
 window_id uuid PRIMARY KEY,bridge_sha text NOT NULL,target_sha text NOT NULL,
 bridge_tree text NOT NULL,target_tree text NOT NULL,
 project_id uuid NOT NULL,environment_id uuid NOT NULL,service_id uuid NOT NULL,
 spki_sha256 text NOT NULL CHECK(spki_sha256 ~ '^[0-9a-f]{64}$'),
 FOREIGN KEY(window_id,bridge_sha,target_sha,bridge_tree,target_tree)
  REFERENCES private.strata_drain_plan_v1(window_id,bridge_sha,target_sha,bridge_tree,target_tree)
);
-- Never accept an observation with no enrolled operator trust root.
-- Install before the first shared window. Existing unbound history
-- refuses this migration and must never be rewritten to make it pass.
ALTER TABLE private.strata_drain_observation_v1 ADD CONSTRAINT drain_trust_required
 FOREIGN KEY(window_id) REFERENCES private.strata_drain_trust_v1(window_id);
ALTER TABLE private.strata_drain_trust_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_drain_trust_v1 FROM PUBLIC,anon,authenticated,service_role,
 strata_api_runtime,strata_maintenance_observer,strata_direct_review_service,strata_direct_review_writer;
CREATE TRIGGER retain BEFORE UPDATE OR DELETE OR TRUNCATE ON private.strata_drain_trust_v1
 FOR EACH STATEMENT EXECUTE FUNCTION private.strata_retain_drain_v1();
GRANT SELECT ON private.strata_drain_trust_v1 TO strata_maintenance_observer;
CREATE POLICY observer_read ON private.strata_drain_trust_v1 FOR SELECT TO strata_maintenance_observer
 USING(current_user=session_user AND session_user='strata_maintenance_observer' AND current_setting('role')='none');
COMMIT;
