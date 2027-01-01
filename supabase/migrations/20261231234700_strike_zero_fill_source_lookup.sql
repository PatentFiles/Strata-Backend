-- ARM reads only original zero-fill captures for the authenticated account.
-- Keep the full exchange snapshots out of the index.
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '15s';
CREATE INDEX IF NOT EXISTS strata_observation_zero_fill_source_lookup_v1
  ON public.v13_production_observation (account_id, id)
  WHERE kind = 'TERMINAL_ZERO_FILL_SOURCE_V1';
