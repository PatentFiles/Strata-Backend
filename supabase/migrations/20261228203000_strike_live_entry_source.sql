-- STRIKE V4 appends real entry evidence independently of retired evaluation tables.
-- Existing ledger rows, Champion/V5 source rules, balances and authority are retained.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
CREATE TABLE IF NOT EXISTS private.strata_strike_v4_live_source (
 id uuid PRIMARY KEY,
 execution_account_id text NOT NULL REFERENCES public.v13_production_account(id),
 owner_user_id uuid NOT NULL,
 market_ticker text NOT NULL CHECK (market_ticker ~ '^KXBTC15M-[A-Za-z0-9-]+$'),
 observed_at timestamptz NOT NULL,
 decision_digest text NOT NULL CHECK (decision_digest ~ '^[a-f0-9]{64}$'),
 evidence_digest text NOT NULL CHECK (evidence_digest ~ '^[a-f0-9]{64}$'),
 original_evidence jsonb NOT NULL CHECK (jsonb_typeof(original_evidence)='object'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(id,execution_account_id,market_ticker)
);
-- The owner is checked against the authoritative account on every append.
-- No current strategy selection is needed to read a retained historical source.
CREATE OR REPLACE FUNCTION private.strata_strike_live_source_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'strike_live_source_immutable'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.v13_production_account a
   WHERE a.id=NEW.execution_account_id AND a.owner_user_id=NEW.owner_user_id
     AND a.subaccount=1 AND a.exchange_index=2) THEN
   RAISE EXCEPTION 'strike_live_source_owner_mismatch';
 END IF;
 IF (NEW.original_evidence->>'strategyId'='strike-quantitative-v4'
   AND NEW.original_evidence#>>'{intent,decisionDigest}'=NEW.decision_digest
   AND NEW.original_evidence#>>'{intent,market}'=NEW.market_ticker
   AND NEW.original_evidence#>>'{intent,action}'='BUY') IS NOT TRUE THEN
   RAISE EXCEPTION 'strike_live_source_evidence_mismatch';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.strata_strike_live_source_guard() FROM PUBLIC;
DROP TRIGGER IF EXISTS strata_strike_live_source_guard ON private.strata_strike_v4_live_source;
CREATE TRIGGER strata_strike_live_source_guard BEFORE INSERT OR UPDATE OR DELETE
 ON private.strata_strike_v4_live_source FOR EACH ROW EXECUTE FUNCTION private.strata_strike_live_source_guard();
ALTER TABLE private.strata_strike_v4_live_source ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_strike_v4_live_source FROM PUBLIC;
ALTER TABLE public.v13_production_intent ADD COLUMN IF NOT EXISTS strike_source_id uuid;
DO $$ DECLARE old_rule text; BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.v13_production_intent'::regclass AND conname='v13_production_strike_source_fk') THEN
  ALTER TABLE public.v13_production_intent ADD CONSTRAINT v13_production_strike_source_fk
   FOREIGN KEY(strike_source_id,account_id,market)
   REFERENCES private.strata_strike_v4_live_source(id,execution_account_id,market_ticker) NOT VALID;
 END IF;
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT old_rule FROM pg_constraint
  WHERE conrelid='public.v13_production_intent'::regclass AND conname='v13_production_entry_source';
 IF position('strike_source_id' IN old_rule)=0 THEN
  -- Wrap the installed rule unchanged, including V5 when already installed.
  -- SQL NULL must not turn missing identity fields into a passing CHECK.
  ALTER TABLE public.v13_production_intent DROP CONSTRAINT v13_production_entry_source;
  EXECUTE format('ALTER TABLE public.v13_production_intent ADD CONSTRAINT v13_production_entry_source CHECK (
   (strike_source_id IS NULL AND (%s)) OR
   (strike_source_id IS NOT NULL AND kind=''ENTRY'' AND parent_id IS NULL
    AND crossing_key IS NOT NULL AND evaluation_id IS NULL AND direct_source_id IS NULL
    AND (decision->>''strategyId''=''strike-quantitative-v4''
      AND request->>''action''=''BUY'' AND request->>''timeInForce''=''IOC'') IS TRUE
    %s)) NOT VALID',old_rule,
    CASE WHEN EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.v13_production_intent'::regclass AND attname='v5_source_id' AND NOT attisdropped)
      THEN 'AND v5_source_id IS NULL' ELSE '' END);
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='strata_api_runtime') THEN
  GRANT SELECT,INSERT ON private.strata_strike_v4_live_source TO strata_api_runtime;
  GRANT EXECUTE ON FUNCTION private.strata_strike_live_source_guard() TO strata_api_runtime;
  IF NOT EXISTS(SELECT 1 FROM pg_policy WHERE polrelid='private.strata_strike_v4_live_source'::regclass AND polname='strike_live_source_server') THEN
   CREATE POLICY strike_live_source_server ON private.strata_strike_v4_live_source TO strata_api_runtime USING(true) WITH CHECK(true);
  END IF;
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS v13_production_strike_source_v1 ON public.v13_production_intent(strike_source_id) WHERE strike_source_id IS NOT NULL;
COMMIT;
-- Roll back the application only. Keep source evidence and the additive schema
-- whenever a STRIKE intent exists; never delete financial history to roll back.
