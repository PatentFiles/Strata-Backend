-- Catalog evidence only. Uses one read-only snapshot and reads no account or trade rows.
-- The external review receipt compares catalog_sha256 to an independently qualified
-- reference for this release and PostgreSQL major. This query cannot authorize adoption.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;

WITH objects AS (
  SELECT to_regclass('public.v13_production_account') AS account,
         to_regclass('private.strata_owner_hold_adoption') AS receipts
), spec(rel, trigger_name, fn, bits, deferred, cols, body_sha) AS (VALUES
  ('public.v13_production_account','strata_check_owner_held_policy','public.strata_check_owner_held_policy()',23,false,
   ARRAY['id','owner_held_policy','owner_user_id'],'f286648e0f0540e7b5365d1199ece46f43d2afeec600d0615700b96a688f201e'),
  ('public.v13_production_account','strata_hold_binding_pair_at_commit','private.strata_finish_hold_adoption()',21,true,
   ARRAY['owner_held_policy'],'8209cb010fd17a6780cfff9076efce74dec0cc4be4ac9a64dd5a2f3b12b6c123'),
  ('private.strata_owner_hold_adoption','strata_hold_receipt_pair_at_commit','private.strata_finish_hold_adoption()',5,true,
   ARRAY[]::text[],'8209cb010fd17a6780cfff9076efce74dec0cc4be4ac9a64dd5a2f3b12b6c123'),
  ('private.strata_owner_hold_adoption','strata_guard_hold_adoption_receipt','private.strata_guard_hold_adoption_receipt()',31,false,
   ARRAY[]::text[],'5dd951746e0bc1c2964dacd482d7395694cc1362f6c50128551cd17061009191')
), guards AS (
  SELECT s.trigger_name,
         (t.tgtype=s.bits AND t.tgenabled IN ('O','A') AND NOT t.tgisinternal
          AND t.tgnargs=0 AND t.tgqual IS NULL AND t.tgdeferrable=s.deferred
          AND t.tginitdeferred=s.deferred AND (t.tgconstraint<>0)=s.deferred
          AND t.tgfoid=to_regprocedure(s.fn) AND NOT p.prosecdef AND p.pronargs=0
          AND p.prorettype='trigger'::regtype AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
          AND p.proconfig=ARRAY['search_path=pg_catalog']
          AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=s.body_sha
          AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                          WHERE a.grantee<>p.proowner)
          AND ARRAY(SELECT a.attname::text FROM unnest(t.tgattr::smallint[]) n
                    JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attnum=n ORDER BY a.attname)=s.cols
         ) IS TRUE AS ok,
         pg_get_triggerdef(t.oid,false) AS definition,
         encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS function_sha256
  FROM spec s LEFT JOIN pg_trigger t ON t.tgrelid=to_regclass(s.rel) AND t.tgname=s.trigger_name
  LEFT JOIN pg_proc p ON p.oid=t.tgfoid
), cols AS (
  SELECT a.attname::text AS name, format_type(a.atttypid,a.atttypmod) AS type_name,
         a.attnotnull AS required, a.attidentity::text AS identity_kind,
         a.attgenerated::text AS generated_kind, pg_get_expr(d.adbin,d.adrelid) AS default_expr
  FROM objects o JOIN pg_attribute a ON a.attrelid=o.receipts AND a.attnum>0 AND NOT a.attisdropped
  LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
), expected_cols(name,type_name,default_expr) AS (VALUES
  ('execution_account_id','text',NULL::text), ('owner_user_id','uuid',NULL),
  ('request_id','uuid',NULL), ('committing_xid','xid8','pg_current_xact_id()'),
  ('payload','jsonb',NULL), ('receipt_digest','text',NULL),
  ('created_at','timestamp with time zone','clock_timestamp()')
), constraints AS (
  SELECT c.contype::text AS kind, pg_get_constraintdef(c.oid,false) AS definition, c.convalidated,
         c.condeferrable, c.condeferred, c.confrelid, c.conkey, c.confkey
  FROM objects o JOIN pg_constraint c ON c.conrelid=o.receipts
  WHERE c.contype IN ('p','u','f','c','x')
), flags AS (
  SELECT o.*,
    current_setting('session_replication_role')='origin' AS origin_mode,
    EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid=o.account AND a.attname='owner_held_policy'
            AND a.atttypid='jsonb'::regtype AND NOT a.attisdropped AND NOT a.attnotnull
            AND NOT a.atthasdef AND a.attidentity='' AND a.attgenerated='') AS binding_column_ok,
    EXISTS (SELECT FROM pg_constraint c WHERE c.conrelid=o.account AND c.conname='strata_hold_install_pending') AS pending_named,
    EXISTS (SELECT FROM pg_constraint c WHERE c.conrelid=o.account AND c.conname='strata_hold_install_pending'
            AND c.contype='c' AND c.convalidated AND NOT c.condeferrable
            AND pg_get_expr(c.conbin,c.conrelid)='(owner_held_policy IS NULL)') AS pending_exact,
    (SELECT ok FROM guards WHERE trigger_name='strata_check_owner_held_policy') AS binding_guard_ok,
    (SELECT count(*)=4 AND bool_and(ok) FROM guards) AS all_guards_ok,
    (SELECT count(*)=2 FROM pg_trigger WHERE tgrelid=o.receipts AND NOT tgisinternal) AS receipt_trigger_set_ok,
    NOT EXISTS (SELECT FROM expected_cols e FULL JOIN cols a USING(name)
                WHERE e.name IS NULL OR a.name IS NULL OR a.type_name<>e.type_name OR NOT a.required
                   OR a.identity_kind<>'' OR a.generated_kind<>'' OR a.default_expr IS DISTINCT FROM e.default_expr) AS receipt_columns_ok,
    (SELECT count(*)=5 AND count(*) FILTER (WHERE kind='c')=2
       AND count(*) FILTER (WHERE kind='p' AND definition='PRIMARY KEY (execution_account_id)')=1
       AND count(*) FILTER (WHERE kind='u' AND definition='UNIQUE (owner_user_id, request_id)')=1
       AND count(*) FILTER (WHERE kind='f' AND confrelid=o.account
         AND ARRAY(SELECT a.attname::text FROM unnest(conkey) WITH ORDINALITY k(n,i)
                   JOIN pg_attribute a ON a.attrelid=o.receipts AND a.attnum=k.n ORDER BY k.i)=ARRAY['execution_account_id','owner_user_id']
         AND ARRAY(SELECT a.attname::text FROM unnest(confkey) WITH ORDINALITY k(n,i)
                   JOIN pg_attribute a ON a.attrelid=o.account AND a.attnum=k.n ORDER BY k.i)=ARRAY['id','owner_user_id'])=1
       AND bool_and(convalidated AND NOT condeferrable AND NOT condeferred) FROM constraints) IS TRUE AS receipt_keys_ok,
    EXISTS (SELECT FROM pg_class c WHERE c.oid=o.receipts AND c.relkind='r' AND c.relpersistence='p'
      AND NOT c.relispartition AND c.relrowsecurity
      AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhrelid=c.oid OR inhparent=c.oid)
      AND NOT EXISTS (SELECT FROM pg_policy WHERE polrelid=c.oid)
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee<>c.relowner)
      AND NOT EXISTS (SELECT FROM pg_attribute col CROSS JOIN LATERAL aclexplode(col.attacl) a
                      WHERE col.attrelid=c.oid AND a.grantee<>c.relowner)
      AND NOT EXISTS (SELECT FROM pg_roles role WHERE role.rolname IN ('anon','authenticated','service_role','strata_api_runtime')
        AND (role.rolsuper OR pg_has_role(role.oid,c.relowner,'MEMBER')
          OR has_table_privilege(role.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
          OR has_any_column_privilege(role.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))) AS receipt_access_ok
  FROM objects o
), catalog AS (
  SELECT f.*,
    jsonb_build_object(
      'checks',to_jsonb(f)-'account'-'receipts',
      'triggers',(SELECT jsonb_agg(to_jsonb(g) ORDER BY g.trigger_name COLLATE "C") FROM guards g),
      'columns',(SELECT jsonb_agg(to_jsonb(c) ORDER BY c.name COLLATE "C") FROM cols c),
      'constraints',(SELECT jsonb_agg(jsonb_build_array(kind,definition,convalidated,condeferrable,condeferred)
                                     ORDER BY kind COLLATE "C",definition COLLATE "C") FROM constraints)
    ) AS detail
  FROM flags f
)
SELECT jsonb_build_object(
  'contract','strata.dormant-hold-catalog.v1', 'database',current_database(),
  'database_oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),
  'postgres_major',current_setting('server_version_num')::integer / 10000,
  'observed_at',statement_timestamp(),
  'state',CASE
    WHEN account IS NULL THEN 'BASE_MISSING'
    WHEN origin_mode AND binding_column_ok AND binding_guard_ok AND pending_exact AND receipts IS NULL
         AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=account AND tgname='strata_hold_binding_pair_at_commit')
         AND to_regprocedure('private.strata_finish_hold_adoption()') IS NULL
         AND to_regprocedure('private.strata_guard_hold_adoption_receipt()') IS NULL THEN 'PHASE_ONE_ONLY'
    WHEN origin_mode AND binding_column_ok AND NOT pending_named AND all_guards_ok AND receipt_trigger_set_ok
         AND receipt_columns_ok AND receipt_keys_ok AND receipt_access_ok THEN 'CATALOG_OBSERVED'
    ELSE 'ABSENT_OR_DRIFT' END,
  'catalog_sha256',encode(sha256(convert_to(detail::text,'UTF8')),'hex'),
  'catalog',detail, 'account_binding_checked',false, 'confers_trading_authority',false
) AS hold_install_readback
FROM catalog;
COMMIT;
