-- STRIKE owner selection and worker fence. No account is enrolled and no cash moves.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS private.strata_owner_strike_selection (
  execution_account_id text PRIMARY KEY REFERENCES public.v13_production_account(id),
  owner_user_id uuid NOT NULL,
  strategy_id text NOT NULL CHECK (strategy_id = 'strike-quantitative-v4'),
  release_sha text NOT NULL CHECK (release_sha ~ '^[a-f0-9]{40}$'),
  selected_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS private.strata_strike_worker_fence (
  execution_account_id text PRIMARY KEY REFERENCES public.v13_production_account(id),
  holder_id text NOT NULL,
  fencing_token bigint NOT NULL CHECK (fencing_token > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
