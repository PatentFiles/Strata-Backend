-- Run in a read-only transaction under the actual restricted worker login.
WITH expected(name,body) AS (VALUES
 ('strata_class_refusal_scope','c9ab21be6ac6c8f628ee02a668143fde50a1047387aba03e50ad74f054704092'),
 ('strata_class_source_valid','ad294edeeb47cd1aaf6b24e10690ab0bdfb2c631fa20281a9c73073630c6e72e'),
 ('strata_class_source_guard','2ff99f442c8377922218b73a88cffb0a8eff95e0915a4a7cbd59f2d9d8c56c7f'),
 ('strata_class_terms_valid','4f235257f1cde124b0f2acd3db012d97ca0e3e311e65b18088645ae1747eab32'),
 ('strata_class_refusal_guard','a0153ebdbe9a82763391cedeaea1f0444560572ca8782697c1923fe6a6f86328'),
 ('strata_class_legacy_guard','241822ed45b336d81655d48ab1add1e7fc270288aaa71ef7c2ae6b49c628c863'),
 ('strata_class_intent_guard','f61ffd80568e904d82021567690ab66b01f0cc4fbcdb0d67ec68e00136d2065b')
), installed AS (
 SELECT p.oid,p.proname FROM expected e JOIN pg_proc p ON p.proname=e.name
 WHERE p.pronamespace='private'::regnamespace AND p.proconfig=ARRAY['search_path=pg_catalog']
 AND NOT p.prosecdef AND p.provolatile='v'
 AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=e.body
 AND (p.prorettype='trigger'::regtype OR has_function_privilege(session_user,p.oid,'EXECUTE'))
), binding(tab,fn,kind) AS (VALUES
 ('public.strata_direct_entry_source'::regclass,'strata_class_source_guard',7),
 ('private.strata_champion_price_refusal'::regclass,'strata_class_refusal_guard',7),
 ('private.strata_direct_price_refusal'::regclass,'strata_class_legacy_guard',7),
 ('public.v13_production_intent'::regclass,'strata_class_intent_guard',7)
), rel AS (SELECT 'private.strata_champion_price_refusal'::regclass AS r)
SELECT current_setting('transaction_read_only')='on' AND current_user=session_user
 AND current_setting('session_replication_role')='origin' AND current_setting('row_security')='on'
 AND pg_has_role(session_user,'strata_api_runtime','USAGE')
 AND row_security_active(r) AND has_table_privilege(session_user,r,'SELECT')
 AND NOT has_any_column_privilege(session_user,r,'UPDATE')
 AND NOT has_column_privilege(session_user,r,'recorded_at','INSERT')
 AND NOT has_table_privilege(session_user,r,'TRUNCATE,DELETE,TRIGGER')
 AND NOT EXISTS(SELECT FROM unnest(ARRAY['source_id','account_id','crossing_key','owner_user_id','source_sha256',
        'release_sha','policy_hash','class_ceiling','best_ask_micros']) t(k)
    WHERE NOT has_column_privilege(session_user,r,k,'INSERT'))
 AND NOT EXISTS(SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) t(k)
    WHERE has_any_column_privilege(k,r,'SELECT,INSERT,UPDATE') OR has_table_privilege(k,r,'DELETE,TRUNCATE,TRIGGER'))
 AS class_refusal_access,
 (SELECT count(*)=7 AND count(DISTINCT proname)=7 FROM installed)
 AND (SELECT count(*)=4 FROM binding b JOIN installed i ON i.proname=b.fn
   JOIN pg_trigger t ON t.tgfoid=i.oid AND t.tgrelid=b.tab AND t.tgname=b.fn
   WHERE t.tgenabled='O' AND t.tgtype=b.kind AND t.tgnargs=0 AND
   ((b.fn='strata_class_intent_guard')=(t.tgqual IS NOT NULL)))
 AND EXISTS(SELECT FROM pg_trigger t WHERE t.tgrelid=r AND t.tgname='champion_refusal_immutable'
    AND t.tgenabled='O' AND t.tgtype=27 AND t.tgfoid='public.strata_direct_source_immutable()'::regprocedure)
 AS class_refusal_guards,
 (SELECT count(*)=3 FROM pg_index i WHERE i.indisunique AND i.indisvalid AND i.indisready AND
    ((i.indexrelid='public.strata_direct_entry_source_generation_unique'::regclass AND i.indnkeyatts=4
      AND pg_get_indexdef(i.indexrelid,4,true)='class_generation' AND i.indpred IS NULL)
    OR i.indexrelid='public.strata_class_one_fresh_per_refusal'::regclass
    OR (i.indexrelid='public.v13_production_crossing_unique'::regclass AND i.indnkeyatts=2
      AND pg_get_indexdef(i.indexrelid,1,true)='account_id' AND pg_get_indexdef(i.indexrelid,2,true)='crossing_key')))
 AS class_refusal_uniqueness
FROM rel;
