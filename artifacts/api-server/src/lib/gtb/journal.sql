-- Staged for isolated native validation only. This file is outside the production migration runner.
-- No runtime grants, bot selections, balances, fees or order authority are changed here.
CREATE TABLE private.gtb_order_journal (
  owner_ref text NOT NULL,
  account_ref text NOT NULL,
  client_id text PRIMARY KEY CHECK (client_id ~ '^gtb-[0-9a-f]{48}$'),
  seq bigint NOT NULL CHECK (seq > 0),
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail)='object'
    AND detail ?& ARRAY['ownerId','accountId','clientOrderId','phase','side','mode','action','market']
    AND detail->>'ownerId'=owner_ref AND detail->>'accountId'=account_ref
    AND detail->>'clientOrderId'=client_id AND detail->>'mode'='POST_ONLY_GTC'
    AND detail->>'side' IN ('YES','NO') AND detail->>'action'='BUY'
    AND detail->>'market' LIKE 'KXBTC15M-%'),
  UNIQUE (owner_ref,account_ref,client_id)
);
CREATE UNIQUE INDEX gtb_sequence ON private.gtb_order_journal(account_ref,seq,(detail->>'side'));
CREATE UNIQUE INDEX gtb_one_live_side ON private.gtb_order_journal(account_ref,(detail->>'side'))
  WHERE detail->>'phase'<>'TERMINAL_RECONCILED';
CREATE TABLE private.gtb_fill_journal (
  owner_ref text NOT NULL,
  account_ref text NOT NULL,
  client_id text NOT NULL,
  fill_id text NOT NULL,
  detail jsonb NOT NULL CHECK (detail ?& ARRAY['id','clientOrderId']
    AND detail->>'id'=fill_id AND detail->>'clientOrderId'=client_id),
  PRIMARY KEY(account_ref,fill_id),
  FOREIGN KEY (owner_ref,account_ref,client_id)
    REFERENCES private.gtb_order_journal(owner_ref,account_ref,client_id)
);
ALTER TABLE private.gtb_order_journal ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gtb_fill_journal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtb_order_journal,private.gtb_fill_journal FROM PUBLIC;
