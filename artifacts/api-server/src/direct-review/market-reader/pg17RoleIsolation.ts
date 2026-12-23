// Catalog checks only. No role, grant, policy, or function is created here.
// PostgreSQL 17 records an ADMIN edge to the non-superuser role creator.
// Match the complete set on this platform, never an individual exception
// chosen by a caller. No edge may confer SET or USAGE. A standalone cluster
// still requires zero links. Mixed or partial provisioning is refused.
const reader = [
  'strata_private_market_reader_runtime_v1',
  'strata_reader_probe_gate_definer_v1',
  'strata_reader_enroll_gate_definer_v1',
  'strata_reader_reconcile_definer_v1',
  'strata_reader_post_gate_definer_v1',
] as const;

function profile(names: readonly string[]) {
  // These values are compile-time literals, never request or environment data.
  const targets = names.map(name => "('" + name + "'::name)").join(',');
  return `(WITH requested_role(n) AS (VALUES ${targets}),
    target AS (
      SELECT r.oid FROM pg_catalog.pg_roles r JOIN requested_role ON n=r.rolname
    ), edges AS (
      SELECT m.* FROM pg_catalog.pg_auth_members m
      WHERE m.member IN (SELECT oid FROM target) OR m.roleid IN (SELECT oid FROM target)
    ), platform AS (
      SELECT creator.oid AS admin_oid, bootstrap.oid AS grantor_oid
        FROM pg_catalog.pg_roles creator CROSS JOIN pg_catalog.pg_roles bootstrap
       WHERE current_setting('server_version_num')::int/10000=17
         AND creator.rolname='postgres'
         AND creator.rolcreaterole AND NOT creator.rolsuper
         AND bootstrap.oid=10 AND bootstrap.rolname='supabase_admin' AND bootstrap.rolsuper
    )
    SELECT (SELECT count(*) FROM target)=${names.length} AND (
      NOT EXISTS(SELECT FROM edges)
      OR EXISTS (
        SELECT FROM platform p
        WHERE NOT EXISTS(SELECT FROM edges e WHERE e.member IN (SELECT oid FROM target))
          AND (SELECT count(*)=${names.length} AND count(DISTINCT e.roleid)=${names.length}
            AND bool_and(e.member=p.admin_oid AND e.grantor=p.grantor_oid AND e.admin_option
              AND NOT e.inherit_option AND NOT e.set_option) FROM edges e)
          AND NOT EXISTS(SELECT FROM target t WHERE pg_catalog.pg_has_role(p.admin_oid,t.oid,'SET')
            OR pg_catalog.pg_has_role(p.admin_oid,t.oid,'USAGE'))
      )
    ))`;
}

export const isolatedReaderRoles = profile(reader);
export const isolatedHostRoles = profile([...reader, 'strata_reader_host_definer_v1']);
export const isolatedFlexRoles = profile(['strata_direct_flex_run_service','strata_champion_flex_run_issuer']);
