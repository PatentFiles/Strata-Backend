-- An explicit stopped-owner trial is a separate bot. Never rewrite old orders,
-- positions or selections. Keep the complete installed source predicate intact.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
DO $trial$
DECLARE prev text;
BEGIN
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT prev FROM pg_constraint
   WHERE conrelid='private.strata_owner_bot_selection'::regclass AND contype='c'
     AND conname='strata_owner_bot_selection_bot_id_check';
 IF position('strike-quantitative-v5-trial' in prev)=0 THEN
   ALTER TABLE private.strata_owner_bot_selection DROP CONSTRAINT strata_owner_bot_selection_bot_id_check;
   EXECUTE format('ALTER TABLE private.strata_owner_bot_selection ADD CONSTRAINT strata_owner_bot_selection_bot_id_check CHECK ((%s) OR bot_id=%L)',prev,'strike-quantitative-v5-trial');
 END IF;
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT prev FROM pg_constraint
   WHERE conrelid='public.v13_production_intent'::regclass AND contype='c'
     AND conname='v13_production_entry_source';
 IF position('v5_source_id' in prev)=0 OR position('strike_source_id' in prev)=0 THEN
    RAISE EXCEPTION 'V4 and V5 source constraints required';
 END IF;
 IF position('strike-quantitative-v5-trial' in prev)=0 THEN
   ALTER TABLE public.v13_production_intent DROP CONSTRAINT v13_production_entry_source;
   EXECUTE format($sql$
     ALTER TABLE public.v13_production_intent ADD CONSTRAINT v13_production_entry_source CHECK (
       CASE WHEN decision->>'strategyId'='strike-quantitative-v5-trial' THEN
         (kind='ENTRY' AND parent_id IS NULL AND crossing_key IS NOT NULL
           AND evaluation_id IS NULL AND direct_source_id IS NULL AND strike_source_id IS NULL
           AND v5_source_id IS NOT NULL AND decision->>'sourceId'=v5_source_id::text
           AND decision->>'fundedRule'='strike-v5-confirmed-up-rebound-2'
           AND decision#>>'{source,bot_strategy_id}'='strike-quantitative-v5-trial'
           AND decision->>'releaseDigest' ~ '^[a-f0-9]{64}$'
           AND request->>'market'=market AND side='YES' AND request->>'side'='YES'
           AND request->>'action'='BUY' AND request->>'timeInForce'='IOC'
           AND (request->>'contracts')::numeric BETWEEN 1 AND 50
           AND (request->>'limitMicros')::numeric BETWEEN 1 AND 100000
           AND reserved_micros BETWEEN 0 AND 15000000) IS TRUE
       ELSE (%s) END
     ) NOT VALID
   $sql$,prev);
 END IF;
END $trial$;
COMMIT;
