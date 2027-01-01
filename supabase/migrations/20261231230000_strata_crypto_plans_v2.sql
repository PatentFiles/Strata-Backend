-- Crypto-only USDC envelopes. Old ETH allocations and financial records stay intact.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
CREATE TABLE private.strata_crypto_plan_v2 (
  owner_user_id uuid NOT NULL, address text NOT NULL, chain_id integer NOT NULL,
  revision bigint NOT NULL CHECK(revision>0), plan jsonb NOT NULL CHECK(jsonb_typeof(plan)='object'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_user_id,address,chain_id),
  UNIQUE(address,chain_id),
  FOREIGN KEY(owner_user_id,address,chain_id)
    REFERENCES private.strata_crypto_wallet_v1(owner_user_id,address,chain_id)
);
-- One durable idempotency key per operation. Pending outcomes continue holding
-- capital across retries and restarts. Only confirmed outcomes change inventory.
CREATE TABLE private.strata_crypto_operation_v2 (
  owner_user_id uuid NOT NULL, address text NOT NULL, chain_id integer NOT NULL,
  strategy text NOT NULL CHECK(strategy IN ('swing','trend','grid','whales','arbitrage','momentum')),
  request_id uuid NOT NULL, revision bigint NOT NULL, token text NOT NULL CHECK(token ~ '^0x[0-9a-f]{40}$'),
  side text NOT NULL CHECK(side IN ('buy','sell','cycle')),
  amount numeric(78,0) NOT NULL CHECK(amount>0),
  state text NOT NULL CHECK(state IN ('reserved','pending','confirmed','reverted','cancelled')),
  tx_hash text CHECK(tx_hash ~ '^0x[0-9a-f]{64}$'), cash_delta numeric(78,0), units_delta numeric(78,0),
  realized_net numeric(78,0), created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_user_id,request_id), UNIQUE(chain_id,tx_hash),
  FOREIGN KEY(owner_user_id,address,chain_id) REFERENCES private.strata_crypto_plan_v2(owner_user_id,address,chain_id),
  CHECK(state NOT IN ('pending','confirmed','reverted') OR tx_hash IS NOT NULL),
  CHECK(state <> 'confirmed' OR (cash_delta IS NOT NULL AND units_delta IS NOT NULL AND realized_net IS NOT NULL))
);
CREATE INDEX strata_crypto_op_wallet_v2 ON private.strata_crypto_operation_v2(owner_user_id,address,chain_id,strategy);
CREATE TABLE private.strata_crypto_ai_usage_v2 (
  day_utc date PRIMARY KEY, requests int NOT NULL CHECK(requests>0)
);
ALTER TABLE private.strata_crypto_plan_v2 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_crypto_operation_v2 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_crypto_ai_usage_v2 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_crypto_plan_v2,private.strata_crypto_operation_v2,private.strata_crypto_ai_usage_v2 FROM PUBLIC,anon,authenticated;
DO $$
BEGIN
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='strata_api_runtime') THEN
    GRANT SELECT,INSERT,UPDATE ON private.strata_crypto_plan_v2,private.strata_crypto_operation_v2,private.strata_crypto_ai_usage_v2 TO strata_api_runtime;
    CREATE POLICY crypto_plan_owner_v2 ON private.strata_crypto_plan_v2 TO strata_api_runtime
      USING (owner_user_id = nullif(current_setting('strata.crypto_owner',true),'')::uuid)
      WITH CHECK (owner_user_id = nullif(current_setting('strata.crypto_owner',true),'')::uuid);
    CREATE POLICY crypto_op_owner_v2 ON private.strata_crypto_operation_v2 TO strata_api_runtime
      USING (owner_user_id = nullif(current_setting('strata.crypto_owner',true),'')::uuid)
      WITH CHECK (owner_user_id = nullif(current_setting('strata.crypto_owner',true),'')::uuid);
    CREATE POLICY crypto_ai_service_v2 ON private.strata_crypto_ai_usage_v2 TO strata_api_runtime USING (true) WITH CHECK (true);
  END IF;
END $$;
COMMIT;
