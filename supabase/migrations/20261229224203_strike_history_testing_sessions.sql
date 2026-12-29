-- Reporting boundaries only. No trades, balances, approvals or worker state change.
CREATE TABLE IF NOT EXISTS private.strata_history_session_v1 (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 execution_account_id text NOT NULL REFERENCES public.v13_production_account(id),
 owner_user_id uuid NOT NULL,
 name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80 AND name !~ '[[:cntrl:]]'),
 started_at timestamptz NOT NULL CHECK (isfinite(started_at) AND started_at >= '1970-01-01 UTC'),
 ended_at timestamptz CHECK (isfinite(ended_at) AND ended_at > started_at),
 reset_request_id uuid,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE (execution_account_id, reset_request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS strata_history_session_current_idx
 ON private.strata_history_session_v1(execution_account_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS strata_history_session_owner_idx
 ON private.strata_history_session_v1(owner_user_id,execution_account_id,started_at DESC);
ALTER TABLE private.strata_history_session_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_history_session_v1 FROM PUBLIC,anon,authenticated,service_role;
-- Server establishes this transaction-local actor only after authenticated scope checks.
DROP POLICY IF EXISTS history_session_read ON private.strata_history_session_v1;
CREATE POLICY history_session_read ON private.strata_history_session_v1 FOR SELECT
 USING (owner_user_id = nullif(current_setting('strata.history_owner',true),'')::uuid
 OR current_setting('strata.history_admin',true)='true');
DROP POLICY IF EXISTS history_session_insert ON private.strata_history_session_v1;
CREATE POLICY history_session_insert ON private.strata_history_session_v1 FOR INSERT
 WITH CHECK (owner_user_id = nullif(current_setting('strata.history_owner',true),'')::uuid
 AND EXISTS (SELECT 1 FROM public.v13_production_account a
   WHERE a.id=execution_account_id AND a.owner_user_id=strata_history_session_v1.owner_user_id));
DROP POLICY IF EXISTS history_session_close ON private.strata_history_session_v1;
CREATE POLICY history_session_close ON private.strata_history_session_v1 FOR UPDATE
 USING (owner_user_id = nullif(current_setting('strata.history_owner',true),'')::uuid)
 WITH CHECK (owner_user_id = nullif(current_setting('strata.history_owner',true),'')::uuid);
CREATE OR REPLACE FUNCTION private.guard_history_session_v1() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'history_session_delete_forbidden'; END IF;
 IF OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL OR
   (to_jsonb(NEW)-'ended_at') IS DISTINCT FROM (to_jsonb(OLD)-'ended_at') THEN
   RAISE EXCEPTION 'history_session_immutable';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_history_session_v1() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS history_session_immutable ON private.strata_history_session_v1;
CREATE TRIGGER history_session_immutable BEFORE UPDATE OR DELETE
 ON private.strata_history_session_v1 FOR EACH ROW EXECUTE FUNCTION private.guard_history_session_v1();
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='strata_api_runtime') THEN
  GRANT SELECT,INSERT ON private.strata_history_session_v1 TO strata_api_runtime;
  GRANT UPDATE(ended_at) ON private.strata_history_session_v1 TO strata_api_runtime;
 END IF;
END $$;
COMMENT ON TABLE private.strata_history_session_v1 IS
 'Owner-created reporting sessions. Half-open entry-time cohorts. Reset preserves the complete financial ledger and all previous sessions.';
