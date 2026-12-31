-- Explicit install only after review. No financial-policy changes or trade permissions.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='12000ms';
-- Use the existing account read scope. Never extend it for this installation.
DO $scope$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM pg_roles r WHERE r.rolname='strata_api_runtime'
    AND NOT r.rolsuper AND NOT r.rolbypassrls AND r.oid<>current_user::regrole
    AND has_schema_privilege(r.oid,'public','USAGE')
    AND has_schema_privilege(r.oid,'private','USAGE')
    AND has_column_privilege(r.oid,'public.v13_production_account','id','SELECT')
    AND has_column_privilege(r.oid,'public.v13_production_account','owner_user_id','SELECT')
 ) THEN RAISE EXCEPTION 'existing_direction_account_reader_required'; END IF;
END $scope$;
CREATE TABLE private.strata_champion_direction_review (
  review_id text PRIMARY KEY CHECK (review_id ~ '^[0-9a-f]{64}$'),
  execution_account_id text NOT NULL REFERENCES public.v13_production_account(id),
  owner_user_id uuid NOT NULL REFERENCES auth.users(id),
  direction_revision integer NOT NULL CHECK (direction_revision>0),
  mode text NOT NULL CHECK (mode IN ('ORIGINAL','REVERSED')),
  session_digest text NOT NULL CHECK(session_digest ~ '^[0-9a-f]{64}$'),
  scoped_review jsonb NOT NULL,
  expires_at timestamptz NOT NULL CHECK(isfinite(expires_at)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (expires_at>created_at AND expires_at<=created_at+interval '60 seconds'),
  CHECK ((scoped_review->>'executionAuthority'='NONE' AND scoped_review->>'binding'=review_id
    AND (scoped_review#>>'{preview,terms,revision}')::integer=direction_revision
    AND scoped_review#>>'{preview,terms,next}'='CHAMPION_'||mode||'_OWNER_V1') IS TRUE),
  UNIQUE (review_id,execution_account_id,owner_user_id,direction_revision,mode)
);
CREATE TABLE private.strata_champion_direction_choice (
  execution_account_id text NOT NULL,
  owner_user_id uuid NOT NULL,
  direction_revision integer NOT NULL,
  mode text NOT NULL,
  review_id text NOT NULL UNIQUE,
  evidence_digest text NOT NULL CHECK(evidence_digest ~ '^[0-9a-f]{64}$'),
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  execution_authority boolean NOT NULL DEFAULT false CHECK (execution_authority IS FALSE),
  PRIMARY KEY(execution_account_id,direction_revision),
  FOREIGN KEY (review_id,execution_account_id,owner_user_id,direction_revision,mode)
   REFERENCES private.strata_champion_direction_review
    (review_id,execution_account_id,owner_user_id,direction_revision,mode)
);
-- Owner scope is transaction-local, set from the authenticated session only.
-- No SECURITY DEFINER, browser grants, updates, deletes, or grants to a worker.
ALTER TABLE private.strata_champion_direction_review ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_champion_direction_choice ENABLE ROW LEVEL SECURITY;
-- Discard project and schema defaults on these two new objects only. Do not
-- modify default ACLs or any other relation. Use only the authenticated API role.
REVOKE ALL ON private.strata_champion_direction_review,private.strata_champion_direction_choice FROM PUBLIC;
DO $acl$
DECLARE rel text; recipient name;
BEGIN
 FOREACH rel IN ARRAY ARRAY['strata_champion_direction_review','strata_champion_direction_choice'] LOOP
   FOR recipient IN
     SELECT DISTINCT r.rolname FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
       JOIN pg_roles r ON r.oid=a.grantee
      WHERE c.relnamespace='private'::regnamespace AND c.relname=rel AND a.grantee<>c.relowner
   LOOP
     EXECUTE format('REVOKE ALL ON TABLE private.%I FROM %I',rel,recipient);
   END LOOP;
   IF EXISTS (
     SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.relnamespace='private'::regnamespace AND c.relname=rel AND a.grantee<>c.relowner
   ) THEN RAISE EXCEPTION 'direction_default_acl_remains'; END IF;
 END LOOP;
END $acl$;
GRANT SELECT ON private.strata_champion_direction_review,private.strata_champion_direction_choice TO strata_api_runtime;
-- The database supplies both timestamps and the immutable false authority.
GRANT INSERT(execution_account_id,owner_user_id,review_id,direction_revision,mode,session_digest,scoped_review,expires_at)
 ON private.strata_champion_direction_review TO strata_api_runtime;
GRANT INSERT(execution_account_id,owner_user_id,direction_revision,mode,review_id,evidence_digest)
 ON private.strata_champion_direction_choice TO strata_api_runtime;
CREATE POLICY direction_preview_select ON private.strata_champion_direction_review
 FOR SELECT TO strata_api_runtime USING (owner_user_id::text=current_setting('strata.direction_owner',true));
CREATE POLICY direction_preview_insert ON private.strata_champion_direction_review
 FOR INSERT TO strata_api_runtime WITH CHECK (owner_user_id::text=current_setting('strata.direction_owner',true)
  AND session_digest=current_setting('strata.direction_session',true)
  AND EXISTS (
   SELECT 1 FROM public.v13_production_account a
    WHERE a.id=strata_champion_direction_review.execution_account_id
      AND a.owner_user_id=strata_champion_direction_review.owner_user_id));
CREATE POLICY direction_choice_select ON private.strata_champion_direction_choice
 FOR SELECT TO strata_api_runtime USING (owner_user_id::text=current_setting('strata.direction_owner',true));
CREATE POLICY direction_choice_insert ON private.strata_champion_direction_choice
 FOR INSERT TO strata_api_runtime WITH CHECK (owner_user_id::text=current_setting('strata.direction_owner',true)
  AND execution_authority IS FALSE
  AND EXISTS (
   SELECT 1 FROM public.v13_production_account a
    WHERE a.id=strata_champion_direction_choice.execution_account_id
      AND a.owner_user_id=strata_champion_direction_choice.owner_user_id)
  AND EXISTS (
   SELECT 1 FROM private.strata_champion_direction_review r
    WHERE r.review_id=strata_champion_direction_choice.review_id
     AND r.session_digest=current_setting('strata.direction_session',true)
     AND r.expires_at>clock_timestamp()));
COMMIT;
