-- Independent cryptocurrency platform records. No Kalshi cash, lease, or
-- strategy identity is altered. Live execution is not enabled by this schema.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE IF NOT EXISTS private.strata_crypto_wallet_v1 (
  owner_user_id uuid NOT NULL,
  address text NOT NULL CHECK (address ~ '^0x[0-9a-f]{40}$'),
  chain_id integer NOT NULL CHECK (chain_id > 0),
  verified_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  PRIMARY KEY (owner_user_id, address, chain_id)
);

CREATE TABLE IF NOT EXISTS private.strata_crypto_permission_v1 (
  id text PRIMARY KEY,
  owner_user_id uuid NOT NULL,
  address text NOT NULL CHECK (address ~ '^0x[0-9a-f]{40}$'),
  chain_ids integer[] NOT NULL,
  max_value_wei numeric(78,0) NOT NULL CHECK (max_value_wei > 0),
  max_exposure_wei numeric(78,0) NOT NULL CHECK (max_exposure_wei > 0),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS private.strata_crypto_control_v1 (
  owner_user_id uuid PRIMARY KEY,
  state text NOT NULL CHECK (state IN ('DISARMED','ARMED','STARTED','STOPPED','KILLED')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS private.strata_crypto_reservation_v1 (
  id text PRIMARY KEY,
  owner_user_id uuid NOT NULL,
  strategy_id text NOT NULL CHECK (strategy_id LIKE 'crypto-%'),
  amount_wei numeric(78,0) NOT NULL CHECK (amount_wei > 0),
  released_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS private.strata_crypto_intent_v1 (
  id text PRIMARY KEY,
  owner_user_id uuid NOT NULL,
  strategy_id text NOT NULL CHECK (strategy_id LIKE 'crypto-%'),
  chain_id integer NOT NULL,
  state text NOT NULL,
  tx_hash text,
  isolated boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS private.strata_crypto_audit_v1 (
  id bigserial PRIMARY KEY,
  owner_user_id uuid,
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS strata_crypto_wallet_owner ON private.strata_crypto_wallet_v1(owner_user_id);
CREATE INDEX IF NOT EXISTS strata_crypto_intent_owner ON private.strata_crypto_intent_v1(owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS strata_crypto_reservation_open ON private.strata_crypto_reservation_v1(owner_user_id) WHERE released_at IS NULL;

ALTER TABLE private.strata_crypto_wallet_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_crypto_permission_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_crypto_control_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_crypto_reservation_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_crypto_intent_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_crypto_audit_v1 ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON private.strata_crypto_wallet_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_crypto_permission_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_crypto_control_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_crypto_reservation_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_crypto_intent_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_crypto_audit_v1 FROM PUBLIC, anon, authenticated;

COMMIT;
