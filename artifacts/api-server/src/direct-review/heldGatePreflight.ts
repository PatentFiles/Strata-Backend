// Review-scoped C52/53 gate pair. No default activation, application grants or
// implicit trust based on a function name. The existing issuer, worker and
// monetary preflights are required in addition to this supplemental check.
import type {PoolClient} from "pg";

export const heldGate="private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)";
export const heldRunSource="481a74359c4a67ee9dc27106c8cf75dbc32bf13b5ded860bcc47a774d231236f";
const heldSource="e03636fbe2a8f07344040820f09af2531dd5ef3b14cfddb59c6f7e01a1b09d9d";
const linkedSource="40781bd2e5ce040afa8ca2c8ba29ea99e0182977b357db823264201106addeef";
const linkedColumn=["private.strata_held_renewal_link_v1","digest","","",false] as const;
const linkedAcl=`(EXISTS(SELECT FROM pg_class k JOIN pg_namespace n ON n.oid=k.relnamespace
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
     '0ec3de8f2909d485cb72d900908d75eb98c8185b6c2e259f3e403acd9b71b096'))`;
const linkSelected=()=>process.env.STRATA_DIRECT_HELD_LINK_SHA!==undefined;
const controlled="private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)";

// [relation, read, update, insert, lock only]. Wildcards preserve the reviewed
// predecessor profile. Every new column is explicit and both roles remain separate.
const directColumns = [
  ["private.strata_held_cash_request_v1","nonce,custody,subject,account,issuer_sha,issuer_source,fingerprint,session_digest,phase,prior_revision,prior_digest,request_ms,deadline_ms","","nonce,custody,subject,account,issuer_sha,issuer_source,fingerprint,session_digest,phase,prior_revision,prior_digest,request_ms,deadline_ms",false],
  ["private.strata_held_cash_reply_v1","nonce,prior_revision,account_revision,observed_ms,cash_digest,cash_micros","","",false],
  ["private.strata_runtime_auth_user_v1","id,email_confirmed_at,banned_until","id","",true],
  ["public.v13_production_account","blocked_reason,commissioned,exchange_index,execution_enabled,fee_artifact_digest,id,kalshi_connection_id,key_fingerprint,kill_switch,owner_control_epoch,owner_held_policy,owner_user_id,policy_id,subaccount","id","",true],
  ["private.kalshi_connection_credentials","financial_account_id,id,key_fingerprint,owner_user_id,provider_connection_id,revoked_at,role,verification_reason,verified_at","id","",true],
  ["private.strata_direct_review_custody_v1","*","id","",true],
  ["private.strata_direct_rounding_authority","*","revoked_at,state","account_id,documentation_policy_digest,execution_fingerprint,expires_at,issued_at,owner_user_id,review_provenance,review_record_digest,reviewed_by_user_id,revoked_at,run_binding,scope_generation,state,verification_fingerprint",false],
  ["private.strata_direct_rounding_review_audit","","","*",false],
  ["private.strata_owner_arm_attempt","control_epoch,created_at,execution_account_id,expires_at,final_fee_digest,final_key_fingerprint,final_policy_hash,final_stake_cents,owner_user_id,release_commit_sha,request_id,state","request_id","",true],
  ["public.strata_configured_stake","configured_stake_cents,execution_account_id,revision,risk_capital_cents,risk_preset_id,risk_preset_revision","execution_account_id","",true],
  ["public.v13_live_money_policy","approved_at,approved_by,capital_limit_cents,champion_selected_by,created_by,entry_limit_source,entry_policy_version,entry_time_in_force,execution_account_id,fee_formula_version,fee_policy_version,fee_source_url,id,max_daily_loss_cents,max_entry_all_in_cents,max_entry_stake_cents,max_fee_evidence_age_ms,max_open_positions,max_quote_age_ms,max_total_loss_cents,policy_hash,require_full_depth,state,strategy_parameter_hash,strategy_parameter_set_id,strategy_version,supersedes_policy_id,version","id","",true],
  ["private.strata_class_review_v2","account_id,confirmed_at,decision,evidence,owner_id,policy_hash,policy_id,predecessor,previous_hash,release_sha","","",false],
  ["private.strata_current_class_v2","decision,policy_id","","",false],
] as const;
const policyColumns = [
  ["private.strata_durable_owner_fee_model","model_id,owner_user_id,execution_account_id,release_commit_sha,approved_policy_hash,source_capture_id,official_source_digest,policy_version,formula_version,effective_date,confirmation,genuine_source_verified,source_kind,historical_baseline_id,approved_at","","model_id,owner_user_id,execution_account_id,release_commit_sha,approved_policy_hash,source_capture_id,official_source_digest,policy_version,formula_version,effective_date,confirmation,genuine_source_verified,source_kind,historical_baseline_id",false],
  ["private.strata_durable_owner_fee_state","model_id,known_publication_change,entry_revoked,monitor_state","entry_revoked","model_id",false],
  ["private.strata_durable_historical_baseline","baseline_id,source_kind,content_sha256,original_bytes,effective_date,formula_version","","",false],
  ["private.strata_railway_official_fee_capture_v5","execution_account_id,content_sha256,captured_at,capture_id","","",false],
  ["private.strata_platform_official_fee_capture_v1","content_sha256,captured_at","","",false],
  ["private.strata_platform_uploaded_fee_schedule","upload_id,baseline_id,supported_terms_id","","",false],
  ["private.strata_platform_fee_withdrawal","upload_id","","",false],
  ["private.strata_runtime_auth_user_v1","id,email_confirmed_at,banned_until","id","",true],
  ["private.strata_direct_review_custody_v1","*","id","",true],
  ["private.kalshi_connection_credentials","id,owner_user_id,financial_account_id,provider_connection_id,key_fingerprint,role,revoked_at,verified_at,verification_reason","id","",true],
  ["public.strata_configured_stake","configured_stake_cents,execution_account_id,id,revision,risk_capital_cents,risk_preset_id,risk_preset_revision","configured_stake_cents,revision,risk_capital_cents,risk_preset_id,risk_preset_revision,updated_at","",false],
  ["public.v13_production_account","blocked_reason,cash_micros,cash_precision_verified,commissioned,commissioning_digest,evidence_digest,exchange_index,execution_enabled,fee_artifact_digest,id,kalshi_connection_id,key_fingerprint,kill_switch,minimum_exit_micros,owner_control_epoch,owner_held_policy,owner_user_id,policy_id,reconciled_at,reserved_micros,revision,subaccount","commissioning_digest,owner_held_policy,policy_id,revision","",false],
  ["public.v13_live_money_policy","*","state","id,version,supersedes_policy_id,state,execution_account_id,created_by,strategy_version,strategy_parameter_set_id,strategy_parameter_hash,entry_policy_version,champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_open_positions,max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,require_full_depth,entry_time_in_force,entry_limit_source,policy_hash,approved_by,approved_at",false],
  ["private.kalshi_account_worker_lease","account_kill,arm_requested,credential_fingerprint,execution_account_id,fencing_token,financial_account_id,owner_user_id,provider_connection_id,state","execution_account_id","",true],
  ["private.strata_owner_arm_attempt","execution_account_id,control_epoch,state","","",false],
  ["private.strata_champion_clear_v2","account_id","","",false],
  ["public.v13_production_position","account_id,quantity_hundredths,basis_micros","","",false],
  ["private.strata_class_review_v2","*","","policy_id,account_id,owner_id,predecessor,previous_hash,policy_hash,release_sha,decision,evidence,confirmed_at",false],
  ["private.strata_class_revocation_v2","*","","policy_id,owner_id,decision,evidence",false],
  ["private.strata_direct_rounding_authority","account_id,revoked_at,run_binding,state","","",false],
  ["private.kalshi_owner_topups","execution_account_id,state","","",false],
  ["private.kalshi_owner_shard_allocations","execution_account_id,state","","",false],
  ["private.kalshi_owner_pilot_transfers","execution_account_id,state","","",false],
  ["private.strata_manual_profit_withdrawals","execution_account_id,state","","",false],
  ["private.strata_auto_withdrawal_maintenance","execution_account_id,state","","",false],
  ["private.strata_owner_sha_approvals","execution_account_id,owner_user_id,revoked_at","revoked_at","",false],
  ["public.v13_production_observation","account_id,kind","","account_id,digest,id,kind,observed_at,payload",false],
] as const;
export function heldColumns(role:"run"|"policy"){
  return (role==="run"?directColumns:linkSelected()?[...policyColumns,linkedColumn]:policyColumns).map(([rel,rd,upd,ins,lock])=>({
    rel,relation:rel,rd,upd,ins,lock_only:lock,
    writer:role==="run"?"strata_direct_review_writer":"strata_champion_policy_writer"
  }));
}

export function heldReleaseSelected(){
  const sha=process.env.RAILWAY_GIT_COMMIT_SHA;
  return !!sha&&/^[0-9a-f]{40}$/.test(sha)&&process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA===sha&&
    process.env.STRATA_DIRECT_OWNER_RUN_SHA===sha;
}

// Called by checkPriceIssuer inside its existing pg_catalog search path.
// All function names, signatures, roles and hashes are build constants.
// Do not accept an overload, an inherited grant or a second definer owner.
export async function checkHeldGatePair(c:PoolClient){
  if(!heldReleaseSelected())return false;
  const linked=linkSelected();
  if(linked&&(process.env.STRATA_DIRECT_HELD_LINK_SHA!==process.env.RAILWAY_GIT_COMMIT_SHA||
      process.env.STRATA_DIRECT_HELD_CASH_SHA!==process.env.RAILWAY_GIT_COMMIT_SHA))return false;
  const {rows}=await c.query(`WITH expected(signature,writer,source,arguments) AS (VALUES
    ('private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb)','strata_direct_review_writer','7147cc7aad17402eb5c772a1457f60c69d95a5e085098188ef5a1cbd8dd1c059',ARRAY['p_custody','p_binding','p_subject','p_account','p_input']),
    ($1::text,'strata_champion_policy_writer',$2::text,ARRAY['p_custody','p_binding','p_subject','p_account','p_input']),
    ($3::text,'strata_direct_review_writer',$4::text,ARRAY['p_custody','p_binding','p_subject','p_account','p_decision'])
  ), roles AS (
   SELECT * FROM pg_roles WHERE rolname IN ('strata_direct_review_service','strata_direct_review_writer','strata_champion_policy_writer')
     AND rolcanlogin=(rolname='strata_direct_review_service')
     AND NOT(rolinherit OR rolsuper OR rolbypassrls OR rolreplication OR rolcreaterole OR rolcreatedb)
  ), gates AS (
   SELECT p.oid FROM expected e JOIN pg_proc p ON p.oid=to_regprocedure(e.signature)
   JOIN roles w ON w.oid=p.proowner AND w.rolname=e.writer
   JOIN pg_language l ON l.oid=p.prolang AND l.lanname='plpgsql'
   JOIN roles s ON s.rolname='strata_direct_review_service'
   WHERE p.prokind='f' AND NOT p.proretset AND NOT p.proisstrict AND NOT p.proleakproof
    AND p.prorettype='jsonb'::regtype AND p.proargnames=e.arguments AND p.proargmodes IS NULL
    AND p.pronargdefaults=0 AND p.provariadic=0 AND p.provolatile='v' AND p.proparallel='u'
    AND p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog','row_security=on']
    AND cardinality(p.proconfig)=2 AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=e.source
    AND NOT EXISTS(SELECT FROM pg_proc other WHERE other.oid<>p.oid AND other.proname=p.proname
                   AND other.pronamespace=p.pronamespace)
    AND has_function_privilege(s.oid,p.oid,'EXECUTE')
    AND NOT has_function_privilege(s.oid,p.oid,'EXECUTE WITH GRANT OPTION')
    AND EXISTS(SELECT FROM aclexplode(p.proacl) a WHERE a.grantee=s.oid AND a.grantor=p.proowner
      AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
    AND NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE a.grantee NOT IN (w.oid,s.oid) OR a.privilege_type<>'EXECUTE' OR
        (a.grantee<>w.oid AND (a.is_grantable OR a.grantor<>w.oid)))
    AND NOT EXISTS(SELECT FROM pg_roles bad WHERE NOT bad.rolsuper AND bad.oid NOT IN (w.oid,s.oid)
        AND has_function_privilege(bad.oid,p.oid,'EXECUTE'))
  ), expected_columns AS (
   SELECT x.*,r.oid AS principal,t.oid AS relid,t.relkind,t.relrowsecurity,t.relnamespace,t.relowner
    FROM jsonb_to_recordset($5::jsonb) x(rel text,rd text,upd text,ins text,writer text,lock_only boolean)
    JOIN roles r ON r.rolname=x.writer
    JOIN pg_namespace n ON n.nspname=split_part(x.rel,'.',1)
    JOIN pg_class t ON t.relnamespace=n.oid AND t.relname=split_part(x.rel,'.',2)
  )
  SELECT session_user='strata_direct_review_service' AND current_user=session_user
   AND current_setting('row_security')='on' AND current_setting('role')='none'
   AND current_setting('session_replication_role')='origin' AND NOT pg_is_in_recovery()
   AND current_setting('server_version_num')::int/10000=17
   AND (SELECT count(*) FROM roles)=3 AND (SELECT count(DISTINCT oid) FROM gates)=3
   AND (SELECT count(*) FROM expected_columns)=${linked?41:40}
   AND ${linked?linkedAcl:"to_regclass('private.strata_held_renewal_link_v1') IS NULL"}
   AND EXISTS(SELECT FROM pg_constraint k JOIN pg_class r ON k.conrelid=r.oid
    JOIN pg_namespace ns ON ns.oid=r.relnamespace
    WHERE ns.nspname='public' AND r.relname='v13_live_money_policy'
      AND k.conname='v13_live_money_policy_entry_mode_check' AND k.convalidated AND k.contype='c'
      AND encode(sha256(convert_to(pg_get_constraintdef(k.oid,false),'UTF8')),'hex')=
        '80681cfa190eb9dddd95b10e4cc9b95064920ce1187fc56ff1046a8882c9c01e')
   AND (SELECT count(*)=4 FROM (VALUES
    ('private.strata_class_intent_guard()'::regprocedure,'d59c127cd2eb00bbb5fd1d5e3c27957cb81455ba202ddb8e0a4d058f94a51a3d'),
    ('private.strata_class_refusal_scope(text,text,jsonb,jsonb)'::regprocedure,'6538f918a5dc1d8e5d773f71ce0bf062a09da8f84c43385c68ac8a976eeebce6'),
    ('private.strata_native_zero_registered()'::regprocedure,'939a63fe1837dc8d471abf4a60db37f010babb10ee4ca18100c4792ce2397275'),
    ('private.strata_native_zero_source_guard()'::regprocedure,'835c4d7cda2ff25f83708369f40cf030a9170996c8ee1b71d802729464a42cf5')
    ) pin(id,digest) JOIN pg_proc f ON f.oid=pin.id
    WHERE NOT f.prosecdef AND f.proconfig=ARRAY['search_path=pg_catalog']
     AND encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')=pin.digest)
   AND NOT EXISTS (SELECT FROM expected_columns e WHERE
      e.relowner=e.principal OR NOT has_schema_privilege(e.principal,e.relnamespace,'USAGE')
      OR CASE WHEN e.rel IN ('private.strata_runtime_auth_user_v1','private.strata_champion_clear_v2','private.strata_current_class_v2')
           THEN e.relkind<>'v' ELSE e.relkind<>'r' OR NOT e.relrowsecurity END
      OR has_table_privilege(e.principal,e.relid,'DELETE,TRUNCATE,TRIGGER,REFERENCES,MAINTAIN')
      OR EXISTS(SELECT FROM unnest(string_to_array(e.rd,',')||string_to_array(e.upd,',')||string_to_array(e.ins,',')) col(name)
         WHERE col.name<>'*' AND NOT EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=e.relid AND
          a.attnum>0 AND NOT a.attisdropped AND a.attname=col.name))
      OR EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=e.relid AND a.attnum>0 AND NOT a.attisdropped
        AND has_column_privilege(e.principal,e.relid,a.attnum,
          'SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,UPDATE WITH GRANT OPTION,REFERENCES'))
      OR (e.lock_only AND e.relkind='r' AND NOT EXISTS(SELECT FROM pg_policy z
        WHERE z.polrelid=e.relid AND z.polcmd='w' AND NOT z.polpermissive AND e.principal=ANY(z.polroles)
         AND pg_get_expr(z.polwithcheck,z.polrelid)='false'))
      OR (NOT e.lock_only AND e.upd<>'' AND EXISTS(SELECT FROM pg_policy z
        WHERE z.polrelid=e.relid AND z.polcmd IN ('w','*') AND NOT z.polpermissive
         AND (e.principal=ANY(z.polroles) OR 0::oid=ANY(z.polroles)) AND pg_get_expr(z.polwithcheck,z.polrelid)='false')))
   AS paired`,[heldGate,linked?linkedSource:heldSource,controlled,heldRunSource,JSON.stringify([...heldColumns("run"),...heldColumns("policy")])]);
  return rows.length===1&&rows[0]?.paired===true;
}
