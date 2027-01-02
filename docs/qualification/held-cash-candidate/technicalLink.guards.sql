-- Offline review artifact. PG17, search_path=pg_catalog, origin replication.
-- One catalog-only scalar. No application rows, settings changes, locks or grants.
-- Caller verifies the managed operator/session and stabilizes the seven inputs
-- before checking. A point-in-time match cannot attest to historical signatures.
-- Reference SHA-256 of stopped-signer.review.sql and stopped-prepare.review.sql
-- d1f257e144ad770385e6b17b887a23d735aec41d01cd553fa07d29088495dfeb
-- a719637e4a58ee16ec3075d51dc20317dd730c20e1061d7bffc3e333042271e0
WITH
spec(rel,fn,pk,cols,op,allowed,policy,expr_hash) AS (VALUES
 ('stopped_signer_boot_v1','stopped_signer_guard_v1','deployment',
  'deployment:uuid,revision:text,spki:text,created_at:timestamptz',
  'INSERT','deployment,revision,spki','signer_boot',
  '535320c2efcb2400d6eeacd24c0dc99fafa7c15f208f0263a661f2ea7e14a178'),
 ('stopped_signer_request_v1','stopped_signer_guard_v1','nonce',
  'nonce:uuid,plan:text,revision:text,deployment:uuid,spki:text,account:text,owner_id:uuid,epoch:int8,policy:text,stake_revision:int8,stake_cents:int8,scope:text,created_ms:int8,old_id:uuid,next_id:uuid,valid_until:timestamptz',
  'SELECT','nonce,plan,revision,deployment,spki,account,owner_id,epoch,policy,stake_revision,stake_cents,scope,created_ms','signer_scope',
  '95ae86ab85d7611d0259a7d63e1b353ce67551b2825fd0d4ce48c31536bdf9bf'),
 ('stopped_signer_observation_v1','stopped_signer_guard_v1','nonce',
  'nonce:uuid,observed_ms:int8,history:text,snapshot:text,signature:text',
  'INSERT','nonce,observed_ms,history,snapshot,signature','signer_publish',
  'af657d20b0b12949dc6ceb93a3c24318fca7b5fb98c41bafe5b586535a741c8b'),
 ('stopped_signer_claim_v1','stopped_signer_guard_v1','nonce',
  'nonce:uuid,claimant:text,claimed_ms:int8',NULL,NULL,NULL,NULL),
 ('stopped_signer_consumed_v1','stopped_signer_guard_v1','nonce',
  'nonce:uuid,account_projection:text,preserved:text,decided_ms:int8',NULL,NULL,NULL,NULL),
 ('stopped_prepare_v1','stopped_prepare_guard_v1','deployment',
  'deployment:uuid,revision:text,spki:text,plan:text,scope:text,account:text,owner_id:uuid,epoch:int8,policy:text,stake_revision:int8,stake_cents:int8,created_ms:int8',
  'SELECT','deployment,revision,spki,plan,scope,account,owner_id,epoch,policy,stake_revision,stake_cents,created_ms','prepare_scope',
  '9d44ac99378c97b87e4ee5d6287744222b1bd2fbfba1997e7da0c33d399c21bf'),
 ('stopped_prepare_ready_v1','stopped_prepare_guard_v1','deployment',
  'deployment:uuid,plan:text,scope:text,ready_ms:int8',
  'INSERT','deployment,plan,scope','acknowledge_scope',
  'c60113dbedd7903dc4260607b2af0ac98c09eb76befc1f4683598c63669123b4')
), refs AS (
 SELECT s.*,c.oid AS tab,c.relowner AS owner_oid
 FROM spec s JOIN pg_class c ON c.relname=s.rel
 JOIN pg_namespace n ON n.oid=c.relnamespace AND n.nspname='private'
 WHERE c.relkind='r' AND c.relpersistence='p' AND c.relowner='postgres'::regrole
  AND c.relrowsecurity AND NOT c.relforcerowsecurity AND c.relhastriggers
  AND NOT c.relhasrules AND NOT c.relhassubclass AND NOT c.relispartition
  AND NOT EXISTS(SELECT FROM pg_inherits i WHERE i.inhrelid=c.oid OR i.inhparent=c.oid)
  AND c.relnatts=cardinality(string_to_array(s.cols,','))
  AND (SELECT string_agg(a.attname::text||':'||t.typname::text,',' ORDER BY a.attnum)
       FROM pg_attribute a JOIN pg_type t ON t.oid=a.atttypid AND t.typnamespace='pg_catalog'::regnamespace
       WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attnotnull
         AND a.attgenerated='' AND a.attidentity='' AND a.atttypmod=-1)=s.cols
  AND EXISTS(SELECT FROM pg_constraint x JOIN pg_index i ON i.indexrelid=x.conindid
    JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname=s.pk
    WHERE x.conrelid=c.oid AND x.contype='p' AND x.convalidated AND NOT x.condeferrable
      AND x.conkey=ARRAY[a.attnum] AND i.indisprimary AND i.indisvalid AND i.indisready AND i.indislive)
  AND NOT EXISTS(SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) x
                 WHERE x.grantee<>c.relowner OR x.grantor<>c.relowner)
), fk(rel,parent_rel,keys) AS (VALUES
 ('stopped_signer_request_v1','stopped_signer_boot_v1','deployment,revision,spki'),
 ('stopped_signer_observation_v1','stopped_signer_request_v1','nonce'),
 ('stopped_signer_claim_v1','stopped_signer_observation_v1','nonce'),
 ('stopped_signer_consumed_v1','stopped_signer_claim_v1','nonce'),
 ('stopped_prepare_v1','stopped_signer_boot_v1','deployment,revision,spki'),
 ('stopped_prepare_ready_v1','stopped_prepare_v1','deployment,plan,scope')
), guard(fn,body_hash) AS (VALUES
 ('stopped_signer_guard_v1','07cdc3015b2128a55d757d80517ce0ec57da45acf2bb1270c72aa5d59b9f39f6'),
 ('stopped_prepare_guard_v1','05901075e9899e6c3090d50d8ad1770faa80346f1e38128c10fb7fa66a7a80ae')
), functions_ok AS (
 SELECT g.fn,p.oid AS func FROM guard g JOIN pg_proc p ON p.proname=g.fn
 JOIN pg_namespace n ON n.oid=p.pronamespace AND n.nspname='private'
 WHERE p.proowner='postgres'::regrole AND p.prokind='f' AND p.prorettype='trigger'::regtype
   AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
   AND p.pronargs=0 AND NOT p.prosecdef AND NOT p.proretset AND NOT p.proisstrict
   AND NOT p.proleakproof AND p.provolatile='v' AND p.proparallel='u'
   AND p.proconfig=ARRAY['search_path=pg_catalog']
   AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=g.body_hash
   AND NOT EXISTS(SELECT FROM pg_proc x WHERE x.pronamespace=p.pronamespace
                  AND x.proname=p.proname AND x.oid<>p.oid)
   AND NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                  WHERE a.grantee<>p.proowner OR a.grantor<>p.proowner)
), expected_triggers AS (
 -- BEFORE UPDATE|DELETE|TRUNCATE statement, signer AFTER INSERT row,
 -- prepare BEFORE INSERT row and the single AFTER INSERT notification.
 SELECT r.tab,f.func,t.label,t.bits FROM refs r JOIN functions_ok f ON f.fn=r.fn
 CROSS JOIN LATERAL (VALUES ('retain',58),
    ('source_check',CASE WHEN r.fn='stopped_signer_guard_v1' THEN 5 ELSE 7 END),
    ('wake_preparer',5)) t(label,bits)
 WHERE t.label<>'wake_preparer' OR r.rel='stopped_prepare_v1'
), worker AS (
 SELECT w.oid FROM pg_roles w WHERE w.rolname='strata_api_login_20261125'
   AND w.oid=35527::oid AND w.rolcanlogin AND w.rolinherit
   AND pg_has_role(w.oid,'strata_api_runtime','USAGE')
   AND has_schema_privilege(w.oid,'private','USAGE') AND NOT has_schema_privilege(w.oid,'private','CREATE')
   AND NOT EXISTS(SELECT FROM pg_roles r WHERE (r.oid=w.oid OR pg_has_role(w.oid,r.oid,'MEMBER'))
     AND (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolreplication OR r.rolcreatedb
       OR r.rolname IN ('postgres','strata_direct_review_writer','strata_direct_review_service',
                       'strata_champion_policy_writer','strata_renewal_delivery_v1',
                       'pg_read_all_data','pg_write_all_data')))
   AND NOT EXISTS(SELECT FROM pg_roles r WHERE NOT r.rolsuper AND r.oid<>w.oid
     AND (pg_has_role(r.oid,w.oid,'SET') OR pg_has_role(r.oid,w.oid,'USAGE')))
), expected_columns AS (
 SELECT r.tab,a.attnum,w.oid AS grantee,r.owner_oid AS grantor,r.op AS privilege_type
 FROM refs r JOIN pg_attribute a ON a.attrelid=r.tab CROSS JOIN worker w
 WHERE a.attnum>0 AND NOT a.attisdropped
   AND a.attname::text=ANY(string_to_array(r.allowed,','))
), actual_columns AS (
 SELECT r.tab,a.attnum,x.grantee,x.grantor,x.privilege_type,x.is_grantable
 FROM refs r JOIN pg_attribute a ON a.attrelid=r.tab
 CROSS JOIN LATERAL aclexplode(a.attacl) x
)
SELECT (
 current_setting('server_version_num')::int/10000=17
 AND current_setting('search_path')='pg_catalog'
 AND current_setting('session_replication_role')='origin' AND NOT pg_is_in_recovery()
 AND (SELECT count(*) FROM worker)=1
 AND (SELECT count(*) FROM refs)=7 AND (SELECT count(*) FROM functions_ok)=2
 AND (SELECT count(*) FROM pg_constraint c JOIN refs r ON r.tab=c.conrelid WHERE c.contype='f')=6
 AND NOT EXISTS(
  SELECT FROM fk x JOIN refs r ON r.rel=x.rel JOIN refs parent ON parent.rel=x.parent_rel
  WHERE NOT EXISTS(
   SELECT FROM pg_constraint k WHERE k.contype='f' AND k.convalidated AND NOT k.condeferrable
    AND k.conrelid=r.tab AND k.confrelid=parent.tab AND k.confupdtype='a' AND k.confdeltype='a'
    AND k.confmatchtype='s'
    AND k.conkey=ARRAY(SELECT a.attnum FROM unnest(string_to_array(x.keys,',')) WITH ORDINALITY u(col,pos)
      JOIN pg_attribute a ON a.attrelid=r.tab AND a.attname=u.col ORDER BY u.pos)
    AND k.confkey=ARRAY(SELECT a.attnum FROM unnest(string_to_array(x.keys,',')) WITH ORDINALITY u(col,pos)
      JOIN pg_attribute a ON a.attrelid=parent.tab AND a.attname=u.col ORDER BY u.pos)
    AND (SELECT count(*)=4 AND bool_and(t.tgenabled='O' AND t.tgisinternal)
         FROM pg_trigger t WHERE t.tgconstraint=k.oid)))
 AND (SELECT count(*) FROM pg_trigger t JOIN refs r ON t.tgrelid=r.tab WHERE NOT t.tgisinternal)=15
 AND (SELECT count(*) FROM expected_triggers x JOIN pg_trigger t
      ON t.tgrelid=x.tab AND t.tgfoid=x.func AND t.tgname=x.label AND t.tgtype=x.bits
      WHERE t.tgenabled='O' AND NOT t.tgisinternal AND t.tgparentid=0 AND t.tgconstraint=0
        AND NOT t.tgdeferrable AND NOT t.tginitdeferred AND t.tgqual IS NULL
        AND t.tgnargs=0 AND cardinality(t.tgattr::smallint[])=0
        AND t.tgoldtable IS NULL AND t.tgnewtable IS NULL)=15
 AND (SELECT count(*) FROM expected_columns)=36
 AND (SELECT count(*) FROM actual_columns)=36
 AND (SELECT count(*) FROM expected_columns e JOIN actual_columns a
       USING(tab,attnum,grantee,grantor,privilege_type) WHERE NOT a.is_grantable)=36
 -- Direct ACLs above are exact. Also reject effective broad privileges for
 -- the application identities, including paths through inherited roles.
 AND NOT EXISTS(
  SELECT FROM refs r CROSS JOIN pg_roles u
  WHERE NOT u.rolsuper AND u.oid<>r.owner_oid
   AND (left(u.rolname,7)='strata_' OR u.rolname IN ('anon','authenticated','service_role')
     OR pg_has_role(u.oid,'strata_api_runtime','MEMBER')
     OR (u.rolbypassrls AND pg_has_role(u.oid,'pg_write_all_data','USAGE')))
   AND (has_table_privilege(u.oid,r.tab,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
     OR (u.oid<>35527::oid AND has_any_column_privilege(u.oid,r.tab,'SELECT,INSERT,UPDATE,REFERENCES'))))
 -- PG17.12 reviewed DDL, pg_get_expr(..., false) and pg_catalog search path.
 AND (SELECT count(*) FROM pg_policy p JOIN refs r ON p.polrelid=r.tab)=5
 AND (SELECT count(*) FROM refs r JOIN pg_policy p ON p.polrelid=r.tab CROSS JOIN worker w
     WHERE p.polname=r.policy AND p.polpermissive AND p.polroles=ARRAY[w.oid]
       AND ((r.op='INSERT' AND p.polcmd='a' AND p.polqual IS NULL AND p.polwithcheck IS NOT NULL)
         OR (r.op='SELECT' AND p.polcmd='r' AND p.polqual IS NOT NULL AND p.polwithcheck IS NULL))
       AND encode(sha256(convert_to(pg_get_expr(coalesce(p.polqual,p.polwithcheck),p.polrelid,false),
                         'UTF8')),'hex')=r.expr_hash)=5
) IS TRUE AS signed_input_guards_ok;
