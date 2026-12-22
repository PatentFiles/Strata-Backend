WITH registry AS (
   SELECT t.oid,t.relname FROM pg_catalog.pg_class t
   JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
   WHERE n.nspname='private' AND t.relkind='r'
     AND t.relname IN ('strata_champion_flex_staged_receipt_v3','strata_champion_flex_transition_v3',
        'strata_champion_flex_ready_v3','strata_champion_flex_active_run_v3')
 )
 SELECT (SELECT count(*) FROM registry)=4 AS present,
   EXISTS(SELECT 1 FROM registry t JOIN pg_catalog.pg_constraint k ON k.conrelid=t.oid
     WHERE t.relname='strata_champion_flex_active_run_v3' AND k.contype='c'
       AND k.conname='flex_active_installed_inert' AND k.convalidated
       AND pg_catalog.pg_get_expr(k.conbin,k.conrelid)='(execution_authority IS FALSE)') AS inert;
