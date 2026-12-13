-- Run this single statement outside a transaction on the verified target database.
-- First check pg_index for the same name. After the build verify indisvalid,
-- indisready, indislive and pg_get_indexdef. A name collision or invalid index
-- requires inspection before retry. IF NOT EXISTS alone cannot verify a build.
-- Exact predicate of readRetainedZeroFillOrders. Only account_id is indexed.
-- The existing reader still checks intent IDs, source, events, positions and
-- receipt digests on every read, including the locked financial transition.
CREATE INDEX CONCURRENTLY IF NOT EXISTS strata_observation_zero_fill_archive_lookup_v1
 ON public.v13_production_observation (account_id)
 WHERE kind IN ('TERMINAL_ZERO_FILL_ARCHIVE_V1','TERMINAL_ZERO_FILL_EXIT_ARCHIVE_V1');
