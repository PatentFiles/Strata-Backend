-- Grant the trusted API runtime access to independent cryptocurrency tables.
-- Browser roles remain revoked. Live execution is not enabled by this grant.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

REVOKE ALL ON private.strata_crypto_wallet_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_crypto_permission_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_crypto_control_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_crypto_reservation_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_crypto_intent_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_crypto_audit_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_crypto_allocation_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_crypto_evidence_v1 FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'strata_api_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON private.strata_crypto_wallet_v1 TO strata_api_runtime;
    GRANT SELECT, INSERT, UPDATE ON private.strata_crypto_permission_v1 TO strata_api_runtime;
    GRANT SELECT, INSERT, UPDATE ON private.strata_crypto_control_v1 TO strata_api_runtime;
    GRANT SELECT, INSERT, UPDATE ON private.strata_crypto_reservation_v1 TO strata_api_runtime;
    GRANT SELECT, INSERT, UPDATE ON private.strata_crypto_intent_v1 TO strata_api_runtime;
    GRANT SELECT, INSERT ON private.strata_crypto_audit_v1 TO strata_api_runtime;
    GRANT SELECT, INSERT, UPDATE ON private.strata_crypto_allocation_v1 TO strata_api_runtime;
    GRANT SELECT, INSERT, DELETE ON private.strata_crypto_evidence_v1 TO strata_api_runtime;
    GRANT USAGE, SELECT ON SEQUENCE private.strata_crypto_audit_v1_id_seq TO strata_api_runtime;
    GRANT USAGE, SELECT ON SEQUENCE private.strata_crypto_evidence_v1_id_seq TO strata_api_runtime;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'private' AND tablename = 'strata_crypto_wallet_v1' AND policyname = 'strata_crypto_wallet_api') THEN
      CREATE POLICY strata_crypto_wallet_api ON private.strata_crypto_wallet_v1 FOR ALL TO strata_api_runtime USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'private' AND tablename = 'strata_crypto_permission_v1' AND policyname = 'strata_crypto_permission_api') THEN
      CREATE POLICY strata_crypto_permission_api ON private.strata_crypto_permission_v1 FOR ALL TO strata_api_runtime USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'private' AND tablename = 'strata_crypto_control_v1' AND policyname = 'strata_crypto_control_api') THEN
      CREATE POLICY strata_crypto_control_api ON private.strata_crypto_control_v1 FOR ALL TO strata_api_runtime USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'private' AND tablename = 'strata_crypto_reservation_v1' AND policyname = 'strata_crypto_reservation_api') THEN
      CREATE POLICY strata_crypto_reservation_api ON private.strata_crypto_reservation_v1 FOR ALL TO strata_api_runtime USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'private' AND tablename = 'strata_crypto_intent_v1' AND policyname = 'strata_crypto_intent_api') THEN
      CREATE POLICY strata_crypto_intent_api ON private.strata_crypto_intent_v1 FOR ALL TO strata_api_runtime USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'private' AND tablename = 'strata_crypto_audit_v1' AND policyname = 'strata_crypto_audit_api') THEN
      CREATE POLICY strata_crypto_audit_api ON private.strata_crypto_audit_v1 FOR ALL TO strata_api_runtime USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'private' AND tablename = 'strata_crypto_allocation_v1' AND policyname = 'strata_crypto_allocation_api') THEN
      CREATE POLICY strata_crypto_allocation_api ON private.strata_crypto_allocation_v1 FOR ALL TO strata_api_runtime USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'private' AND tablename = 'strata_crypto_evidence_v1' AND policyname = 'strata_crypto_evidence_api') THEN
      CREATE POLICY strata_crypto_evidence_api ON private.strata_crypto_evidence_v1 FOR ALL TO strata_api_runtime USING (true) WITH CHECK (true);
    END IF;
  END IF;
END $$;

COMMIT;
