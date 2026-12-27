import {heldColumns,heldGate,heldRunSource,heldReleaseSelected} from "./heldGatePreflight";
import type {PoolClient} from "pg";
import {policyDigest,retainedDiagnostic} from "../lib/strata/directRoundingReviewEvidence";
import {priceGate,checkPriceIssuer} from "./pricePreflight";
import {login,writer} from "./config";

// Effective privileges include PUBLIC and inherited privileges. Lock columns
// mirror the existing restricted-runtime pattern. These checks confer none.
const permissions = [
  ["private.strata_runtime_auth_user_v1", "id,email_confirmed_at,banned_until","id",""],
  ["public.v13_production_account","id,owner_user_id,kalshi_connection_id,key_fingerprint,commissioned,subaccount,exchange_index","id",""],
  ["private.kalshi_connection_credentials","financial_account_id,provider_connection_id,owner_user_id,role,key_fingerprint,verified_at,verification_reason,revoked_at","id",""],
  ["private.strata_direct_review_custody_v1","*","id",""],
  ["private.strata_direct_rounding_authority","*","state,revoked_at","account_id,owner_user_id,scope_generation,documentation_policy_digest,execution_fingerprint,verification_fingerprint,state,review_record_digest,reviewed_by_user_id,issued_at,expires_at,review_provenance,revoked_at"],
  ["private.strata_direct_rounding_review_audit","","","*"],
] as const;

const runGate = "private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)";
const runPermissions = permissions.map(([relation,rd,upd,ins])=>({
  relation,upd,rd:relation==="public.v13_production_account"
    ? rd+",owner_control_epoch,kill_switch,execution_enabled,blocked_reason,fee_artifact_digest,policy_id"
    : relation==="private.kalshi_connection_credentials"?rd+",id":rd,
  ins:relation==="private.strata_direct_rounding_authority"?ins+",run_binding":ins,
}));
const armPermission={relation:"private.strata_owner_arm_attempt",
  rd:"request_id,owner_user_id,execution_account_id,control_epoch,release_commit_sha,state,final_key_fingerprint,final_policy_hash,final_fee_digest,final_stake_cents,expires_at",
  upd:"",ins:""};

const checkSql = (held:boolean) => `
WITH expected AS (
 -- Catalog lookup does not require exposing the public account schema
 -- to the EXECUTE-only service when PUBLIC schema usage is revoked.
 SELECT c.oid AS id,x.relation,x.rd,x.upd,x.ins
 FROM jsonb_to_recordset($3::jsonb) AS x(relation text,rd text,upd text,ins text)
 JOIN pg_catalog.pg_namespace n ON n.nspname=split_part(x.relation,'.',1)
 JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid AND c.relname=split_part(x.relation,'.',2)
), principals AS (
 SELECT oid,rolname,rolcanlogin FROM pg_catalog.pg_roles
 WHERE rolname IN ($1,$2) AND NOT (rolinherit OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
), objects AS (
 SELECT c.oid,c.relnamespace,c.relowner,c.relrowsecurity,c.relkind,n.nspname,e.*
 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 LEFT JOIN expected e ON e.id=c.oid
 WHERE n.nspname NOT IN ('information_schema','pg_catalog') AND n.nspname !~ '^pg_'
   AND c.relkind IN ('r','p','v','f','m')
), gate AS (
 SELECT p.oid,p.proowner,p.prosecdef,p.proconfig,p.proacl,p.prosrc FROM pg_catalog.pg_proc p
 JOIN pg_catalog.pg_language l ON l.oid=p.prolang AND l.lanname='plpgsql'
 WHERE p.oid='private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)'::regprocedure
), second_gate AS (
 SELECT p.oid,p.proowner,p.prosecdef,p.proconfig,p.proacl,p.prosrc FROM pg_catalog.pg_proc p
 JOIN pg_catalog.pg_language l ON l.oid=p.prolang AND l.lanname='plpgsql'
 WHERE p.oid=to_regprocedure($7) AND $6::boolean
), runtime AS (
 SELECT oid FROM pg_catalog.pg_roles
 WHERE pg_has_role(oid,'strata_api_runtime','MEMBER') AND NOT rolsuper
   -- The database owner also has the automatic management-only link
   -- to the API role. Keep checking every login with SET or USAGE.
   AND NOT (rolname='postgres' AND rolcreaterole
     AND NOT pg_has_role(oid,'strata_api_runtime','SET')
     AND NOT pg_has_role(oid,'strata_api_runtime','USAGE')
     AND EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=pg_roles.oid
       AND m.roleid='strata_api_runtime'::regrole AND m.grantor=10 AND m.admin_option
       AND NOT m.inherit_option AND NOT m.set_option))
)
SELECT session_user=$1 AND current_user=session_user
 AND current_setting('transaction_isolation') ${held?"IN ('read committed','serializable')":"='read committed'"}
 AND current_setting('session_replication_role')='origin' AND current_setting('row_security')='on'
 AND (SELECT count(*) FROM principals WHERE rolcanlogin=(rolname=$1))=2
 -- PG17 creates an ADMIN-only edge for a non-superuser CREATEROLE
 -- creator. The bootstrap grantor alone may remove it. It must convey
 -- neither SET nor INHERIT. Any other membership in either direction fails.
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m
    JOIN pg_catalog.pg_roles creator ON creator.oid=m.member
    JOIN pg_catalog.pg_roles bootstrap ON bootstrap.oid=m.grantor
    WHERE m.member IN (SELECT oid FROM principals)
       OR (m.roleid IN (SELECT oid FROM principals) AND NOT (
         creator.rolname='postgres' AND creator.rolcreaterole AND NOT creator.rolsuper
         AND bootstrap.oid=10 AND bootstrap.rolname='supabase_admin' AND bootstrap.rolsuper
         AND m.admin_option AND NOT m.set_option AND NOT m.inherit_option)))
 AND EXISTS(SELECT 1 FROM runtime WHERE oid='strata_api_runtime'::regrole)
 AND NOT EXISTS(SELECT 1 FROM principals p WHERE has_database_privilege(p.oid,current_database(),'CREATE'))
 AND NOT EXISTS(SELECT 1 FROM gate g,
    LATERAL pg_catalog.aclexplode(coalesce(g.proacl,acldefault('f',g.proowner))) a
    WHERE a.grantee NOT IN (SELECT oid FROM principals) OR (a.grantee<>g.proowner AND a.is_grantable))
 AND EXISTS(SELECT 1 FROM gate g JOIN principals w ON g.proowner=w.oid
    WHERE w.rolname=$2 AND g.prosecdef AND g.proconfig @> ARRAY['search_path=pg_catalog','row_security=on']
      AND cardinality(g.proconfig)=2
      -- SHA-256 of the exact function body in direct-rounding-custody.sql.
      AND encode(sha256(convert_to(g.prosrc,'UTF8')),'hex')='4a4eb5808e9e9e1997181b0d92852b935db5f7acbce990b29a39ea550028427a'
      AND has_function_privilege($1,g.oid,'EXECUTE')=(NOT $6))
 AND (NOT $6 OR (
   EXISTS(SELECT 1 FROM second_gate g WHERE g.proowner=$2::regrole AND g.prosecdef
    AND g.proconfig @> ARRAY['search_path=pg_catalog','row_security=on'] AND cardinality(g.proconfig)=2
    AND encode(sha256(convert_to(g.prosrc,'UTF8')),'hex')='${held?heldRunSource:'aefcc9cc91ff4ba059b781fa16fcfce35ccdef88cbe61bfbc13e537bf2f03bd1'}'
    AND has_function_privilege($1,g.oid,'EXECUTE'))
   AND NOT EXISTS(SELECT 1 FROM second_gate g,
     LATERAL pg_catalog.aclexplode(coalesce(g.proacl,acldefault('f',g.proowner))) a
     WHERE a.grantee NOT IN (SELECT oid FROM principals) OR (a.grantee<>g.proowner AND a.is_grantable))
   AND EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='private.strata_direct_rounding_authority'::regclass
     AND tgname='zz_direct_run_immutable' AND tgenabled IN ('A','O'))
   AND EXISTS(SELECT 1 FROM pg_catalog.pg_index WHERE indexrelid=to_regclass('private.direct_owner_one_decision_per_run')
      AND indrelid='private.strata_direct_rounding_authority'::regclass AND indisunique AND indisvalid AND indisready)
   AND EXISTS(SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='private.strata_direct_rounding_authority'::regclass
      AND conname='direct_owner_run_v2' AND convalidated AND contype='c')
   AND EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid=to_regclass('private.strata_owner_arm_attempt')
     AND tgname='strata_owner_arm_history_guard' AND tgenabled IN ('A','O'))))
 AND NOT EXISTS(SELECT 1 FROM runtime r,(SELECT oid FROM gate UNION ALL SELECT oid FROM second_gate) g
   WHERE has_function_privilege(r.oid,g.oid,'EXECUTE'))
 AND NOT EXISTS(SELECT 1 FROM principals p JOIN pg_catalog.pg_namespace n ON n.nspname !~ '^pg_'
    WHERE has_schema_privilege(p.oid,n.oid,'CREATE') OR n.nspowner=p.oid)
 AND NOT EXISTS(SELECT 1 FROM principals p JOIN pg_catalog.pg_proc f ON f.prosecdef
    JOIN pg_catalog.pg_namespace n ON n.oid=f.pronamespace
    WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND f.oid<>(SELECT oid FROM gate) AND NOT EXISTS(SELECT 1 FROM second_gate g WHERE g.oid=f.oid)
      ${held?"AND NOT (p.rolname=$1 AND f.oid IS NOT DISTINCT FROM to_regprocedure($10)) AND f.oid IS DISTINCT FROM to_regprocedure('private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb)')":""}
      AND NOT ($8::boolean AND p.rolname=$1 AND f.oid IS NOT DISTINCT FROM to_regprocedure($9))
      AND has_schema_privilege(p.oid,n.oid,'USAGE') AND has_function_privilege(p.oid,f.oid,'EXECUTE'))
 AND NOT EXISTS(SELECT 1 FROM runtime r,objects o
    WHERE o.relation IN ('private.strata_direct_review_custody_v1','private.strata_direct_rounding_review_audit',
      'private.strata_direct_rounding_authority')
      AND (has_any_column_privilege(r.oid,o.oid,'INSERT,UPDATE') OR
        has_table_privilege(r.oid,o.oid,'DELETE,TRUNCATE,TRIGGER') OR o.relowner=r.oid))
 AND NOT EXISTS(SELECT 1 FROM principals p,objects o
    WHERE o.relowner=p.oid OR (has_schema_privilege(p.oid,o.relnamespace,'USAGE') AND (
      has_table_privilege(p.oid,o.oid,'DELETE,TRUNCATE,TRIGGER,REFERENCES') OR
      ((p.rolname=$1 OR o.id IS NULL) AND has_any_column_privilege(p.oid,o.oid,'SELECT,INSERT,UPDATE,REFERENCES')))))
 AND (SELECT count(*) FROM objects WHERE id IS NOT NULL)=CASE WHEN $6 THEN ${held?13:7} ELSE 6 END
 AND NOT EXISTS(SELECT 1 FROM objects o
    WHERE o.id IS NOT NULL AND (NOT has_schema_privilege($2,o.relnamespace,'USAGE')
      OR CASE WHEN o.relation='private.strata_runtime_auth_user_v1' THEN
        o.relkind<>'v' OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t
          WHERE t.tgrelid=o.id AND t.tgname='strata_runtime_auth_user_no_mutation_v1'
            AND t.tgenabled IN ('A','O') AND (t.tgtype::int & 81)=81)
      ${held?"WHEN o.relation='private.strata_current_class_v2' THEN o.relkind<>'v' OR NOT (SELECT v.reloptions @> ARRAY['security_barrier=true'] FROM pg_catalog.pg_class v WHERE v.oid=o.id)":""}
      ELSE o.relkind<>'r' OR NOT o.relrowsecurity OR
        (o.upd IN ('id','email') AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_policy pol
          WHERE pol.polrelid=o.id AND NOT pol.polpermissive AND pol.polcmd='w'
            AND (SELECT oid FROM principals WHERE rolname=$2)=ANY(pol.polroles)
            AND pg_get_expr(pol.polwithcheck,pol.polrelid)='false')) END))
 AND NOT EXISTS(SELECT 1 FROM objects o JOIN pg_catalog.pg_attribute a ON a.attrelid=o.id
    WHERE a.attnum>0 AND NOT a.attisdropped AND (
      has_column_privilege($2,o.id,a.attnum,'SELECT') <> (o.rd='*' OR a.attname=ANY(string_to_array(o.rd,',')))
      OR has_column_privilege($2,o.id,a.attnum,'UPDATE') <> (o.upd='*' OR a.attname=ANY(string_to_array(o.upd,',')))
      OR has_column_privilege($2,o.id,a.attnum,'INSERT') <> (o.ins='*' OR a.attname=ANY(string_to_array(o.ins,',')))
      OR has_column_privilege($2,o.id,a.attnum,'REFERENCES')))
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_constraint k
   WHERE k.conrelid='private.strata_direct_review_custody_v1'::regclass AND k.convalidated
     AND k.conname='direct_review_evidence_v1' AND k.contype='c'
     AND strpos(pg_get_constraintdef(k.oid),$4)>0 AND strpos(pg_get_constraintdef(k.oid),$5)>0)
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='private.strata_direct_rounding_authority'::regclass
   AND tgname='protect_direct_review_provenance_v1' AND tgenabled IN ('A','O'))
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='private.strata_direct_rounding_authority'::regclass
   AND tgname='serialize_direct_rounding_authority' AND tgenabled IN ('A','O'))
 AS permitted`;

export async function checkIssuerRoles(c: PoolClient,runMode=false,held=process.env.STRATA_DIRECT_HELD_CASH_SHA!==undefined) {
  if(process.env.STRATA_DIRECT_HELD_CASH_SHA!==undefined&&(!held||process.env.STRATA_DIRECT_HELD_CASH_SHA!==process.env.RAILWAY_GIT_COMMIT_SHA))return false;
  if(typeof held!=="boolean"||(held&&(runMode!==true||!heldReleaseSelected())))return false;
  const columns=held?heldColumns("run"):runMode?[...runPermissions,armPermission]:
    permissions.map(([relation,rd,upd,ins])=>({relation,rd,upd,ins}));
  const price=runMode&&process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA!==undefined;
  const result = await c.query(checkSql(held),[login,writer,JSON.stringify(columns),
    retainedDiagnostic.receiptDigest,policyDigest,runMode,runGate,price,priceGate,...(held?[heldGate]:[])]);
  return result.rows.length===1 && result.rows[0]?.permitted===true && (!price||await checkPriceIssuer(c,held));
}
