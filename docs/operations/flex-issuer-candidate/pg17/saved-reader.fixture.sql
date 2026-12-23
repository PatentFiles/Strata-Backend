-- Disposable only. Distinct proof-only login. No worker or venue permission.
-- The parent fixture verifies the clean single socket before creating these roles.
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
   OR EXISTS(SELECT FROM strata_saved_terms_review.attested)
 THEN RAISE EXCEPTION 'fresh_disposable_required'; END IF;
END $guard$;
-- Match the independent verification fingerprint constraint in #613 custody.
-- This is a synthetic custody projection, never a deployment attestation.
ALTER TABLE private.strata_direct_review_custody_v1 ADD COLUMN verification_fingerprint text
 NOT NULL DEFAULT repeat('f',64) CHECK(verification_fingerprint ~ '^[a-f0-9]{64}$'
 AND verification_fingerprint<>execution_fingerprint);
CREATE UNIQUE INDEX direct_custody_one_window ON private.strata_direct_review_custody_v1(account_id)
 WHERE revoked_at IS NULL;
-- Only the original, transactional capture from #613 remains reachable.
REVOKE EXECUTE ON FUNCTION fixture_guard.review FROM fixture_direct;
ALTER ROLE fixture_direct NOLOGIN;
CREATE ROLE strata_saved_terms_reader_v1 LOGIN NOINHERIT;
CREATE ROLE strata_saved_terms_sealer_v1 NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA strata_saved_terms_review TO strata_saved_terms_reader_v1,strata_saved_terms_sealer_v1;
GRANT USAGE ON SCHEMA private,public TO strata_saved_terms_sealer_v1;
GRANT SELECT ON private.strata_owner_saved_terms_v1 TO strata_saved_terms_sealer_v1;
CREATE POLICY inspect_saved_terms ON private.strata_owner_saved_terms_v1 FOR SELECT
 TO strata_saved_terms_sealer_v1 USING (execution_authority IS FALSE);
-- FOR SHARE needs UPDATE on one column. The sealer is a NOLOGIN,
-- NOINHERIT owner of this one immutable function, with no membership.
GRANT SELECT,UPDATE(id) ON public.v13_production_account,public.strata_configured_stake,
 public.v13_live_money_policy,public.v13_production_observation,private.strata_direct_review_custody_v1
 TO strata_saved_terms_sealer_v1;
GRANT SELECT,UPDATE(execution_account_id) ON private.kalshi_account_worker_lease TO strata_saved_terms_sealer_v1;
CREATE POLICY inspect_custody ON private.strata_direct_review_custody_v1 FOR SELECT
 TO strata_saved_terms_sealer_v1 USING(true);
CREATE POLICY inspect_custody_lock ON private.strata_direct_review_custody_v1 FOR UPDATE
 TO strata_saved_terms_sealer_v1 USING(true) WITH CHECK(false);
GRANT SELECT,INSERT ON strata_saved_terms_review.attested TO strata_saved_terms_sealer_v1;
CREATE POLICY read_attestation ON strata_saved_terms_review.attested FOR SELECT
 TO strata_saved_terms_sealer_v1 USING (execution_authority IS FALSE);
CREATE POLICY append_attestation ON strata_saved_terms_review.attested FOR INSERT
 TO strata_saved_terms_sealer_v1 WITH CHECK (execution_authority IS FALSE AND attested_xid=pg_current_xact_id());
ALTER FUNCTION strata_saved_terms_review.review OWNER TO strata_saved_terms_sealer_v1;
GRANT EXECUTE ON FUNCTION strata_saved_terms_review.review TO strata_saved_terms_reader_v1;
COMMIT;
