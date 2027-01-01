import type { PoolClient } from "pg";
// Independently approved digests come from the trusted build, never the peer or a
// database self-report. This entry point is intentionally absent from live startup.
const body = "9ddd2489614b49ca993c23abfd50f89cb177caf39ef8fa8b57b82ff946a82f91";
const catalogSQL = `WITH principals AS (
  SELECT r.oid,r.rolname FROM pg_catalog.pg_roles r
  WHERE r.rolname IN ('strata_direction_probe','strata_direction_snapshot')
    AND r.rolcanlogin=(r.rolname='strata_direction_probe') AND r.rolconfig IS NULL
    AND r.rolconnlimit=CASE WHEN r.rolname='strata_direction_probe' THEN 2 ELSE -1 END
    AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolinherit OR r.rolbypassrls OR r.rolreplication)
), expected(rel,cols) AS (VALUES
    ('private.strata_champion_direction_choice'::regclass,ARRAY['execution_account_id','owner_user_id','mode','direction_revision','review_id','evidence_digest','execution_authority','confirmed_at']::text[]),
    ('private.strata_maintenance_flat_v1'::regclass,ARRAY['account_id']::text[]),
    ('private.strata_owner_arm_attempt'::regclass,ARRAY['execution_account_id','control_epoch','state']::text[]),
    ('private.strata_champion_direction_review'::regclass,ARRAY['scoped_review','expires_at','created_at','session_digest','execution_account_id','owner_user_id','mode','direction_revision','review_id']::text[]),
    ('public.v13_production_account'::regclass,ARRAY['owner_user_id','id','owner_control_epoch','key_fingerprint','subaccount','exchange_index','commissioned','blocked_reason','policy_id','execution_enabled','kill_switch','cash_precision_verified','reserved_micros','cash_micros','owner_held_policy','kalshi_connection_id']::text[]),
    ('private.kalshi_account_worker_lease'::regclass,ARRAY['state','arm_requested','account_kill','execution_account_id','owner_user_id','credential_fingerprint']::text[]),
    ('public.v13_live_money_policy'::regclass,ARRAY['id','policy_hash','execution_account_id','state','approved_by','created_by','strategy_parameter_set_id','strategy_parameter_hash','entry_limit_source','max_open_positions','require_full_depth','entry_time_in_force','max_quote_age_ms','max_fee_evidence_age_ms','max_entry_stake_cents','max_entry_all_in_cents','capital_limit_cents','max_daily_loss_cents','max_total_loss_cents','approved_at','supersedes_policy_id','fee_policy_version','fee_formula_version','fee_source_url']::text[]),
    ('public.strata_configured_stake'::regclass,ARRAY['revision','configured_stake_cents','execution_account_id','risk_preset_id','risk_preset_revision','risk_capital_cents']::text[]),
    ('private.strata_class_review_v2'::regclass,ARRAY['release_sha','decision','owner_id','account_id','policy_id','policy_hash','confirmed_at','predecessor','evidence']::text[]),
    ('private.strata_current_class_v2'::regclass,ARRAY['decision','policy_id']::text[]),
    ('private.strata_direct_review_custody_v1'::regclass,ARRAY['id','owner_user_id','account_id','service_binding','configured_at','revoked_at','valid_until','execution_fingerprint','verification_fingerprint','financial_account_id','provider_connection_id']::text[]),
    ('private.strata_direct_rounding_authority'::regclass,ARRAY['account_id','state','revoked_at','run_binding','owner_user_id','scope_generation','review_record_digest']::text[]),
    ('private.strata_owner_bot_selection'::regclass,ARRAY['execution_account_id','owner_user_id','bot_id','policy_hash','release_sha','bot_fingerprint','revision']::text[]),
    ('private.strata_runtime_auth_user_v1'::regclass,ARRAY['id','email_confirmed_at','banned_until']::text[]),
    ('private.kalshi_connection_credentials'::regclass,ARRAY['owner_user_id','financial_account_id','provider_connection_id','key_fingerprint','role','verified_at','revoked_at','verification_reason']::text[])
), actual AS (
 SELECT c.oid AS rel,a.attname::text AS col
 FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname IN ('private','public','auth') AND c.relkind IN ('r','p','v','f','m')
   AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege('strata_direction_snapshot',c.oid,a.attnum,'SELECT')
), expected_columns AS (SELECT rel,unnest(cols) col FROM expected)
SELECT session_user='strata_direction_probe' AND current_user=session_user
 AND current_setting('role')='none' AND current_database()='postgres'
 AND current_setting('server_version_num')::int/10000=17 AND NOT pg_is_in_recovery()
 AND current_setting('row_security')='on' AND current_setting('transaction_read_only')='on'
 AND current_setting('transaction_isolation')='read committed' AND current_setting('session_replication_role')='origin'
 AND current_setting('search_path')='pg_catalog' AND (SELECT count(*)=2 FROM principals)
 AND EXISTS(SELECT FROM pg_roles WHERE rolname='postgres' AND rolcreaterole AND NOT rolsuper)
 AND EXISTS(SELECT FROM pg_roles WHERE rolname='supabase_admin' AND rolsuper AND oid=10)
 AND NOT EXISTS(SELECT FROM pg_db_role_setting WHERE setrole IN (SELECT oid FROM principals))
 AND (SELECT count(*)=2 AND bool_and((SELECT count(*)=1 AND bool_and(m.member='postgres'::regrole AND m.roleid=r.oid AND m.grantor=10
       AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option)
     FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)
   AND NOT pg_has_role('postgres'::regrole,r.oid,'SET,USAGE')) FROM principals r)
 AND NOT EXISTS((TABLE actual EXCEPT TABLE expected_columns) UNION ALL (TABLE expected_columns EXCEPT TABLE actual))
 AND NOT EXISTS(SELECT FROM principals p JOIN pg_namespace n ON n.nspname NOT LIKE 'pg_%'
    WHERE n.nspname<>'information_schema' AND (p.oid=n.nspowner OR has_schema_privilege(p.oid,n.oid,'CREATE')))
 AND NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN principals p
   WHERE n.nspname IN ('private','public','auth') AND c.relkind IN ('r','p','v','f','m')
    AND (c.relowner=p.oid OR has_any_column_privilege(p.oid,c.oid,'INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(p.oid,c.oid,'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
      OR (p.rolname='strata_direction_probe' AND has_any_column_privilege(p.oid,c.oid,'SELECT'))))
 AND NOT EXISTS(SELECT FROM pg_proc f JOIN pg_namespace n ON n.oid=f.pronamespace CROSS JOIN principals p
    WHERE n.nspname IN ('private','public','auth') AND f.oid NOT IN ('private.strata_direction_probe_v2(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint)'::regprocedure,'private.strata_direction_probe_v3(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint)'::regprocedure)
      AND (f.proowner=p.oid OR (f.prosecdef AND has_function_privilege(p.oid,f.oid,'EXECUTE'))))
 AND EXISTS(SELECT FROM pg_proc f WHERE f.oid='private.strata_direction_probe_v2(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint)'::regprocedure
    AND f.prosecdef AND f.prokind='f' AND NOT f.proretset AND NOT f.proleakproof AND f.provolatile='s' AND f.prorettype='boolean'::regtype AND f.proisstrict
    AND f.proconfig=ARRAY['search_path=pg_catalog','row_security=on']
    AND f.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
    AND f.proowner='strata_direction_snapshot'::regrole
    AND encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')='1fbcd2f327fd09707345e8d1e056d249ad927390a8c414db96b587b2ed089a73'
    AND has_function_privilege(session_user,f.oid,'EXECUTE')
    AND NOT EXISTS(SELECT FROM aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
        WHERE a.grantee<>f.proowner AND (a.grantee<>session_user::regrole OR a.is_grantable)))
 AND EXISTS(SELECT FROM pg_proc f WHERE f.oid='private.strata_direction_probe_v3(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint)'::regprocedure
    AND f.prosecdef AND f.prokind='f' AND NOT f.proretset AND NOT f.proleakproof AND f.provolatile='s' AND f.prorettype='boolean'::regtype AND f.proisstrict
    AND f.proconfig=ARRAY['search_path=pg_catalog','row_security=on']
    AND f.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
    AND f.proowner='strata_direction_snapshot'::regrole
    AND encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')=$1
    AND has_function_privilege(session_user,f.oid,'EXECUTE')
    AND NOT EXISTS(SELECT FROM aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
        WHERE a.grantee<>f.proowner AND (a.grantee<>session_user::regrole OR a.is_grantable)))
 AND (SELECT count(*)=3 FROM pg_class c WHERE c.oid IN
    ('private.strata_current_class_v2'::regclass,'private.strata_runtime_auth_user_v1'::regclass,
     'private.strata_maintenance_flat_v1'::regclass) AND c.relkind='v'
     AND c.reloptions @> ARRAY['security_barrier=true'] AND NOT coalesce('security_invoker=true'=ANY(c.reloptions),false)
     AND encode(sha256(convert_to(pg_get_viewdef(c.oid,false),'UTF8')),'hex')=$2::jsonb->>c.relname::text) AS ok`;

// SHA-256 of PG17 pg_get_viewdef(oid,false), search_path=pg_catalog.
// Sources: champion-v2-install.sql, owner-maintenance.sql and the runtime
// least-privilege migration. Never derive the expected values from the target.
export const directionPins = Object.freeze({ body, views: Object.freeze({
  "strata_current_class_v2": "283f821890d90cebd15302c33a40c7c1623b1908626fc4c660aca2c83b5b93b6",
  "strata_maintenance_flat_v1": "ac34b917e2785e174f548591e43577253c18b9f0755750509011adfe1d4a90d1",
  "strata_runtime_auth_user_v1": "cc5cbfd9d37adc2f89d3f771538b4daf15d930aa4942573151020f3f45840292"
}) });

export async function verifyDirectionCatalog(connection: PoolClient) {
  const result = await connection.query(catalogSQL, [body, JSON.stringify(directionPins.views)]);
  if (result.rowCount !== 1 || result.rows[0]?.ok !== true) throw Error("snapshot_profile_refused");
}
