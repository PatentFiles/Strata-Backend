// Restricted SAVE and review use separate connections. Neither connection
// may choose its own role, function or exception list. Both statements call
// this predicate inside the original transaction before and after the action.
// This is not a grant, a service endpoint or an execution permission.
const managedCreator = `EXISTS(
  SELECT FROM pg_catalog.pg_roles creator
  JOIN pg_catalog.pg_roles bootstrap ON bootstrap.oid=10
    AND bootstrap.rolname='supabase_admin' AND bootstrap.rolsuper
  WHERE creator.rolname='postgres' AND creator.rolcreaterole AND NOT creator.rolsuper
   AND current_setting('server_version_num')::int/10000=17
   AND NOT pg_has_role(creator.oid,u.oid,'SET') AND NOT pg_has_role(creator.oid,w.oid,'SET')
   AND NOT pg_has_role(creator.oid,u.oid,'USAGE') AND NOT pg_has_role(creator.oid,w.oid,'USAGE')
   AND NOT EXISTS(SELECT FROM pg_catalog.pg_auth_members m WHERE m.member IN (u.oid,w.oid))
   AND (SELECT count(*)=2 AND count(DISTINCT m.roleid)=2 AND bool_and(
     m.member=creator.oid AND m.grantor=bootstrap.oid AND m.admin_option
     AND NOT m.inherit_option AND NOT m.set_option)
     FROM pg_catalog.pg_auth_members m WHERE m.roleid IN (u.oid,w.oid))
   AND NOT has_database_privilege(u.oid,current_database(),'CREATE')
   AND NOT has_database_privilege(w.oid,current_database(),'CREATE')
   AND NOT EXISTS(SELECT FROM pg_catalog.pg_class t JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
     WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
     AND t.relkind IN ('r','p','v','f') AND (has_table_privilege(u.oid,t.oid,'TRIGGER')
       OR has_table_privilege(w.oid,t.oid,'TRIGGER'))))`;

// The only extra PUBLIC functions in the managed schema are these two
// pre-existing invoker trigger bodies. A name, a digest, or trigger return
// type alone is insufficient. Reject grant options and every other routine.
const immutableTrigger = `(
  n.nspname='public' AND t.proowner=to_regrole('postgres')
  AND t.prokind='f' AND NOT t.prosecdef AND NOT t.proleakproof AND NOT t.proretset
  AND t.pronargs=0 AND t.prorettype='pg_catalog.trigger'::regtype
  AND t.prolang=(SELECT oid FROM pg_catalog.pg_language WHERE lanname='plpgsql')
  AND t.proconfig=ARRAY['search_path=pg_catalog']
  AND EXISTS(SELECT FROM aclexplode(coalesce(t.proacl,acldefault('f',t.proowner))) a
      WHERE a.grantee=0 AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
  AND NOT EXISTS(SELECT FROM aclexplode(coalesce(t.proacl,acldefault('f',t.proowner))) a
      WHERE a.grantee IN (u.oid,w.oid) OR (a.grantee<>t.proowner AND a.is_grantable))
  AND (t.oid,encode(sha256(convert_to(t.prosrc,'UTF8')),'hex')) IN (
    (to_regprocedure('public.strata_direct_source_immutable()'),'5f9ea29c40b86a5cb7404282c676fb13ad9fa7135b988fec263609fa23c205f1'),
    (to_regprocedure('public.strata_intent_source_immutable()'),'3f00e02b901ae360d1364886ea8cbf91d69eb235aaa171bcf54c21c7900969e1'))
)`;

export function savedTermsIsolation(port: 'capture'|'review') {
  // Each outer query binds u=login, w=NOLOGIN writer, and one exact gate.
  const gate = port==='capture' ? 'p.oid' : 'f.oid';
  return `(WITH other AS (
      SELECT (${immutableTrigger} AND t.proowner NOT IN (u.oid,w.oid)) AS immutable
      FROM pg_catalog.pg_proc t JOIN pg_catalog.pg_namespace n ON n.oid=t.pronamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND t.oid<>${gate}
      AND (t.proowner IN (u.oid,w.oid) OR (has_schema_privilege(u.oid,n.oid,'USAGE')
        AND has_function_privilege(u.oid,t.oid,'EXECUTE')))
    )
    SELECT CASE WHEN NOT EXISTS(SELECT FROM pg_catalog.pg_auth_members
      WHERE member IN (u.oid,w.oid) OR roleid IN (u.oid,w.oid))
      THEN NOT EXISTS (SELECT FROM other)
      ELSE (${managedCreator}) AND (SELECT count(*)=2 FROM other)
        AND NOT EXISTS (SELECT FROM other WHERE immutable IS DISTINCT FROM true)
    END)`;
}
