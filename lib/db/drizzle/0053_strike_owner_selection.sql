-- STRIKE owner selection and worker fence. No account is enrolled and no cash moves.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE IF NOT EXISTS private.strata_owner_strike_selection (
  execution_account_id text PRIMARY KEY REFERENCES public.v13_production_account(id),
  owner_user_id uuid NOT NULL,
  strategy_id text NOT NULL CHECK (strategy_id = 'strike-quantitative-v4'),
  release_sha text NOT NULL CHECK (release_sha ~ '^[a-f0-9]{40}$'),
  selected_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS private.strata_strike_worker_fence (
  execution_account_id text PRIMARY KEY REFERENCES public.v13_production_account(id),
  holder_id text NOT NULL,
  fencing_token bigint NOT NULL CHECK (fencing_token > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS strata_owner_strike_selection_owner
  ON private.strata_owner_strike_selection(owner_user_id);

CREATE OR REPLACE FUNCTION private.strata_strike_selection_owner_v1()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE account_owner uuid;
BEGIN
  SELECT owner_user_id INTO account_owner FROM public.v13_production_account WHERE id = NEW.execution_account_id;
  IF account_owner IS NULL OR account_owner IS DISTINCT FROM NEW.owner_user_id THEN
    RAISE EXCEPTION 'strike_selection_owner_mismatch';
  END IF;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS strata_strike_selection_owner ON private.strata_owner_strike_selection;
CREATE TRIGGER strata_strike_selection_owner
  BEFORE INSERT OR UPDATE OF owner_user_id, execution_account_id
  ON private.strata_owner_strike_selection
  FOR EACH ROW EXECUTE FUNCTION private.strata_strike_selection_owner_v1();

ALTER TABLE private.strata_owner_strike_selection ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_strike_worker_fence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_owner_strike_selection FROM PUBLIC;
REVOKE ALL ON private.strata_strike_worker_fence FROM PUBLIC;
REVOKE ALL ON FUNCTION private.strata_strike_selection_owner_v1() FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON private.strata_owner_strike_selection FROM anon;
    REVOKE ALL ON private.strata_strike_worker_fence FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON private.strata_owner_strike_selection FROM authenticated;
    REVOKE ALL ON private.strata_strike_worker_fence FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE ALL ON private.strata_owner_strike_selection FROM service_role;
    REVOKE ALL ON private.strata_strike_worker_fence FROM service_role;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'strata_api_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON private.strata_owner_strike_selection TO strata_api_runtime;
    GRANT SELECT, INSERT, UPDATE ON private.strata_strike_worker_fence TO strata_api_runtime;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'private' AND tablename = 'strata_owner_strike_selection' AND policyname = 'strata_owner_strike_selection_api') THEN
      CREATE POLICY strata_owner_strike_selection_api ON private.strata_owner_strike_selection FOR ALL TO strata_api_runtime USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'private' AND tablename = 'strata_strike_worker_fence' AND policyname = 'strata_strike_worker_fence_api') THEN
      CREATE POLICY strata_strike_worker_fence_api ON private.strata_strike_worker_fence FOR ALL TO strata_api_runtime USING (true) WITH CHECK (true);
    END IF;
  END IF;
END $$;

COMMIT;
