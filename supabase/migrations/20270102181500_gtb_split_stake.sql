-- Add an owner-selected version without changing a single selection, fill or grant.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
ALTER TABLE private.strata_gtb_selection
  DROP CONSTRAINT strata_gtb_selection_parameter_hash_check,
  DROP CONSTRAINT strata_gtb_selection_consent_check,
  ADD CONSTRAINT gtb_sizing_consent_v2 CHECK (
    (parameter_hash='e941388b66330c8ca3f6454ad92dede9d90797b838b87b749605cf211b5a6cb1' AND consent='I_SELECT_GTB_POST_ONLY_GTC_AUTO_ALLOCATION_WITHIN_SAVED_STAKE_V1')
    OR (parameter_hash='04938b475541288b6613b5597937c471ab5efb17353d9b08d4dc701de37ca43d' AND consent='I_SELECT_GTB_POST_ONLY_GTC_EQUAL_CASH_PER_SIDE_WITHIN_SAVED_STAKE_V2'));

-- Widen only the GTB hash predicate in the existing, composite source check.
-- Refuse schema drift. Retain all other strategies and GTB order restrictions.
DO $migration$
DECLARE
  prior text;
  needle text := $needle$((decision ->> 'parameterHash'::text) = 'e941388b66330c8ca3f6454ad92dede9d90797b838b87b749605cf211b5a6cb1'::text)$needle$;
  updated text;
BEGIN
  SELECT pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_constraint
    WHERE conrelid='public.v13_production_intent'::regclass AND conname='v13_production_entry_source';
  IF array_length(string_to_array(prior,needle),1) IS DISTINCT FROM 2 OR position('gtb_source_id' in prior)=0
    OR position('gtb-get-the-bag-v1' in prior)=0 THEN RAISE EXCEPTION 'unrecognized GTB source check'; END IF;
  updated:=replace(prior,needle,$replace$((decision ->> 'parameterHash') IN
    ('e941388b66330c8ca3f6454ad92dede9d90797b838b87b749605cf211b5a6cb1','04938b475541288b6613b5597937c471ab5efb17353d9b08d4dc701de37ca43d'))$replace$);
  ALTER TABLE public.v13_production_intent DROP CONSTRAINT v13_production_entry_source;
  EXECUTE format('ALTER TABLE public.v13_production_intent ADD CONSTRAINT v13_production_entry_source CHECK (%s) NOT VALID',updated);
END $migration$;
COMMIT;
