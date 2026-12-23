-- Review only. Not a startup migration. No existing relation, role or policy changes.
BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='10s';
CREATE TABLE private.strata_owner_saved_terms_v1 (
  nonce uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  execution_account_id text NOT NULL CHECK (execution_account_id ~ '^strata-account-[a-f0-9]{24}$'),
  owner_user_id uuid NOT NULL,
  configured_stake_revision bigint NOT NULL CHECK (configured_stake_revision BETWEEN 2 AND 2147483646),
  stake_cents integer NOT NULL CHECK (stake_cents BETWEEN 500 AND 4500),
  risk_preset_id text NOT NULL CHECK (risk_preset_id='strata-cash-all-in-allocation-100pct-v1'),
  risk_preset_revision integer NOT NULL CHECK (risk_preset_revision=1),
  risk_capital_cents integer NOT NULL CHECK (risk_capital_cents=stake_cents),
  policy_id text NOT NULL CHECK (policy_id<>''),
  policy_hash text NOT NULL CHECK (policy_hash ~ '^[a-f0-9]{64}$'),
  fee_artifact_digest text NOT NULL CHECK (fee_artifact_digest ~ '^[a-f0-9]{64}$'),
  signer_fingerprint text NOT NULL CHECK (signer_fingerprint ~ '^[a-f0-9]{64}$'),
  control_epoch bigint NOT NULL CHECK (control_epoch>=1),
  lease_token bigint NOT NULL CHECK (lease_token>0),
  financial_account_id uuid NOT NULL,
  provider_connection_id uuid NOT NULL,
  custody_id uuid NOT NULL,
  issuer_source_digest text NOT NULL CHECK (issuer_source_digest ~ '^[a-f0-9]{64}$'),
  owner_session_digest text NOT NULL CHECK (owner_session_digest ~ '^[a-f0-9]{64}$'),
  release_sha text NOT NULL CHECK (release_sha ~ '^[a-f0-9]{40}$'),
  release_tree text NOT NULL CHECK (release_tree ~ '^[a-f0-9]{40}$'),
  backend_source_digest text NOT NULL CHECK (backend_source_digest ~ '^[a-f0-9]{64}$'),
  audit_id text NOT NULL UNIQUE CHECK (audit_id<>''),
  audit_digest text NOT NULL CHECK (audit_digest ~ '^[a-f0-9]{64}$'),
  save_xid xid8 NOT NULL DEFAULT pg_catalog.pg_current_xact_id(),
  saved_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp() CHECK (isfinite(saved_at)),
  valid_before timestamptz NOT NULL CHECK (isfinite(valid_before) AND valid_before>saved_at),
  execution_authority boolean NOT NULL DEFAULT false CHECK (execution_authority IS FALSE),
  UNIQUE (execution_account_id, configured_stake_revision)
);
ALTER TABLE private.strata_owner_saved_terms_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_owner_saved_terms_v1 FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_owner_saved_terms_v1 FROM PUBLIC;
CREATE FUNCTION private.strata_refuse_saved_terms_edit_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $locked$
BEGIN
  RAISE EXCEPTION 'saved_terms_append_only';
END
$locked$;
REVOKE ALL ON FUNCTION private.strata_refuse_saved_terms_edit_v1() FROM PUBLIC;
CREATE TRIGGER strata_saved_terms_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
ON private.strata_owner_saved_terms_v1 FOR EACH STATEMENT
EXECUTE FUNCTION private.strata_refuse_saved_terms_edit_v1();
-- Abort if provider-specific default privileges would open the review schema.
DO $deny$
BEGIN
  IF EXISTS (
    SELECT FROM pg_catalog.pg_class c CROSS JOIN LATERAL pg_catalog.aclexplode(
      coalesce(c.relacl,pg_catalog.acldefault('r',c.relowner))) acl
    WHERE c.oid='private.strata_owner_saved_terms_v1'::regclass AND acl.grantee<>c.relowner
  ) OR EXISTS (
    SELECT FROM pg_catalog.pg_proc p CROSS JOIN LATERAL pg_catalog.aclexplode(
      coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
    WHERE p.oid='private.strata_refuse_saved_terms_edit_v1()'::regprocedure AND acl.grantee<>p.proowner
  ) THEN RAISE EXCEPTION 'saved_terms_review_grants_forbidden'; END IF;
END
$deny$;
COMMIT;
