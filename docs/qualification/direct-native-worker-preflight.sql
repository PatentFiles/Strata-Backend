-- Read-only PG17 inventory. Run as the ordinary worker login in a READ ONLY
-- transaction. Missing objects, errors or anything other than four true values
-- stop qualification. No credential, review, account or trading data is read.
WITH reachable AS (
  SELECT oid,rolname,rolsuper,rolcreaterole,rolbypassrls,rolreplication
  FROM pg_catalog.pg_roles WHERE pg_has_role(session_user,oid,'SET')
), protected(relation) AS (VALUES
  ('private.strata_direct_rounding_authority'::regclass),
  ('private.strata_direct_rounding_review_audit'::regclass),
  ('private.strata_direct_review_custody_v1'::regclass)
), gate AS (
  SELECT * FROM pg_catalog.pg_proc
  WHERE oid='private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)'::regprocedure
), expected(relation,name,fn,kind,deferred,body) AS (VALUES
  ('private.strata_direct_rounding_authority'::regclass,'serialize_direct_rounding_authority',
   'private.serialize_direct_rounding_authority()'::regprocedure,31,false,
   '3f205fbd55a308a0f23970ec688e8cc9449e98b9aadfcd378a3925ffa616e01a'),
  ('private.strata_direct_rounding_authority'::regclass,'reject_direct_rounding_truncate',
   'private.reject_direct_rounding_truncate()'::regprocedure,34,false,
   '8ac57501aaf472eb21585ad7fb812b6de67a09bbcecb5c742986edfff529fd30'),
  ('public.strata_direct_entry_source'::regclass,'strata_native_zero_source_guard',
   'private.strata_native_zero_source_guard()'::regprocedure,7,false,
   'c280e1b7faa66f60b6a4ec53ba98df8da9bd05e54ab528a3942870180c5c64d2'),
  ('public.strata_direct_entry_source'::regclass,'strata_native_zero_registered',
   'private.strata_native_zero_registered()'::regprocedure,5,true,
   'ede3f5e53b6b54fab609f12e0d4ca9b6c6003d6580565d098dec5c3ffa75f16e')
)
SELECT current_setting('transaction_read_only')='on' AND current_user=session_user
  AND current_setting('session_replication_role')='origin' AND current_setting('row_security')='on'
  AND pg_has_role(session_user,'strata_api_runtime','USAGE')
  AND EXISTS(SELECT 1 FROM reachable WHERE rolname=session_user)
  AND NOT EXISTS(SELECT 1 FROM reachable WHERE rolsuper OR rolcreaterole OR rolbypassrls OR rolreplication
    OR rolname IN ('strata_direct_review_writer','strata_direct_review_service'))
  AS restricted_login,
  has_table_privilege(session_user,'private.strata_direct_rounding_authority','SELECT')
  AND NOT EXISTS(SELECT 1 FROM reachable r CROSS JOIN protected t
    JOIN pg_catalog.pg_class c ON c.oid=t.relation
    WHERE NOT c.relrowsecurity OR c.relowner=r.oid
      OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE')
      OR has_table_privilege(r.oid,c.oid,'TRIGGER,TRUNCATE,DELETE')
      OR (c.oid<>'private.strata_direct_rounding_authority'::regclass
          AND has_any_column_privilege(r.oid,c.oid,'SELECT')))
  AND NOT EXISTS(SELECT 1 FROM reachable r,gate g WHERE has_function_privilege(r.oid,g.oid,'EXECUTE'))
  AS registry_read_only,
  EXISTS(SELECT 1 FROM gate g WHERE g.prosecdef AND g.proowner='strata_direct_review_writer'::regrole
    AND g.proconfig @> ARRAY['search_path=pg_catalog','row_security=on'] AND cardinality(g.proconfig)=2
    AND encode(sha256(convert_to(g.prosrc,'UTF8')),'hex')='19b9a6da733b8c11bbac91c5434ee85858345c8bab3fe9f0ef962d6ab196f39f')
  AND EXISTS(SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid='private.strata_direct_review_custody_v1'::regclass
      AND convalidated AND conname='direct_review_evidence_v1'
      AND strpos(pg_get_constraintdef(oid),'6afb18765c65cef4513072f5cbb929e607850b56d8f889c1e831c21429f75e33')>0
      AND strpos(pg_get_constraintdef(oid),'95b4cb9a320bff1799deef0f14b629b99568b960e0500c0111297ada20736d21')>0)
  AS issuer_pins,
  (SELECT count(*)=4 FROM expected e JOIN pg_catalog.pg_trigger t
    ON t.tgrelid=e.relation AND t.tgname=e.name AND t.tgfoid=e.fn
    JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
    WHERE t.tgenabled IN ('O','A') AND t.tgtype=e.kind AND NOT p.prosecdef
      AND t.tgdeferrable=e.deferred AND t.tginitdeferred=e.deferred
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=e.body)
  AND EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='public.strata_direct_entry_source'::regclass
    AND tgname='strata_direct_price_source_guard' AND tgenabled IN ('A','O'))
  AND EXISTS(SELECT 1 FROM pg_catalog.pg_index WHERE indrelid='public.strata_direct_entry_source'::regclass
    AND indexrelid='public.strata_one_native_zero_per_market'::regclass AND indisunique AND indisvalid AND indisready)
  AS registration_guards;
