-- Candidate only. Installed on the disposable cluster by the test.
-- A per-run evidence commitment never carries the right to submit an order.
-- Only an independent issuer can append. Ordinary runtime cannot issue or change it.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='12s';
DO $check$
BEGIN
 IF session_user <> 'postgres' OR current_user <> session_user OR
    NOT EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
    OR current_setting('session_replication_role') <> 'origin' OR current_setting('row_security') <> 'on'
    OR pg_is_in_recovery() OR current_setting('server_version_num')::int/10000 <> 17
    OR NOT EXISTS(SELECT FROM pg_class WHERE oid='private.strata_champion_direction_choice'::regclass
      AND relrowsecurity AND relowner=current_user::regrole)
    OR NOT EXISTS(SELECT FROM pg_class WHERE oid='private.strata_direction_receipt_v1'::regclass
      AND relrowsecurity AND relforcerowsecurity AND relowner=current_user::regrole)
 THEN RAISE EXCEPTION 'direction_run_catalog_refused'; END IF;
END $check$;
-- Independent side, class and cap consistency check. This helper creates
-- no execution authority and cannot override the current intent trigger.
CREATE FUNCTION private.strata_direction_side_matches_v1(
 mode text, observed text, selected text, signal text, selected_ticks integer, cap integer
) RETURNS boolean
 LANGUAGE SQL IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path=pg_catalog
 AS $mapping$
 SELECT (
   mode IN ('ORIGINAL','REVERSED') AND observed IN ('UP','DOWN') AND selected IN ('YES','NO')
   AND signal IN ('SCOUT','CONFIRM') AND selected_ticks BETWEEN 1 AND cap
   AND cap=CASE signal WHEN 'SCOUT' THEN 5200 WHEN 'CONFIRM' THEN 5300 END
   AND selected=CASE WHEN (observed='UP')=(mode='ORIGINAL') THEN 'YES' ELSE 'NO' END
 ) IS TRUE
 $mapping$;
REVOKE ALL ON FUNCTION private.strata_direction_side_matches_v1(text,text,text,text,integer,integer)
 FROM PUBLIC;
DO $side_acl$
DECLARE grantee_name name;
BEGIN
 FOR grantee_name IN SELECT DISTINCT u.rolname FROM pg_proc f CROSS JOIN LATERAL aclexplode(f.proacl) a
 JOIN pg_roles u ON u.oid=a.grantee
 WHERE f.oid='private.strata_direction_side_matches_v1(text,text,text,text,integer,integer)'::regprocedure
 AND f.proowner<>u.oid LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION private.strata_direction_side_matches_v1(text,text,text,text,integer,integer) FROM %I',grantee_name);
 END LOOP;
END $side_acl$;
GRANT EXECUTE ON FUNCTION private.strata_direction_side_matches_v1(text,text,text,text,integer,integer)
 TO strata_api_runtime;
CREATE ROLE strata_direction_run_witness NOLOGIN NOINHERIT NOREPLICATION NOSUPERUSER
 NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 2;
GRANT USAGE ON SCHEMA private TO strata_direction_run_witness;
CREATE TABLE private.strata_direction_run_check_v1 (
  request_id uuid PRIMARY KEY,
  execution_account_id text NOT NULL,
  owner_user_id uuid NOT NULL,
  epoch bigint NOT NULL CHECK(epoch>1),
  review_id text NOT NULL UNIQUE REFERENCES private.strata_direction_receipt_v1(review_id),
  revision integer NOT NULL CHECK(revision>0),
  mode text NOT NULL DEFAULT 'REVERSED' CHECK(mode='REVERSED'),
  statement_digest text NOT NULL UNIQUE CHECK(statement_digest~'^[0-9a-f]{64}$'),
  policy_hash text NOT NULL CHECK(policy_hash~'^[0-9a-f]{64}$'),
  issued_ms bigint NOT NULL CHECK(issued_ms>0),
  expires_ms bigint NOT NULL CHECK(expires_ms>issued_ms),
  admission_deadline_ms bigint NOT NULL CHECK(admission_deadline_ms>issued_ms AND admission_deadline_ms<=least(expires_ms,issued_ms+5000)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  execution_authority boolean NOT NULL DEFAULT false CHECK(execution_authority IS FALSE),
  CHECK(isfinite(recorded_at) AND extract(epoch FROM recorded_at)*1000>=issued_ms
     AND extract(epoch FROM recorded_at)*1000<admission_deadline_ms),
  UNIQUE(execution_account_id,epoch),
  FOREIGN KEY(review_id,execution_account_id,owner_user_id,revision,mode)
  REFERENCES private.strata_champion_direction_review(review_id,execution_account_id,owner_user_id,direction_revision,mode)
);
ALTER TABLE private.strata_direction_run_check_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_direction_run_check_v1 FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_direction_run_check_v1 FROM PUBLIC;
DO $acl$
DECLARE recipient name;
BEGIN
 FOR recipient IN SELECT DISTINCT u.rolname FROM pg_class t CROSS JOIN LATERAL aclexplode(t.relacl) a
 JOIN pg_roles u ON u.oid=a.grantee WHERE t.oid='private.strata_direction_run_check_v1'::regclass
 AND a.grantee<>t.relowner LOOP
  EXECUTE format('REVOKE ALL ON private.strata_direction_run_check_v1 FROM %I',recipient);
 END LOOP;
END $acl$;
GRANT INSERT(request_id,execution_account_id,owner_user_id,epoch,review_id,revision,statement_digest,policy_hash,issued_ms,expires_ms,admission_deadline_ms)
 ON private.strata_direction_run_check_v1 TO strata_direction_run_witness;
CREATE POLICY issuer_append ON private.strata_direction_run_check_v1
 FOR INSERT TO strata_direction_run_witness WITH CHECK (
 current_user=session_user AND session_user='strata_direction_run_witness'
 AND current_setting('role')='none' AND current_setting('session_replication_role')='origin'
 AND execution_authority IS FALSE AND extract(epoch FROM clock_timestamp())*1000<admission_deadline_ms
 );
GRANT SELECT ON private.strata_direction_run_check_v1 TO strata_api_runtime;
CREATE POLICY owner_comparison ON private.strata_direction_run_check_v1
 FOR SELECT TO strata_api_runtime USING (
  owner_user_id::text=current_setting('strata.direction_owner',true)
  AND request_id::text=current_setting('strata.direction_request',true)
  AND statement_digest=current_setting('strata.direction_statement',true)
  AND execution_authority IS FALSE AND extract(epoch FROM clock_timestamp())*1000<expires_ms
  AND EXISTS (SELECT FROM private.strata_champion_direction_choice c
   WHERE c.execution_account_id=strata_direction_run_check_v1.execution_account_id
   AND c.owner_user_id=strata_direction_run_check_v1.owner_user_id
   AND c.review_id=strata_direction_run_check_v1.review_id AND c.mode='REVERSED'
   AND c.execution_authority IS FALSE AND c.confirmed_at<=strata_direction_run_check_v1.recorded_at
   AND NOT EXISTS(SELECT FROM private.strata_champion_direction_choice n
     WHERE n.execution_account_id=c.execution_account_id AND n.direction_revision>c.direction_revision))
 );
-- An owner-scoped existence check. No caller sees the private service
-- binding. The supplied digest is a comparison input, never an identity.
CREATE ROLE strata_direction_slot_match NOLOGIN NOINHERIT NOREPLICATION NOSUPERUSER
 NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT USAGE ON SCHEMA private TO strata_direction_slot_match;
GRANT SELECT(id,owner_user_id,account_id,service_binding,execution_fingerprint,verification_fingerprint,
 configured_at,valid_until,revoked_at) ON private.strata_direct_review_custody_v1 TO strata_direction_slot_match;
CREATE POLICY direction_slot_scope_v1 ON private.strata_direct_review_custody_v1
 FOR SELECT TO strata_direction_slot_match USING (
   account_id=current_setting('strata.direction_account',true)
   AND owner_user_id::text=current_setting('strata.direction_owner',true));
CREATE VIEW private.strata_direction_slot_matches_v1 WITH(security_barrier=true) AS
 SELECT (count(*)=1 AND bool_and((
   k.configured_at<=clock_timestamp() AND k.valid_until>clock_timestamp()
   AND k.service_binding->>'mode'='OWNER_ONLY'
   AND encode(sha256(convert_to('DIRECTION_SLOT_V1|'||k.account_id||'|'||k.owner_user_id::text||'|'||
     k.id::text||'|'||(k.service_binding->>'issuerRevision')||'|'||(k.service_binding->>'issuerSourceDigest')||
     '|'||k.execution_fingerprint||'|'||k.verification_fingerprint,'UTF8')),'hex')
     =current_setting('strata.direction_slot_digest',true)
 ) IS TRUE)) IS TRUE AS matched
 FROM private.strata_direct_review_custody_v1 k
 WHERE k.owner_user_id::text=current_setting('strata.direction_owner',true)
  AND k.account_id=current_setting('strata.direction_account',true) AND k.revoked_at IS NULL;
REVOKE ALL ON private.strata_direction_slot_matches_v1 FROM PUBLIC;
DO $view_acl$
DECLARE receiver name;
BEGIN
 FOR receiver IN SELECT DISTINCT u.rolname FROM pg_class t CROSS JOIN LATERAL aclexplode(t.relacl) a
 JOIN pg_roles u ON u.oid=a.grantee WHERE t.oid='private.strata_direction_slot_matches_v1'::regclass
 AND a.grantee<>t.relowner LOOP
  EXECUTE format('REVOKE ALL ON private.strata_direction_slot_matches_v1 FROM %I',receiver);
 END LOOP;
END $view_acl$;
GRANT SELECT ON private.strata_direction_slot_matches_v1 TO strata_api_runtime;
GRANT CREATE ON SCHEMA private TO strata_direction_slot_match;
GRANT strata_direction_slot_match TO postgres WITH SET TRUE, INHERIT FALSE GRANTED BY postgres;
ALTER VIEW private.strata_direction_slot_matches_v1 OWNER TO strata_direction_slot_match;
REVOKE strata_direction_slot_match FROM postgres GRANTED BY postgres;
REVOKE CREATE ON SCHEMA private FROM strata_direction_slot_match;
DO $post$
BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname IN ('strata_direction_slot_match','strata_direction_run_witness')
  AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication OR rolinherit))
 OR EXISTS(SELECT FROM pg_auth_members WHERE member IN ('strata_direction_slot_match'::regrole,'strata_direction_run_witness'::regrole)
   OR (roleid IN ('strata_direction_slot_match'::regrole,'strata_direction_run_witness'::regrole)
       AND (member<>'postgres'::regrole OR set_option OR inherit_option)))
 OR NOT EXISTS(SELECT FROM pg_class WHERE oid='private.strata_direct_review_custody_v1'::regclass
    AND relrowsecurity AND relowner=current_user::regrole)
 OR has_any_column_privilege('strata_api_runtime','private.strata_direct_review_custody_v1','SELECT')
 OR has_any_column_privilege('strata_api_runtime','private.strata_direction_run_check_v1','INSERT,UPDATE')
 OR has_any_column_privilege('strata_direction_run_witness','private.strata_direction_run_check_v1','SELECT,UPDATE')
 OR has_any_column_privilege('strata_direction_run_witness','private.strata_direct_review_custody_v1','SELECT')
 OR has_table_privilege('strata_direction_run_witness','private.strata_direction_slot_matches_v1','SELECT')
 OR has_schema_privilege('strata_direction_slot_match','private','CREATE')
 THEN RAISE EXCEPTION 'direction_run_access_drift'; END IF;
END $post$;
COMMIT;
