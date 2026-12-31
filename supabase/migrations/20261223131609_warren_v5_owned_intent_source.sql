-- Warren V5: owner-scoped original live forecast evidence and V13 shared-intent FK.
-- No orders, balances, existing intents or accounts are modified by this migration.
-- All order admission remains disabled until exact-SHA native release qualification.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- A composite account/owner FK forbids even the trusted API from
-- accidentally assigning a real observation to a different account owner.
ALTER TABLE public.v13_production_account
  ADD CONSTRAINT v13_v5_account_owner_pair_unique UNIQUE(id,owner_user_id);
CREATE TABLE IF NOT EXISTS private.strata_warren_v5_live_source (
  id uuid PRIMARY KEY,
  execution_account_id text NOT NULL REFERENCES public.v13_production_account(id),
  owner_user_id uuid NOT NULL,
  market_ticker text NOT NULL CHECK (market_ticker ~ '^KXBTC15M-[A-Za-z0-9-]{8,80}$'),
  observed_at timestamptz NOT NULL,
  market_close_at timestamptz NOT NULL,
  score_horizon_seconds integer NOT NULL CHECK (score_horizon_seconds BETWEEN 5 AND 850),
  raw_yes_probability_ppm integer NOT NULL CHECK (raw_yes_probability_ppm BETWEEN 0 AND 1000000),
  model_uncertainty_ppm integer NOT NULL CHECK (model_uncertainty_ppm BETWEEN 0 AND 1000000),
  yes_ask_micros integer NOT NULL CHECK (yes_ask_micros BETWEEN 100 AND 999900),
  no_ask_micros integer NOT NULL CHECK (no_ask_micros BETWEEN 100 AND 999900),
  evidence_digest text NOT NULL CHECK (evidence_digest ~ '^[a-f0-9]{64}$'),
  original_evidence jsonb NOT NULL,
  outcome text NULL CHECK (outcome IS NULL OR outcome IN ('YES','NO')),
  outcome_verified_at timestamptz NULL,
  outcome_receipt_digest text NULL CHECK (outcome_receipt_digest IS NULL OR outcome_receipt_digest ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT warren_v5_source_live_clock CHECK (
    observed_at < market_close_at AND
    market_close_at - observed_at < INTERVAL '15 minutes' AND
    score_horizon_seconds = EXTRACT(EPOCH FROM (market_close_at - observed_at))::integer
  ),
  CONSTRAINT warren_v5_source_outcome_pair CHECK (
    (outcome IS NULL AND outcome_verified_at IS NULL AND outcome_receipt_digest IS NULL) OR
    (outcome IS NOT NULL AND outcome_verified_at IS NOT NULL AND outcome_receipt_digest IS NOT NULL)
  ),
  CONSTRAINT warren_v5_source_unique_market_horizon UNIQUE(execution_account_id, market_ticker, score_horizon_seconds),
  CONSTRAINT warren_v5_source_exact_intent_fk UNIQUE(id, execution_account_id, market_ticker)
);
ALTER TABLE private.strata_warren_v5_live_source
  ADD CONSTRAINT warren_v5_source_account_owner_fk
  FOREIGN KEY(execution_account_id,owner_user_id)
  REFERENCES public.v13_production_account(id,owner_user_id) NOT VALID;
CREATE INDEX IF NOT EXISTS warren_v5_live_source_settlement_scan_v1
  ON private.strata_warren_v5_live_source(market_close_at, id)
  WHERE outcome IS NULL;
CREATE INDEX IF NOT EXISTS warren_v5_live_source_owner_horizon_v1
  ON private.strata_warren_v5_live_source(owner_user_id, score_horizon_seconds, market_close_at DESC)
  WHERE outcome IS NOT NULL;

-- Keep the original V13 order/position/event cash ledger authoritative.
-- This source FK is a genuinely LIVE observation, never a legacy paper evaluation.
ALTER TABLE public.v13_production_intent
  ADD COLUMN IF NOT EXISTS v5_source_id uuid;
ALTER TABLE public.v13_production_intent
  ADD CONSTRAINT v13_production_v5_source_owner_fk
  FOREIGN KEY (v5_source_id, account_id, market)
  REFERENCES private.strata_warren_v5_live_source(id, execution_account_id, market_ticker)
  NOT VALID;
-- Extend the installed predicate verbatim. Older hosts lack strike_source_id,
-- while production already enforces exclusive V4 source ownership.
DO $extend$
DECLARE prior text; exclude_v4 text := 'TRUE';
BEGIN
  SELECT pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_constraint
    WHERE conrelid='public.v13_production_intent'::regclass
      AND conname='v13_production_entry_source' AND contype='c';
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.v13_production_intent'::regclass
      AND attname='strike_source_id' AND NOT attisdropped) THEN
    exclude_v4 := 'strike_source_id IS NULL';
  END IF;
  ALTER TABLE public.v13_production_intent DROP CONSTRAINT v13_production_entry_source;
  EXECUTE format($ddl$
    ALTER TABLE public.v13_production_intent ADD CONSTRAINT v13_production_entry_source CHECK (
      (v5_source_id IS NULL AND (%s)
        AND (kind <> 'ENTRY' OR decision->>'strategyId' IS DISTINCT FROM 'strike-quantitative-v5'))
      OR (v5_source_id IS NOT NULL AND (%s) AND evaluation_id IS NULL AND direct_source_id IS NULL
        AND (kind='ENTRY' AND parent_id IS NULL AND crossing_key IS NOT NULL
          AND decision->>'strategyId'='strike-quantitative-v5'
          AND decision->>'sourceId'=v5_source_id::text
          AND request->>'market'=market AND request->>'action'='BUY'
          AND request->>'timeInForce' IN ('IOC','GTC')) IS TRUE)
    ) NOT VALID
  $ddl$,prior,exclude_v4);
  IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='private.strata_owner_bot_selection'::regclass
      AND conname='strata_owner_bot_selection_bot_id_check') THEN
    SELECT pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_constraint
      WHERE conrelid='private.strata_owner_bot_selection'::regclass
        AND conname='strata_owner_bot_selection_bot_id_check';
    ALTER TABLE private.strata_owner_bot_selection DROP CONSTRAINT strata_owner_bot_selection_bot_id_check;
    EXECUTE format($ddl$ALTER TABLE private.strata_owner_bot_selection
      ADD CONSTRAINT strata_owner_bot_selection_bot_id_check CHECK ((%s)
        OR bot_id IN ('strike-quantitative-v5-data','strike-quantitative-v5'))$ddl$,prior);
  END IF;
END $extend$;
CREATE UNIQUE INDEX v13_production_v5_source_id_v1
  ON public.v13_production_intent(v5_source_id) WHERE v5_source_id IS NOT NULL;
CREATE UNIQUE INDEX v13_production_v5_single_reversal_v1
  ON public.v13_production_intent(account_id,market)
  WHERE v5_source_id IS NOT NULL AND decision->>'fundedRule' IS NOT NULL;

-- Owner and exact-SHA model release receipts remain empty until backed by
-- original, independently settled public observations and signed real fills.
-- A saved test fixture is never a live qualification.
CREATE TABLE IF NOT EXISTS private.strata_warren_v5_model_release (
  id uuid PRIMARY KEY,
  execution_account_id text NOT NULL REFERENCES public.v13_production_account(id),
  owner_user_id uuid NOT NULL,
  bot_parameter_hash text NOT NULL CHECK (bot_parameter_hash ~ '^[a-f0-9]{64}$'),
  release_sha text NOT NULL CHECK (release_sha ~ '^[a-f0-9]{40}$'),
  calibration_input_digest text NOT NULL CHECK (calibration_input_digest ~ '^[a-f0-9]{64}$'),
  calibration_artifact jsonb NOT NULL,
  qualification_report jsonb NOT NULL,
  qualification_digest text NOT NULL CHECK (qualification_digest ~ '^[a-f0-9]{64}$'),
  model_evidence_observed_at timestamptz NOT NULL,
  authorized_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  admitted boolean NOT NULL DEFAULT false,
  signed_manifest jsonb,
  reviewer_signature text,
  CONSTRAINT v5_manifest_pair CHECK ((signed_manifest IS NULL) = (reviewer_signature IS NULL)),
  CONSTRAINT warren_v5_release_expiry CHECK (expires_at > authorized_at AND
    expires_at <= authorized_at + INTERVAL '24 hours'),
  CONSTRAINT warren_v5_release_owner_sha UNIQUE(execution_account_id, owner_user_id, release_sha, authorized_at)
);
ALTER TABLE private.strata_warren_v5_model_release
  ADD CONSTRAINT warren_v5_model_account_owner_fk
  FOREIGN KEY(execution_account_id,owner_user_id)
  REFERENCES public.v13_production_account(id,owner_user_id) NOT VALID;
CREATE INDEX IF NOT EXISTS warren_v5_model_release_owner_v1
 ON private.strata_warren_v5_model_release(execution_account_id, owner_user_id, release_sha)
 WHERE admitted = true;

ALTER TABLE private.strata_warren_v5_live_source ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_warren_v5_model_release ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_warren_v5_model_release FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.strata_warren_v5_live_source FROM PUBLIC, anon, authenticated;
DO $grant$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='strata_api_runtime') THEN
    -- Runtime may append original observations only. No UPDATE or authority
    -- to insert outcome/result receipts: those require a separately trusted
    -- finalized-market attestation role with actual source evidence.
    GRANT SELECT ON private.strata_warren_v5_live_source TO strata_api_runtime;
    GRANT INSERT(id,execution_account_id,owner_user_id,market_ticker,
      observed_at,market_close_at,score_horizon_seconds,
      raw_yes_probability_ppm,model_uncertainty_ppm,
      yes_ask_micros,no_ask_micros,evidence_digest,original_evidence)
      ON private.strata_warren_v5_live_source TO strata_api_runtime;
    GRANT SELECT ON private.strata_warren_v5_model_release TO strata_api_runtime;
    CREATE POLICY warren_v5_server_read ON private.strata_warren_v5_live_source
      FOR SELECT TO strata_api_runtime USING (true);
    CREATE POLICY warren_v5_server_append ON private.strata_warren_v5_live_source
      FOR INSERT TO strata_api_runtime WITH CHECK (true);
    CREATE POLICY warren_v5_model_server_read ON private.strata_warren_v5_model_release
      FOR SELECT TO strata_api_runtime USING (true);
  END IF;
END $grant$;
COMMIT;

-- A separate, explicitly reviewed release should VALIDATE the new constraints
-- only after the exact deployment preflight confirms V5 source/intent write paths.
-- Rollback while no V5 intents exist: drop the two V5-specific constraints,
-- restore the previous v13_production_entry_source predicate, then drop column,
-- indexes and source table. Never perform a destructive rollback with V5 fills.
