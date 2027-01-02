(EXISTS(SELECT FROM pg_class k JOIN pg_namespace n ON n.oid=k.relnamespace
 JOIN pg_roles w ON w.rolname='strata_champion_policy_writer'
 JOIN pg_attribute att ON att.attrelid=k.oid AND att.attnum=1
 WHERE n.nspname='private' AND k.relname='strata_held_renewal_link_v1' AND k.relkind='r'
   AND k.relpersistence='p' AND k.relowner='postgres'::regrole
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
 WHERE x.polrelid='private.strata_held_cash_request_v1'::regclass AND rel.relrowsecurity
 AND rel.relowner='postgres'::regrole AND NOT x.polpermissive AND x.polcmd='a'
 AND x.polname='held_request_current_link' AND x.polroles=ARRAY['strata_direct_review_writer'::regrole::oid]
 AND x.polqual IS NULL AND encode(sha256(convert_to(pg_get_expr(x.polwithcheck,x.polrelid,false),'UTF8')),'hex')=
     '0ec3de8f2909d485cb72d900908d75eb98c8185b6c2e259f3e403acd9b71b096'))
