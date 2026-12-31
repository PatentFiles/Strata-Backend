-- Independent review only. Not a migration. A record can attest a past
-- comparison, never grant a direction, extend freshness or approve a run.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='12s';
DO $pre$
BEGIN
 IF session_user<>'postgres' OR current_user<>session_user OR
    current_setting('server_version_num')::int/10000<>17 OR
    current_setting('session_replication_role')<>'origin' OR
    current_setting('row_security')<>'on' OR pg_is_in_recovery() OR
    NOT EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper) OR
    NOT EXISTS(SELECT FROM pg_class WHERE oid='private.strata_champion_direction_choice'::regclass
       AND relrowsecurity AND relowner=current_user::regrole) OR
    NOT EXISTS(SELECT FROM pg_class WHERE oid='private.strata_champion_direction_review'::regclass
       AND relrowsecurity AND relowner=current_user::regrole) OR
    NOT EXISTS(SELECT FROM pg_proc WHERE oid=
      'private.strata_direction_probe_v2(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint)'::regprocedure
      AND proowner='strata_direction_snapshot'::regrole AND prosecdef AND proisstrict AND provolatile='s'
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='1fbcd2f327fd09707345e8d1e056d249ad927390a8c414db96b587b2ed089a73')
 THEN RAISE EXCEPTION 'direction_receipt_prerequisites'; END IF;
END $pre$;

CREATE ROLE strata_direction_recorder NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER
 NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 2 PASSWORD NULL;
GRANT USAGE ON SCHEMA private TO strata_direction_recorder;

-- No raw identifiers, credentials, tokens, quotes or balances. One digest
-- per immutable confirmed choice. The binding includes the issuer identity,
-- account, owner, session, release, epoch, class, amount and both revisions.
CREATE TABLE private.strata_direction_receipt_v1 (
  review_id text PRIMARY KEY REFERENCES private.strata_champion_direction_choice(review_id),
  binding text NOT NULL UNIQUE CHECK (binding ~ '^[a-f0-9]{64}$'),
  decision_digest text NOT NULL CHECK (decision_digest ~ '^[a-f0-9]{64}$'),
  observed_ms bigint NOT NULL CHECK (observed_ms>0),
  deadline_ms bigint NOT NULL CHECK (deadline_ms>observed_ms AND deadline_ms-observed_ms<=5000),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  execution_authority boolean NOT NULL DEFAULT false CHECK (execution_authority IS FALSE),
  CHECK (isfinite(recorded_at) AND extract(epoch FROM recorded_at)*1000 >= observed_ms
        AND extract(epoch FROM recorded_at)*1000 < deadline_ms)
);
ALTER TABLE private.strata_direction_receipt_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_direction_receipt_v1 FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_direction_receipt_v1 FROM PUBLIC;
DO $defaults$
DECLARE recipient name;
BEGIN
 FOR recipient IN SELECT DISTINCT u.rolname FROM pg_class t CROSS JOIN LATERAL aclexplode(t.relacl) a
   JOIN pg_roles u ON u.oid=a.grantee
   WHERE t.oid='private.strata_direction_receipt_v1'::regclass AND a.grantee<>t.relowner
 LOOP
  EXECUTE format('REVOKE ALL ON private.strata_direction_receipt_v1 FROM %I',recipient);
 END LOOP;
END $defaults$;
GRANT INSERT(review_id,binding,observed_ms,deadline_ms,decision_digest)
 ON private.strata_direction_receipt_v1 TO strata_direction_recorder;
CREATE POLICY append_verified ON private.strata_direction_receipt_v1
 FOR INSERT TO strata_direction_recorder WITH CHECK (
   current_user=session_user AND session_user='strata_direction_recorder'
   AND current_setting('role')='none' AND current_setting('session_replication_role')='origin'
   AND execution_authority IS FALSE AND clock_timestamp()>=recorded_at
   AND extract(epoch FROM clock_timestamp())*1000 < deadline_ms
 );
-- Only an affirmative equality check in a separately authenticated transaction.
-- Do not expose the journal to the comparison reader, worker or web clients.
GRANT SELECT ON private.strata_direction_receipt_v1 TO strata_api_runtime;
CREATE POLICY current_owner_match ON private.strata_direction_receipt_v1
 FOR SELECT TO strata_api_runtime USING (
   binding=current_setting('strata.direction_receipt_binding',true)
   AND execution_authority IS FALSE
   AND EXISTS (
    SELECT FROM private.strata_champion_direction_choice c
    JOIN private.strata_champion_direction_review r
     USING (review_id,execution_account_id,owner_user_id,direction_revision,mode)
    WHERE c.review_id=strata_direction_receipt_v1.review_id
     AND c.owner_user_id::text=current_setting('strata.direction_owner',true)
     AND r.session_digest=current_setting('strata.direction_session',true)
     AND c.mode='REVERSED' AND c.execution_authority IS FALSE
     AND c.confirmed_at>=r.created_at AND c.confirmed_at<r.expires_at
     AND c.confirmed_at<=strata_direction_receipt_v1.recorded_at
     AND strata_direction_receipt_v1.recorded_at<r.expires_at
     AND NOT EXISTS(SELECT FROM private.strata_champion_direction_choice newer
        WHERE newer.execution_account_id=c.execution_account_id AND newer.direction_revision>c.direction_revision)
   )
 );
DO $closed$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='strata_direction_recorder'
    AND NOT (rolcanlogin OR rolinherit OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication OR rolsuper)
    AND rolconfig IS NULL AND rolconnlimit=2) OR
   EXISTS(SELECT FROM pg_auth_members m WHERE m.member='strata_direction_recorder'::regrole
       OR (m.roleid='strata_direction_recorder'::regrole AND
          (m.member<>'postgres'::regrole OR m.set_option OR m.inherit_option))) OR
   EXISTS(SELECT FROM pg_class t CROSS JOIN LATERAL aclexplode(t.relacl) a
     WHERE t.oid='private.strata_direction_receipt_v1'::regclass AND a.grantee<>t.relowner
       AND (a.grantee<>'strata_api_runtime'::regrole OR a.privilege_type<>'SELECT' OR a.is_grantable))
 THEN RAISE EXCEPTION 'direction_receipt_not_restricted'; END IF;
END $closed$;
COMMIT;
