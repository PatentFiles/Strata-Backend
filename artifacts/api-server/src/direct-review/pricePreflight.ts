import {heldColumns,heldGate,checkHeldGatePair} from "./heldGatePreflight";
import type {PoolClient} from "pg";

export const priceGate="private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb)";
const permissions=[
  ["private.strata_durable_owner_fee_model","model_id,owner_user_id,execution_account_id,release_commit_sha,approved_policy_hash,source_capture_id,official_source_digest,policy_version,formula_version,effective_date,confirmation,genuine_source_verified,source_kind,historical_baseline_id,approved_at","","model_id,owner_user_id,execution_account_id,release_commit_sha,approved_policy_hash,source_capture_id,official_source_digest,policy_version,formula_version,effective_date,confirmation,genuine_source_verified,source_kind,historical_baseline_id"],
  ["private.strata_durable_owner_fee_state","model_id,known_publication_change,entry_revoked,monitor_state","entry_revoked","model_id"],
  ["private.strata_durable_historical_baseline","baseline_id,source_kind,content_sha256,original_bytes,effective_date,formula_version","",""],
  ["private.strata_railway_official_fee_capture_v5","execution_account_id,content_sha256,captured_at,capture_id","",""],
  ["private.strata_platform_official_fee_capture_v1","content_sha256,captured_at","",""],
  ["private.strata_platform_uploaded_fee_schedule","upload_id,baseline_id,supported_terms_id","",""],
  ["private.strata_platform_fee_withdrawal","upload_id","",""],
  ["private.strata_runtime_auth_user_v1","id,email_confirmed_at,banned_until","id",""],
  ["private.strata_direct_review_custody_v1","*","id",""],
  ["private.kalshi_connection_credentials","id,owner_user_id,financial_account_id,provider_connection_id,key_fingerprint,role,revoked_at,verified_at,verification_reason","id",""],
  ["public.strata_configured_stake","execution_account_id,configured_stake_cents,risk_capital_cents,risk_preset_id,risk_preset_revision","configured_stake_cents",""],
  ["public.v13_production_account","id,owner_user_id,kalshi_connection_id,key_fingerprint,commissioned,subaccount,exchange_index,owner_control_epoch,kill_switch,execution_enabled,blocked_reason,fee_artifact_digest,policy_id,reserved_micros,owner_held_policy","policy_id,owner_held_policy",""],
  ["public.v13_live_money_policy","*","state","id,version,supersedes_policy_id,state,execution_account_id,created_by,strategy_version,strategy_parameter_set_id,strategy_parameter_hash,entry_policy_version,champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_open_positions,max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,require_full_depth,entry_time_in_force,entry_limit_source,policy_hash,approved_by,approved_at"],
  ["private.kalshi_account_worker_lease","execution_account_id,state,arm_requested","",""],
  ["private.strata_owner_arm_attempt","execution_account_id,control_epoch,state","",""],
  ["private.strata_champion_clear_v2","account_id","",""],
  ["public.v13_production_position","account_id,quantity_hundredths,basis_micros","",""],
  ["private.strata_class_review_v2","*","","policy_id,account_id,owner_id,predecessor,previous_hash,policy_hash,release_sha,decision,evidence,confirmed_at"],
  ["private.strata_class_revocation_v2","*","","policy_id,owner_id,decision,evidence"]
] as const;

// A third definer is accepted only with an exact independently restricted
// NOLOGIN writer. The service authenticates the owner but owns no relation.
export async function checkPriceIssuer(c:PoolClient,held=false) {
 if(typeof held!=="boolean")return false;
 const originalGuard=held?'27b621e70399b2881630961edc0a397441c1e8bd9bceb59742b6849224beb39a':'594e25a237d8901b70cf052985899e89bdecb3e2475fe437298b8f9d54fe2c52';
 const successorGuard=held?'aaf959daaede5b07a2142a6c079e3ffdadf074a515de1e278d40eceea0250729':'e626c471992fb168d72c17f0d529b625b5557bc69066655d25d4f124919ad3fc';
 const previous=(await c.query("SELECT current_setting('search_path') AS path")).rows[0].path;
 // The restricted issuer already connects with this exact search path.
 // Set and restore it only when necessary. Always run the ACL checks.
 const changePath=!held||previous!=="pg_catalog";
 if(changePath)await c.query("SET LOCAL search_path=pg_catalog");
 try {
 if(held&&!await checkHeldGatePair(c))return false;
 const {rows}=await c.query(`WITH w AS (
 SELECT oid FROM pg_roles WHERE rolname='strata_champion_policy_writer'
 AND NOT (rolcanlogin OR rolinherit OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
 ), expected AS (
 SELECT c.oid,x.rd,x.upd,x.ins FROM jsonb_to_recordset($1) x(rel text,rd text,upd text,ins text)
 JOIN pg_namespace n ON n.nspname=split_part(x.rel,'.',1)
 JOIN pg_class c ON c.relnamespace=n.oid AND c.relname=split_part(x.rel,'.',2)
 ), gate AS (
 SELECT * FROM pg_proc WHERE oid=to_regprocedure($2) AND prosecdef AND proowner=(SELECT oid FROM w)
 AND prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
 AND proconfig @> ARRAY['search_path=pg_catalog','row_security=on'] AND cardinality(proconfig)=2
 AND (encode(sha256(convert_to(prosrc,'UTF8')),'hex'),
       (SELECT encode(sha256(convert_to(q.prosrc,'UTF8')),'hex') FROM pg_proc q
          WHERE q.oid='private.strata_review_policy_guard()'::regprocedure AND NOT q.prosecdef)) IN
    (('ddf87e5c00dece1eb8d3935c318f6ed64000bfb300418b8a5cd99108405c8ac3','${originalGuard}'),
     ('5452061ee7d6ff89670ca33f5834ea88ef4e5fd2c22a8f86e7408d9d5eec3f35','${successorGuard}'))
 ), receipts AS (
 SELECT oid FROM pg_class WHERE oid IN ('private.strata_class_review_v2'::regclass,
   'private.strata_class_revocation_v2'::regclass) AND relrowsecurity
 ), principals AS (
 SELECT oid,rolname FROM pg_roles WHERE NOT rolsuper AND
   (pg_has_role(oid,'strata_api_runtime','MEMBER') OR rolname IN ('strata_direct_review_service','strata_direct_review_writer'))
   AND NOT (rolname='postgres' AND rolcreaterole AND NOT pg_has_role(oid,'strata_api_runtime','SET')
    AND NOT pg_has_role(oid,'strata_api_runtime','USAGE')
    AND EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles b ON b.oid=m.grantor
     WHERE m.member=pg_roles.oid AND m.roleid='strata_api_runtime'::regrole AND b.oid=10
      AND b.rolname='supabase_admin' AND b.rolsuper AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option))
 )
 SELECT EXISTS(SELECT FROM gate WHERE has_function_privilege(session_user,oid,'EXECUTE'))
 AND NOT EXISTS(SELECT FROM gate g,LATERAL aclexplode(coalesce(g.proacl,acldefault('f',g.proowner))) a
   WHERE a.grantee NOT IN (g.proowner,'strata_direct_review_service'::regrole) OR (a.grantee<>g.proowner AND a.is_grantable))
 AND NOT EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.grantor JOIN pg_roles u ON u.oid=m.member,w
   WHERE m.member=w.oid OR (m.roleid=w.oid AND NOT (
    g.oid=10 AND g.rolname='supabase_admin' AND g.rolsuper AND u.rolname='postgres'
    AND u.rolcreaterole AND NOT u.rolsuper AND m.admin_option AND NOT m.set_option AND NOT m.inherit_option)))
 AND (SELECT count(DISTINCT (t.tgrelid,t.tgfoid,t.tgtype)) FROM pg_trigger t JOIN pg_proc f ON f.oid=t.tgfoid
      WHERE t.tgenabled IN ('O','A') AND NOT t.tgisinternal AND NOT f.prosecdef AND t.tgqual IS NULL AND
       (t.tgrelid,t.tgfoid,t.tgtype,encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')) IN (
        ('private.strata_emergency_exit_reservations'::regclass,'private.strata_emergency_exit_transition_guard()'::regprocedure,31,'f1f066b6455da72d3966a1c52bdffbd93864d06061bfa3b392ca848b59b63781'),
        ('private.strata_economic_settlement_cancel'::regclass,'private.strata_economic_settlement_cancel_guard()'::regprocedure,27,'7515abac0caeb1764b677693f46df3a42ca9ed05140f3a3fd9b40d5f1b6f155d'),
        ('private.strata_economic_settlement_receipt'::regclass,'private.strata_economic_settlement_receipt_guard()'::regprocedure,31,'ae0819db355a53c569338a4d729b97ac4bd7a74036bee802f7d0a543d22437c8'),
        ('private.strata_economic_exit_discharge'::regclass,'private.strata_economic_exit_discharge_guard()'::regprocedure,7,'0fc462d7ec135e0f1d0bc08966530bd3dad7bd3d38c81a4d310e7af3cb3c72a0'),
        ('private.strata_economic_exit_discharge'::regclass,'private.strata_economic_exit_discharge_immutable()'::regprocedure,27,'79eb3a9b5c1a5f8671e6aae71fe9874ac74b93b389d24d60ee30494f252d2096'),
        ('private.strata_economic_exit_discharge_cancel'::regclass,'private.strata_economic_exit_discharge_immutable()'::regprocedure,27,'79eb3a9b5c1a5f8671e6aae71fe9874ac74b93b389d24d60ee30494f252d2096')))=6
 AND EXISTS(SELECT FROM pg_class v WHERE v.oid='private.strata_champion_clear_v2'::regclass
    AND v.relkind='v' AND v.reloptions @> ARRAY['security_barrier=true','security_invoker=false']
    AND encode(sha256(convert_to(pg_get_viewdef(v.oid,false),'UTF8')),'hex')='15f2a36506ea1fab2ed7638507577d64f4d0d06c2b29bccc4fc5bd32efbeb2c3'
    AND v.relowner=(SELECT relowner FROM pg_class WHERE oid='private.strata_class_review_v2'::regclass)
    AND NOT EXISTS(SELECT FROM pg_depend d JOIN pg_rewrite r ON r.oid=d.objid
     JOIN pg_class input ON input.oid=d.refobjid JOIN pg_roles u ON u.oid=v.relowner
     WHERE d.classid='pg_rewrite'::regclass AND d.refclassid='pg_class'::regclass AND r.ev_class=v.oid
      AND input.relkind IN ('r','p') AND input.relrowsecurity AND NOT (u.rolsuper OR u.rolbypassrls)
      AND (input.relowner<>u.oid OR input.relforcerowsecurity))
    AND NOT EXISTS(SELECT FROM principals p WHERE has_any_column_privilege(p.oid,v.oid,'SELECT,INSERT,UPDATE'))
    AND NOT EXISTS(SELECT FROM pg_roles s WHERE s.rolname IN ('anon','authenticated','service_role')
       AND has_any_column_privilege(s.oid,v.oid,'SELECT,INSERT,UPDATE')))
 AND EXISTS(SELECT FROM pg_proc WHERE oid='private.strata_has_economic_exit_discharge(text,text)'::regprocedure
    AND NOT prosecdef AND provolatile='s' AND proconfig @> ARRAY['search_path=pg_catalog, pg_temp'] AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='2b7575922fe4e910c89fbb481db4c39b3f44ee9056fc7bfe5d78ecab1e949acf')
 AND NOT EXISTS(SELECT FROM w,pg_namespace n WHERE n.nspname !~ '^pg_' AND
   (has_schema_privilege(w.oid,n.oid,'CREATE') OR n.nspowner=w.oid OR has_database_privilege(w.oid,current_database(),'CREATE')))
 AND NOT EXISTS(SELECT FROM w,pg_proc f JOIN pg_namespace n ON n.oid=f.pronamespace
   WHERE f.oid<>to_regprocedure($2) ${held?"AND f.oid IS DISTINCT FROM to_regprocedure($3)":""} AND (f.proowner=w.oid OR (f.prosecdef AND n.nspname NOT IN ('pg_catalog','information_schema')
     AND has_schema_privilege(w.oid,n.oid,'USAGE') AND has_function_privilege(w.oid,f.oid,'EXECUTE'))))
 AND (SELECT count(*) FROM receipts)=2
 AND EXISTS(SELECT 1 FROM pg_class v WHERE v.oid='private.strata_current_class_v2'::regclass AND v.relkind='v'
   AND v.reloptions @> ARRAY['security_barrier=true'] AND has_table_privilege('strata_api_runtime',v.oid,'SELECT')
   AND NOT EXISTS (SELECT 1 FROM receipts r JOIN pg_class c ON c.oid=r.oid
     WHERE c.relowner<>v.relowner OR c.relforcerowsecurity))
 AND NOT EXISTS(SELECT FROM principals p,gate g WHERE p.rolname<>session_user AND has_function_privilege(p.oid,g.oid,'EXECUTE'))
 AND NOT EXISTS(SELECT FROM principals p,receipts t WHERE has_any_column_privilege(p.oid,t.oid,'INSERT,UPDATE')
   OR has_table_privilege(p.oid,t.oid,'DELETE,TRUNCATE,TRIGGER') OR
   (p.rolname='strata_api_runtime' AND NOT has_table_privilege(p.oid,t.oid,'SELECT')))
 AND (SELECT count(*) FROM expected)=jsonb_array_length($1)
 AND NOT EXISTS(SELECT FROM w,pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   LEFT JOIN expected e ON e.oid=c.oid WHERE c.relkind IN ('r','p','m','v','f')
   AND n.nspname NOT IN ('information_schema','pg_catalog') AND n.nspname !~ '^pg_' AND
   (c.relowner=w.oid OR has_table_privilege(w.oid,c.oid,'DELETE,TRUNCATE,TRIGGER,REFERENCES') OR
    (e.oid IS NULL AND has_any_column_privilege(w.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AND NOT (
      -- PG17 gives PUBLIC SELECT on two statistics views. The table ACL
      -- reports it even with the schema closed. Never accept a direct
      -- grant, a lookalike view or any path into the extension schema.
      c.relkind='v' AND n.nspname='extensions' AND c.relname IN ('pg_stat_statements','pg_stat_statements_info')
      AND EXISTS(SELECT FROM pg_roles o WHERE o.rolname='postgres' AND o.oid=n.nspowner AND o.oid=c.relowner)
      AND NOT has_schema_privilege(w.oid,n.oid,'USAGE,CREATE')
      AND NOT has_any_column_privilege(w.oid,c.oid,'INSERT,UPDATE,REFERENCES')
      AND EXISTS(SELECT FROM pg_depend d JOIN pg_extension x ON x.oid=d.refobjid
        WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.objsubid=0
          AND d.refclassid='pg_extension'::regclass AND d.refobjsubid=0 AND d.deptype='e'
          AND x.extname='pg_stat_statements' AND x.extnamespace=n.oid AND x.extversion='1.11')
      AND EXISTS(SELECT FROM aclexplode(c.relacl) a WHERE a.grantee=0 AND a.grantor=c.relowner
        AND a.privilege_type='SELECT' AND NOT a.is_grantable)
      AND NOT EXISTS(SELECT FROM aclexplode(c.relacl) a WHERE a.grantee=w.oid OR
        (a.grantee=0 AND (a.privilege_type<>'SELECT' OR a.is_grantable OR a.grantor<>c.relowner)))
      AND NOT EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attacl IS NOT NULL)
    ))))
 AND NOT EXISTS(SELECT FROM w,expected e JOIN pg_attribute a ON a.attrelid=e.oid
   WHERE a.attnum>0 AND NOT a.attisdropped AND
    (has_column_privilege(w.oid,e.oid,a.attnum,'SELECT')<>(e.rd='*' OR a.attname=ANY(string_to_array(e.rd,',')))
    OR has_column_privilege(w.oid,e.oid,a.attnum,'UPDATE')<>(a.attname=ANY(string_to_array(e.upd,',')))
    OR has_column_privilege(w.oid,e.oid,a.attnum,'INSERT')<>(a.attname=ANY(string_to_array(e.ins,',')))))
 AND (SELECT count(*) FROM pg_trigger t JOIN pg_proc f ON t.tgfoid=f.oid JOIN pg_class c ON c.oid=t.tgrelid
   JOIN pg_namespace n ON n.oid=c.relnamespace WHERE t.tgenabled='O' AND NOT f.prosecdef AND
    (f.proname<>'strata_review_policy_guard' OR (f.oid='private.strata_review_policy_guard()'::regprocedure AND t.tgtype=23 AND t.tgqual IS NULL)) AND
    (n.nspname,c.relname,f.proname,encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')) IN
    (('public','v13_production_account','strata_check_owner_held_policy','bbb7c5349ac8827414f19a5c4329415b3bc41b5bf5d4dbbc7413561491511264'),
     ('public','v13_live_money_policy','strata_review_policy_guard','${originalGuard}'),
     ('public','v13_live_money_policy','strata_review_policy_guard','${successorGuard}'),
     ('private','strata_class_review_v2','strata_immutable_class_receipt','3e468b675d2ddb58b45eff20c2f7e681418ee174f4a36a2dd4fc7f9e1b7f3caa'),
     ('private','strata_class_revocation_v2','strata_immutable_class_receipt','3e468b675d2ddb58b45eff20c2f7e681418ee174f4a36a2dd4fc7f9e1b7f3caa')))=5 AS ok`,
 [JSON.stringify(held?heldColumns("policy"):permissions.map(([rel,rd,upd,ins])=>({rel,rd,upd,ins}))),priceGate,...(held?[heldGate]:[])]);
 return rows.length===1&&rows[0]?.ok===true;
 } finally {
   if(changePath)await c.query("SELECT pg_catalog.set_config('search_path',$1,true)",[previous]);
 }
}
