-- Explicit install only after review. No financial-policy changes or trade permissions.
BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='12000ms';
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
REVOKE ALL ON private.strata_champion_direction_review,private.strata_champion_direction_choice FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON private.strata_champion_direction_review,private.strata_champion_direction_choice TO strata_api_runtime;
CREATE POLICY direction_preview_select ON private.strata_champion_direction_review
 FOR SELECT TO strata_api_runtime USING (owner_user_id::text=current_setting('strata.direction_owner',true));
CREATE POLICY direction_preview_insert ON private.strata_champion_direction_review
 FOR INSERT TO strata_api_runtime WITH CHECK (owner_user_id::text=current_setting('strata.direction_owner',true)
  AND session_digest=current_setting('strata.direction_session',true));
CREATE POLICY direction_choice_select ON private.strata_champion_direction_choice
 FOR SELECT TO strata_api_runtime USING (owner_user_id::text=current_setting('strata.direction_owner',true));
CREATE POLICY direction_choice_insert ON private.strata_champion_direction_choice
 FOR INSERT TO strata_api_runtime WITH CHECK (owner_user_id::text=current_setting('strata.direction_owner',true)
  AND execution_authority IS FALSE AND EXISTS (
   SELECT 1 FROM private.strata_champion_direction_review r
    WHERE r.review_id=strata_champion_direction_choice.review_id
     AND r.session_digest=current_setting('strata.direction_session',true)
     AND r.expires_at>clock_timestamp()));
COMMIT;
