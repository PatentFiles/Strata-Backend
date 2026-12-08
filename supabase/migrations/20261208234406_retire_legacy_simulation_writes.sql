-- Strata: permanent retirement of the legacy simulated-trading writer.
-- Historical rows remain readable and unchanged, preserving the audit trail.
-- This migration never touches authoritative live execution tables, orders,
-- positions, transfers, balances, or the Kalshi BRTI read-only reference.

-- Stop the legacy scheduler's persisted intent before installing write bans.
UPDATE public.forward_test_engine SET enabled = false WHERE enabled = true;

-- This function only rejects DML; it does not read privileged financial state.
CREATE OR REPLACE FUNCTION private.strata_reject_legacy_simulation_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO pg_catalog
AS $block$
BEGIN
  RAISE EXCEPTION 'LEGACY_SIMULATION_RETIRED'
    USING ERRCODE = '42501', HINT = 'Use authoritative execution records only.';
END;
$block$;

-- Disallow direct invocation through accidental future grants. The database
-- itself may still call this function from its already-created triggers.
REVOKE ALL ON FUNCTION private.strata_reject_legacy_simulation_write()
  FROM PUBLIC, anon, authenticated;

-- Database enforcement is independent of the deployed repository and Railway
-- flag settings, including accidentally restored executables or credentials.
-- Statement triggers cover zero-row updates and TRUNCATE as well as mutations.
DO $install$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'paper_history',
    'forward_test_engine',
    'forward_test_positions',
    'forward_test_evaluations',
    'forward_test_windows',
    'forward_test_btc_points',
    'forward_test_book_snapshots'
  ]
  LOOP
    IF to_regclass(format('public.%I', t)) IS NULL THEN
      RAISE EXCEPTION 'Legacy simulation table missing during retirement: %', t;
    END IF;

    EXECUTE format(
      'DROP TRIGGER IF EXISTS strata_legacy_simulation_writes_denied ON public.%I',
      t
    );
    EXECUTE format(
      'CREATE TRIGGER strata_legacy_simulation_writes_denied
       BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
       ON public.%I FOR EACH STATEMENT
       EXECUTE FUNCTION private.strata_reject_legacy_simulation_write()',
      t
    );
  END LOOP;

  -- Revoke the dedicated former writer's privileges if its roles exist.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'strata_paper_runtime') THEN
    FOREACH t IN ARRAY ARRAY[
      'paper_history', 'forward_test_engine', 'forward_test_positions',
      'forward_test_evaluations', 'forward_test_windows',
      'forward_test_btc_points', 'forward_test_book_snapshots'
    ]
    LOOP
      EXECUTE format(
        'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
         ON TABLE public.%I FROM strata_paper_runtime', t
      );
    END LOOP;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'strata_paper_login_20261125') THEN
    FOREACH t IN ARRAY ARRAY[
      'paper_history', 'forward_test_engine', 'forward_test_positions',
      'forward_test_evaluations', 'forward_test_windows',
      'forward_test_btc_points', 'forward_test_book_snapshots'
    ]
    LOOP
      EXECUTE format(
        'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
         ON TABLE public.%I FROM strata_paper_login_20261125', t
      );
    END LOOP;
    EXECUTE 'ALTER ROLE strata_paper_login_20261125 NOLOGIN';
  END IF;
END;
$install$;
