-- Additive cryptocurrency intelligence and owner-allocation records.
-- Does not alter Kalshi tables or enable live cryptocurrency execution.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS private.strata_crypto_allocation_v1 (
  owner_user_id uuid PRIMARY KEY,
  allocated_cap_wei numeric(78,0) NOT NULL CHECK (allocated_cap_wei >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS private.strata_crypto_evidence_v1 (
  id bigserial PRIMARY KEY,
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  observed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS strata_crypto_evidence_kind_time
  ON private.strata_crypto_evidence_v1 (kind, observed_at DESC);

ALTER TABLE private.strata_crypto_allocation_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_crypto_evidence_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_crypto_allocation_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_crypto_evidence_v1 FROM PUBLIC, anon, authenticated;

COMMIT;
