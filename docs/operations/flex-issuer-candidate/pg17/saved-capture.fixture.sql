-- Synthetic evidence writer only. Not for hosted installation.
BEGIN;
SET LOCAL search_path=pg_catalog;
DO $guard$
BEGIN
 IF session_user<>'fixture_setup' OR current_user<>session_user
  OR current_database()<>'postgres' OR current_setting('listen_addresses')<>''
  OR current_setting('unix_socket_directories') !~ '^/private/tmp/flex611\.[A-Za-z0-9]{8}$'
  OR inet_server_addr() IS NOT NULL OR inet_client_addr() IS NOT NULL
  OR current_setting('server_version_num')::int/10000<>17
  OR (SELECT count(*) FROM public.v13_production_account)<>1
  OR NOT EXISTS(SELECT FROM public.v13_production_account WHERE id='strata-account-'||repeat('1',24)
    AND owner_user_id='11111111-1111-4111-8111-111111111111' AND NOT execution_enabled)
  OR EXISTS(SELECT FROM private.strata_owner_saved_terms_v1)
  OR EXISTS(SELECT FROM strata_saved_terms_capture.release_witness)
  OR EXISTS(SELECT FROM strata_saved_terms_review.attested)
 THEN RAISE EXCEPTION 'fresh_disposable_required'; END IF;
END $guard$;
ALTER TABLE public.v13_production_position ADD COLUMN basis_micros bigint;
ALTER TABLE public.v13_production_account ADD COLUMN owner_held_policy jsonb;
CREATE TABLE private.strata_owner_arm_attempt(execution_account_id text,control_epoch bigint,state text);
CREATE TABLE private.kalshi_connection_credentials(
  id uuid PRIMARY KEY, owner_user_id uuid, financial_account_id uuid, provider_connection_id uuid,
  key_fingerprint text, role text, revoked_at timestamptz, verification_reason text,verified_at timestamptz);
INSERT INTO private.kalshi_connection_credentials
 SELECT gen_random_uuid(),owner_user_id,financial_account_id,provider_connection_id,
 CASE WHEN k='verification' THEN verification_fingerprint ELSE execution_fingerprint END,
 k,NULL,'credential_verified',clock_timestamp()-interval '30 seconds'
 FROM private.strata_direct_review_custody_v1 CROSS JOIN
  (VALUES('restricted_execution'),('verification')) roles(k);
REVOKE EXECUTE ON FUNCTION fixture_guard.capture FROM fixture_api;
CREATE ROLE strata_saved_terms_submit_v1 LOGIN NOINHERIT;
CREATE ROLE strata_saved_terms_writer_v1 NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA private,public,strata_saved_terms_capture
 TO strata_saved_terms_submit_v1,strata_saved_terms_writer_v1;
-- Retain only the disconnected amendment owner's original rights.
GRANT SELECT ON public.v13_production_account,public.strata_configured_stake,
 public.v13_live_money_policy,public.v13_production_observation,public.v13_production_position,
 public.v13_production_intent,private.kalshi_account_worker_lease,private.strata_owner_sha_approvals TO strata_saved_terms_submit_v1;
GRANT INSERT ON public.v13_live_money_policy,public.strata_configured_stake,public.v13_production_observation TO strata_saved_terms_submit_v1;
GRANT UPDATE (policy_id,commissioning_digest,revision) ON public.v13_production_account TO strata_saved_terms_submit_v1;
GRANT UPDATE (configured_stake_cents,revision,updated_at,risk_preset_id,risk_preset_revision,risk_capital_cents)
 ON public.strata_configured_stake TO strata_saved_terms_submit_v1;
GRANT UPDATE (state) ON public.v13_live_money_policy TO strata_saved_terms_submit_v1;
GRANT UPDATE (revoked_at) ON private.strata_owner_sha_approvals TO strata_saved_terms_submit_v1;
GRANT UPDATE (heartbeat_at) ON private.kalshi_account_worker_lease TO strata_saved_terms_submit_v1;
GRANT SELECT ON public.v13_production_account,public.strata_configured_stake,
 public.v13_live_money_policy,public.v13_production_observation,public.v13_production_position,
 private.kalshi_account_worker_lease,private.strata_direct_review_custody_v1,
 private.kalshi_connection_credentials,private.strata_owner_arm_attempt,
 strata_saved_terms_capture.release_witness TO strata_saved_terms_writer_v1;
CREATE POLICY read_witness ON strata_saved_terms_capture.release_witness FOR SELECT TO strata_saved_terms_writer_v1 USING (true);
ALTER TABLE private.kalshi_connection_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.kalshi_connection_credentials FORCE ROW LEVEL SECURITY;
GRANT UPDATE(id) ON private.strata_direct_review_custody_v1,private.kalshi_connection_credentials TO strata_saved_terms_writer_v1;
CREATE POLICY pin_custody ON private.strata_direct_review_custody_v1 FOR SELECT TO strata_saved_terms_writer_v1 USING (true);
CREATE POLICY lock_slot ON private.strata_direct_review_custody_v1 FOR UPDATE TO strata_saved_terms_writer_v1 USING (true) WITH CHECK(false);
CREATE POLICY pin_signers ON private.kalshi_connection_credentials FOR SELECT TO strata_saved_terms_writer_v1 USING (true);
CREATE POLICY lock_signers ON private.kalshi_connection_credentials FOR UPDATE TO strata_saved_terms_writer_v1 USING (true) WITH CHECK(false);
GRANT SELECT,INSERT ON private.strata_owner_saved_terms_v1 TO strata_saved_terms_writer_v1;
CREATE POLICY read_xid ON private.strata_owner_saved_terms_v1 FOR SELECT TO strata_saved_terms_writer_v1
 USING (execution_authority IS FALSE AND save_xid=pg_current_xact_id());
CREATE POLICY stage_xid ON private.strata_owner_saved_terms_v1 FOR INSERT TO strata_saved_terms_writer_v1
 WITH CHECK (execution_authority IS FALSE AND save_xid=pg_current_xact_id());
ALTER FUNCTION strata_saved_terms_capture.capture OWNER TO strata_saved_terms_writer_v1;
GRANT EXECUTE ON FUNCTION strata_saved_terms_capture.capture TO strata_saved_terms_submit_v1;
REVOKE EXECUTE ON FUNCTION private.fixture_save_fault() FROM PUBLIC;
COMMIT;
