-- A separate live rule requires explicit selection. Never rewrite old orders,
-- positions or selections. Keep the complete installed source predicate intact.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
DO $fixed$
DECLARE prev text;
BEGIN
 -- This installed index covers all funded V5 orders across releases.
 IF NOT EXISTS (SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.v13_production_v5_single_reversal_v1')
   AND indrelid='public.v13_production_intent'::regclass AND indisunique AND indisvalid) THEN
   RAISE EXCEPTION 'Funded reversal uniqueness is required';
 END IF;
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT prev FROM pg_constraint
   WHERE conrelid='private.strata_owner_bot_selection'::regclass AND contype='c'
     AND conname='strata_owner_bot_selection_bot_id_check';
 IF position('strike-fixed-reversal-ten' in prev)=0 THEN
   ALTER TABLE private.strata_owner_bot_selection DROP CONSTRAINT strata_owner_bot_selection_bot_id_check;
   EXECUTE format('ALTER TABLE private.strata_owner_bot_selection ADD CONSTRAINT strata_owner_bot_selection_bot_id_check CHECK ((%s) OR bot_id=%L)',prev,'strike-fixed-reversal-ten');
 END IF;
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT prev FROM pg_constraint
   WHERE conrelid='public.v13_production_intent'::regclass AND contype='c'
     AND conname='v13_production_entry_source';
 IF position('v5_source_id' in prev)=0 OR position('strike_source_id' in prev)=0 THEN
    RAISE EXCEPTION 'V4 and V5 source constraints required';
 END IF;
 IF position('strike-fixed-reversal-ten' in prev)=0 THEN
   ALTER TABLE public.v13_production_intent DROP CONSTRAINT v13_production_entry_source;
   EXECUTE format($sql$
     ALTER TABLE public.v13_production_intent ADD CONSTRAINT v13_production_entry_source CHECK (
       CASE WHEN decision->>'strategyId'='strike-fixed-reversal-ten' THEN
         (kind='ENTRY' AND parent_id IS NULL AND crossing_key IS NOT NULL
           AND evaluation_id IS NULL AND direct_source_id IS NULL AND strike_source_id IS NULL
           AND v5_source_id IS NOT NULL AND decision->>'sourceId'=v5_source_id::text
           AND decision->>'fundedRule'='strike-v5-confirmed-up-rebound-2'
           AND decision#>>'{source,bot_strategy_id}'='strike-fixed-reversal-ten'
           AND decision->>'releaseDigest' ~ '^[a-f0-9]{64}$'
           AND request->>'market'=market AND side='YES' AND request->>'side'='YES'
           AND request->>'action'='BUY' AND request->>'timeInForce'='IOC'
           AND decision->>'parameterHash'='f3616bfac63e1bc4c0eeea6c7f2e7c1a7c7aeed18e6d6da6ee2544e506579f83'
           AND decision->>'modelInputDigest'='50c18f7ac046b7d4dad1d8dd6de2e3e1a5516a7b6056ea805c35f841f0ee944e'
           AND decision#>>'{risk,allInMicros}' ~ '^[1-9][0-9]{0,7}$'
           AND (decision#>>'{risk,allInMicros}')::numeric <= 15000000
           AND (decision#>>'{risk,allInMicros}')::numeric >= (request->>'contracts')::numeric * (request->>'limitMicros')::numeric
           AND jsonb_typeof(request->'contracts')='number'
           AND request->>'contracts' ~ '^(10|[1-9])$'
           AND jsonb_typeof(request->'limitMicros')='number'
           AND (request->>'limitMicros')::numeric %% 1000=0
           AND (request->>'limitMicros')::numeric BETWEEN 1 AND 100000
           AND reserved_micros BETWEEN 0 AND 15000000) IS TRUE
       ELSE (%s) END
     ) NOT VALID
   $sql$,prev);
 END IF;
END $fixed$;
COMMIT;
