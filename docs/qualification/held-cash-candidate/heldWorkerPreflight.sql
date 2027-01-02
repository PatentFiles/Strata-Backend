-- PG17 only. Execute as the ordinary worker in a READ ONLY transaction.
-- Require one row and all fifteen values true. Any error or missing object fails.
-- Includes the native and retry checks with the four paired guard digests.
-- This statement only reads catalogs and never calls an approval function.
WITH native_profile AS (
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
   '835c4d7cda2ff25f83708369f40cf030a9170996c8ee1b71d802729464a42cf5'),
  ('public.strata_direct_entry_source'::regclass,'strata_native_zero_registered',
   'private.strata_native_zero_registered()'::regprocedure,5,true,
   '939a63fe1837dc8d471abf4a60db37f010babb10ee4ca18100c4792ce2397275')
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
    AND encode(sha256(convert_to(g.prosrc,'UTF8')),'hex')='4a4eb5808e9e9e1997181b0d92852b935db5f7acbce990b29a39ea550028427a')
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
  AS registration_guards
), refusal_profile AS (
WITH expected(name,body) AS (VALUES
 ('strata_class_refusal_scope','6538f918a5dc1d8e5d773f71ce0bf062a09da8f84c43385c68ac8a976eeebce6'),
 ('strata_class_source_valid','ad294edeeb47cd1aaf6b24e10690ab0bdfb2c631fa20281a9c73073630c6e72e'),
 ('strata_class_source_guard','2ff99f442c8377922218b73a88cffb0a8eff95e0915a4a7cbd59f2d9d8c56c7f'),
 ('strata_class_terms_valid','4f235257f1cde124b0f2acd3db012d97ca0e3e311e65b18088645ae1747eab32'),
 ('strata_class_refusal_guard','a0153ebdbe9a82763391cedeaea1f0444560572ca8782697c1923fe6a6f86328'),
 ('strata_class_legacy_guard','241822ed45b336d81655d48ab1add1e7fc270288aaa71ef7c2ae6b49c628c863'),
 ('strata_class_intent_guard','d59c127cd2eb00bbb5fd1d5e3c27957cb81455ba202ddb8e0a4d058f94a51a3d')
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
FROM rel
), reachable AS (
 SELECT * FROM pg_catalog.pg_roles WHERE pg_has_role(session_user,oid,'SET')
), expected(fn,writer,service_exec) AS (VALUES
 ('private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)'::regprocedure,
  'strata_direct_review_writer'::regrole,false),
 ('private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)'::regprocedure,
  'strata_direct_review_writer'::regrole,true),
 ('private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb)'::regprocedure,
  'strata_champion_policy_writer'::regrole,true),
 ('private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)'::regprocedure,
  'strata_champion_policy_writer'::regrole,true)
), gates AS (
 SELECT p.oid,p.proname,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS digest,
    (p.proowner=e.writer AND p.prosecdef AND p.prokind='f' AND NOT p.proretset
     AND p.prorettype='jsonb'::regtype AND p.prolang=(SELECT oid FROM pg_catalog.pg_language WHERE lanname='plpgsql')
     AND p.proconfig @> ARRAY['search_path=pg_catalog','row_security=on'] AND cardinality(p.proconfig)=2
     AND NOT (w.rolsuper OR w.rolcreaterole OR w.rolcreatedb OR w.rolcanlogin OR w.rolinherit OR w.rolreplication OR w.rolbypassrls)
     AND NOT has_schema_privilege(w.oid,'private','CREATE')
     AND has_function_privilege('strata_direct_review_service',p.oid,'EXECUTE')=e.service_exec
     AND NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
       WHERE acl.grantee<>p.proowner AND (NOT e.service_exec OR acl.is_grantable
        OR acl.grantee<>'strata_direct_review_service'::regrole))
     AND NOT EXISTS(SELECT FROM pg_catalog.pg_roles b
       WHERE b.rolname IN ('anon','authenticated','service_role','strata_api_runtime')
        AND has_function_privilege(b.oid,p.oid,'EXECUTE'))) IS TRUE AS scoped
 FROM expected e JOIN pg_catalog.pg_proc p ON p.oid=e.fn JOIN pg_catalog.pg_roles w ON w.oid=p.proowner
), protected(rel) AS (VALUES
 ('private.strata_direct_rounding_authority'::regclass),
 ('private.strata_direct_rounding_review_audit'::regclass),
 ('private.strata_direct_review_custody_v1'::regclass)
), evidence(rel) AS (VALUES
 ('private.strata_class_review_v2'::regclass),
 ('private.strata_class_revocation_v2'::regclass),
 ('private.strata_current_class_v2'::regclass)
), worker AS (
 SELECT current_setting('server_version_num')::int/10000=17
   AND current_setting('transaction_read_only')='on' AND current_user=session_user
   AND current_setting('row_security')='on' AND current_setting('session_replication_role')='origin'
   AND pg_has_role(session_user,'strata_api_runtime','USAGE')
   AND EXISTS(SELECT FROM reachable WHERE rolname=session_user)
   AND NOT EXISTS(SELECT FROM reachable WHERE rolsuper OR rolbypassrls OR rolcreaterole OR rolreplication
     OR rolname IN ('strata_champion_policy_writer','strata_direct_review_writer','strata_direct_review_service'))
   AND (SELECT count(*)=4 FROM gates)
   AND NOT EXISTS(SELECT FROM reachable r,gates g WHERE has_function_privilege(r.oid,g.oid,'EXECUTE')) AS isolated
), guard AS (
 SELECT encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS digest
 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_trigger t ON t.tgfoid=p.oid
 JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
 WHERE p.oid='private.strata_review_policy_guard()'::regprocedure AND NOT p.prosecdef
   AND p.proconfig=ARRAY['search_path=pg_catalog'] AND p.prorettype='trigger'::regtype
   AND p.prolang=(SELECT oid FROM pg_catalog.pg_language WHERE lanname='plpgsql')
   AND p.provolatile='v' AND NOT p.proisstrict AND NOT p.proleakproof AND p.proparallel='u'
   AND c.oid='public.v13_live_money_policy'::regclass AND c.relrowsecurity AND c.relowner=p.proowner
   AND t.tgname='review_immutable_class' AND t.tgtype=23 AND t.tgenabled='O'
   AND NOT t.tgisinternal AND t.tgqual IS NULL AND t.tgnargs=0 AND cardinality(t.tgattr::smallint[])=0
)
SELECT worker.isolated
 AND has_column_privilege(session_user,'private.strata_direct_rounding_authority','run_binding','SELECT')
 AND has_column_privilege(session_user,'private.strata_owner_arm_attempt','state','SELECT')
 AND has_table_privilege(session_user,'public.v13_production_observation','SELECT')
 AND has_table_privilege(session_user,'public.v13_production_observation','INSERT')
 AND NOT EXISTS(SELECT FROM reachable r CROSS JOIN protected t JOIN pg_catalog.pg_class c ON c.oid=t.rel
   WHERE NOT c.relrowsecurity OR c.relowner=r.oid OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE')
    OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER')) AS worker_isolated,
 (SELECT count(*)=2 FROM gates g WHERE g.scoped AND (g.proname,g.digest) IN
    (('strata_direct_review_gate_v1','4a4eb5808e9e9e1997181b0d92852b935db5f7acbce990b29a39ea550028427a'),
     ('strata_direct_run_gate_v2','481a74359c4a67ee9dc27106c8cf75dbc32bf13b5ded860bcc47a774d231236f')))
 AS issuer_scoped,
 EXISTS(SELECT FROM pg_catalog.pg_index WHERE indexrelid='private.direct_owner_one_decision_per_run'::regclass
   AND indrelid='private.strata_direct_rounding_authority'::regclass AND indisready AND indisunique AND indisvalid)
 AND EXISTS(SELECT FROM pg_catalog.pg_constraint WHERE conname='direct_owner_run_v2'
   AND conrelid='private.strata_direct_rounding_authority'::regclass AND convalidated AND contype='c')
 AND EXISTS(SELECT FROM pg_catalog.pg_trigger WHERE tgrelid='private.strata_direct_rounding_authority'::regclass
   AND tgname='zz_direct_run_immutable' AND tgenabled IN ('A','O'))
 AND EXISTS(SELECT FROM pg_catalog.pg_trigger WHERE tgrelid='private.strata_owner_arm_attempt'::regclass
   AND tgname='strata_owner_arm_history_guard' AND tgenabled IN ('A','O')) AS binding_guarded,
 worker.isolated AS worker_cannot_issue,
 NOT EXISTS(SELECT FROM evidence e JOIN pg_catalog.pg_class c ON c.oid=e.rel
    WHERE NOT has_table_privilege(session_user,c.oid,'SELECT') OR (c.relkind='r' AND NOT c.relrowsecurity)
       OR EXISTS(SELECT FROM reachable r WHERE c.relowner=r.oid OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE')
       OR has_table_privilege(r.oid,c.oid,'TRIGGER,TRUNCATE,DELETE'))) AS receipt_read_only,
 EXISTS(SELECT FROM gates g,guard h WHERE g.proname='strata_champion_policy_gate_v2' AND g.scoped
   AND (g.digest,h.digest) IN
    (('ddf87e5c00dece1eb8d3935c318f6ed64000bfb300418b8a5cd99108405c8ac3','27b621e70399b2881630961edc0a397441c1e8bd9bceb59742b6849224beb39a'),
     ('5452061ee7d6ff89670ca33f5834ea88ef4e5fd2c22a8f86e7408d9d5eec3f35','aaf959daaede5b07a2142a6c079e3ffdadf074a515de1e278d40eceea0250729')))
 AS policy_gate_pinned,
 EXISTS(SELECT FROM gates g WHERE g.proname='strata_held_stake_gate_v1' AND g.scoped
   AND ((g.digest='e03636fbe2a8f07344040820f09af2531dd5ef3b14cfddb59c6f7e01a1b09d9d'
        AND to_regclass('private.strata_held_renewal_link_v1') IS NULL)
     OR (g.digest='40781bd2e5ce040afa8ca2c8ba29ea99e0182977b357db823264201106addeef'
        AND (EXISTS(SELECT FROM pg_class k JOIN pg_namespace n ON n.oid=k.relnamespace
 JOIN pg_roles w ON w.rolname='strata_champion_policy_writer'
 JOIN pg_attribute att ON att.attrelid=k.oid AND att.attnum=1
 WHERE n.nspname='private' AND k.relname='strata_held_renewal_link_v1' AND k.relkind='r'
   AND k.relpersistence='p' AND k.relowner=pg_catalog.to_regrole('postgres')
   AND k.relrowsecurity AND NOT k.relforcerowsecurity AND NOT k.relhassubclass AND NOT k.relispartition
   AND NOT k.relhastriggers AND NOT k.relhasrules AND k.relnatts=1
   AND att.attname='digest' AND att.atttypid='bytea'::regtype AND att.attnotnull
   AND NOT att.attisdropped AND NOT att.atthasdef
   AND NOT w.rolcanlogin AND NOT w.rolsuper AND NOT w.rolbypassrls AND NOT w.rolinherit
   AND NOT EXISTS(SELECT FROM aclexplode(coalesce(k.relacl,acldefault('r',k.relowner))) x
                  WHERE x.grantee<>k.relowner)
   AND (SELECT count(*)=1 AND bool_and(x.grantor=k.relowner AND x.grantee=w.oid AND
     x.privilege_type='SELECT' AND NOT x.is_grantable) FROM aclexplode(att.attacl) x)
   AND (SELECT count(*)=1 AND bool_and(y.polname='held_renewal_link_reader' AND y.polcmd='r'
      AND y.polpermissive AND y.polroles=ARRAY[w.oid] AND y.polwithcheck IS NULL
      AND pg_get_expr(y.polqual,y.polrelid)='true') FROM pg_policy y WHERE y.polrelid=k.oid)
   -- Exact ACLs above also exclude PUBLIC. Managed cluster-wide backup
   -- readers do not acquire a grant from this migration. No role except
   -- the nonlogin writer may inherit the policy, and no other application
   -- identity may reach this table even by membership.
   AND NOT EXISTS(SELECT FROM pg_roles r WHERE NOT r.rolsuper AND r.oid NOT IN (k.relowner,w.oid)
      AND (pg_has_role(r.oid,w.oid,'SET') OR pg_has_role(r.oid,w.oid,'USAGE')))
   AND NOT EXISTS(SELECT FROM pg_roles r WHERE NOT r.rolsuper AND r.oid<>k.relowner
     AND (left(r.rolname,7)='strata_' OR r.rolname IN ('anon','authenticated','service_role')
       OR (r.rolbypassrls AND pg_has_role(r.oid,'pg_write_all_data','USAGE')))
     AND (has_table_privilege(r.oid,k.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
        OR has_any_column_privilege(r.oid,k.oid,'INSERT,UPDATE,REFERENCES')
        OR (r.oid<>w.oid AND has_any_column_privilege(r.oid,k.oid,'SELECT')))))
 AND EXISTS (SELECT FROM pg_policy x JOIN pg_class rel ON rel.oid=x.polrelid
 WHERE x.polrelid=pg_catalog.to_regclass('private.strata_held_cash_request_v1') AND rel.relrowsecurity
 AND rel.relowner=pg_catalog.to_regrole('postgres') AND NOT x.polpermissive AND x.polcmd='a'
 AND x.polname='held_request_current_link' AND x.polroles=ARRAY['strata_direct_review_writer'::regrole::oid]
 AND x.polqual IS NULL AND encode(sha256(convert_to(pg_get_expr(x.polwithcheck,x.polrelid,false),'UTF8')),'hex')=
     '0ec3de8f2909d485cb72d900908d75eb98c8185b6c2e259f3e403acd9b71b096'))))) AS held_gate_pinned,
 EXISTS(SELECT FROM pg_catalog.pg_constraint
   WHERE conrelid='public.v13_live_money_policy'::regclass AND conname='v13_live_money_policy_entry_mode_check'
    AND contype='c' AND convalidated AND conislocal AND NOT connoinherit AND coninhcount=0
    AND encode(sha256(convert_to(pg_get_constraintdef(oid,false),'UTF8')),'hex')=
      '80681cfa190eb9dddd95b10e4cc9b95064920ce1187fc56ff1046a8882c9c01e')
 AS held_policy_guarded,
 native_profile.*,refusal_profile.*
FROM worker CROSS JOIN native_profile CROSS JOIN refusal_profile;
