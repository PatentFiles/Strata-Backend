import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {stagedService} from "./stagedService";
import {retainedDiagnostic,sha256} from "../lib/strata/directRoundingReviewEvidence";
import {login,writer} from "./config";

const url=process.env.V13_DISPOSABLE_DATABASE_URL!;
assert.ok(process.env.NODE_ENV==="test"&&process.env.STRATA_OFFLINE_ORDERS_DISABLED==="true"&&
  url===process.env.DATABASE_URL&&/^postgresql:\/\/supabase_admin@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
const dest=new URL(url),base={host:"127.0.0.1",port:Number(dest.port),database:dest.pathname.slice(1),max:1};
const bootstrap=new Pool({...base,user:"supabase_admin"}),db=new Pool({...base,user:"postgres"});
const revision=process.env.STRATA_DISPOSABLE_REVISION!,source=sha256("fixture source"),slot=randomUUID();
const plan=(...args:string[])=>execFileSync(process.execPath,["scripts/direct-review-plan.mjs",...args],{encoding:"utf8"});
const run=(mode:string,changes:Record<string,string>={})=>{
  const env={NODE_ENV:"production",NODE_OPTIONS:process.env.NODE_OPTIONS,RAILWAY_GIT_COMMIT_SHA:revision,
    RAILWAY_SERVICE_ID:stagedService.serviceId,RAILWAY_PROJECT_ID:stagedService.projectId,
    RAILWAY_ENVIRONMENT_ID:stagedService.environmentId,STRATA_DIRECT_REVIEW_CUSTODY_ID:slot,
    STRATA_DIRECT_REVIEW_SUPABASE_ORIGIN:stagedService.authIssuer.replace("/auth/v1",""),
    STRATA_DIRECT_REVIEW_DB_PASSWORD:"loopback-fixture-unused",...changes};
  const out=spawnSync(process.execPath,[process.env.STRATA_DISPOSABLE_PREFLIGHT!,mode],{env,encoding:"utf8",timeout:10000});
  assert.ok(!out.error&&!out.signal);
  return {status:out.status,output:out.stdout.trim()||out.stderr.trim()};
};
const account="strata-account-"+sha256("strata:v13:12345678-1111-4111-8123-123456789abc:1:2").slice(0,24);
// SQL provenance and exact fixture section boundaries use canonical Git LF bytes.
const sql=(file:string)=>readFileSync("../../docs/qualification/"+file+".sql","utf8").replaceAll("\r\n","\n");
const install=plan("schema");
const deadline=new Date(Date.now()+3600000).toISOString();
const binding=plan("binding",revision,source,slot,deadline);
const fixture=(s:string)=>s.replace(/\{"deploymentId":"[^']+?\}/,JSON.stringify(retainedDiagnostic));

test("managed PG17 install, binding and one-shot preflight",async t=>{
  t.after(async()=>{await db.end();await bootstrap.end();});
  assert.equal(retainedDiagnostic.deploymentId,"10000000-0000-4000-8000-000000000001");
  await bootstrap.query(`CREATE ROLE postgres LOGIN CREATEROLE BYPASSRLS NOSUPERUSER;
    GRANT CREATE ON DATABASE "${base.database}" TO postgres;
    GRANT CREATE ON SCHEMA public TO postgres;`);
  const {rows:[r]}=await db.query("SELECT current_user AS login,rolsuper,rolcreaterole FROM pg_roles WHERE rolname=current_user");
  assert.deepEqual(r,{login:"postgres",rolsuper:false,rolcreaterole:true});
  await db.query(`CREATE SCHEMA private; CREATE SCHEMA auth; CREATE SCHEMA vault;
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE ROLE strata_api_runtime; CREATE ROLE strata_runtime_fixture LOGIN;
    GRANT strata_api_runtime TO strata_runtime_fixture;
    CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,banned_until timestamptz);
    CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid,commissioned boolean,
      subaccount bigint,exchange_index bigint,key_fingerprint text,kalshi_connection_id uuid);
    CREATE TABLE private.kalshi_connection_credentials(id uuid DEFAULT gen_random_uuid(),owner_user_id uuid,
      financial_account_id uuid,provider_connection_id uuid,key_fingerprint text,role text,revoked_at timestamptz,
      verified_at timestamptz,verification_reason text,vault_secret_id uuid);
    ALTER TABLE public.v13_production_account ENABLE ROW LEVEL SECURITY;
    ALTER TABLE private.kalshi_connection_credentials ENABLE ROW LEVEL SECURITY;
    GRANT USAGE ON SCHEMA private TO strata_api_runtime`);
  const migration=readFileSync("../../supabase/migrations/20261125183143_audit_runtime_least_privilege.sql","utf8").replaceAll("\r\n","\n");
  await db.query(migration.slice(migration.indexOf("CREATE VIEW private.strata_runtime_auth_user_v1"),
    migration.indexOf("-- Preserve the inspected invoker-rights guard")));
  await db.query(sql("direct-rounding-authority"));
  await db.query(`GRANT SELECT ON private.strata_direct_rounding_authority TO strata_api_runtime;
    CREATE POLICY strata_direct_rounding_runtime_read_only ON private.strata_direct_rounding_authority
      FOR SELECT TO strata_api_runtime USING(true)`);
  const owner=randomUUID(),financial=randomUUID(),execution=sha256("test execution"),verification=sha256("test verification");
  await db.query("INSERT INTO auth.users VALUES($1,'fixture@example.invalid',now(),NULL)",[owner]);
  await db.query("INSERT INTO public.v13_production_account VALUES($1,$2,true,1,2,$3,$4)",[account,owner,execution,financial]);
  await db.query(`INSERT INTO private.kalshi_connection_credentials
    (owner_user_id,financial_account_id,provider_connection_id,key_fingerprint,role,verified_at,verification_reason)
    VALUES($1,$2,$3,$4,'restricted_execution',now(),'credential_verified'),($1,$2,$3,$5,'verification',now(),'credential_verified')`,
    [owner,financial,"12345678-1111-4111-8123-123456789abc",execution,verification]);
  const deny=async(statement:string,reason:RegExp)=>{
    const c=await db.connect();
    try{await assert.rejects(c.query(statement),reason);}finally{await c.query("ROLLBACK");c.release();}
  };
  const none=async()=>assert.deepEqual((await db.query(`SELECT
    (SELECT count(*)::int FROM private.strata_direct_rounding_authority) AS grants,
    (SELECT count(*)::int FROM private.strata_direct_rounding_review_audit) AS decisions`)).rows,[{grants:0,decisions:0}]);
  await t.test("idempotent inert schema has only PG17 bootstrap ADMIN edges, no effective SET",async()=>{
    await db.query(install);await db.query(install);
    const roles=await db.query(`SELECT rolcanlogin,pg_has_role(current_user,r.oid,'SET') AS can_set,
      pg_has_role(current_user,r.oid,'USAGE') AS inherits FROM pg_roles r WHERE rolname=ANY($1)`,[[login,writer]]);
    assert.deepEqual(roles.rows,Array(2).fill({rolcanlogin:false,can_set:false,inherits:false}));
    await none();
    assert.equal((await db.query("SELECT count(*) FROM private.strata_direct_review_custody_v1")).rows[0].count,"0");
  });
  await t.test("missing selector and real receipt on a synthetic pair are refused",async()=>{
    await deny(binding,/owner_binding_input_refused/);
    await db.query("SELECT set_config('strata.direct_review_account',$1,false)",[account]);
    await deny(binding,/owner_binding_receipt_refused/);
    await none();
  });
  // Only the test schema and the disposable executable share this fictitious
  // pin. Keep the DDL, role policies, definer body and production TLS checks.
  const custody=sql("direct-rounding-custody");
  const check=custody.slice(custody.indexOf("CONSTRAINT direct_review_evidence_v1"),custody.indexOf(",\n  account_id text"));
  await db.query("ALTER TABLE private.strata_direct_review_custody_v1 DROP CONSTRAINT direct_review_evidence_v1, ADD "+fixture(check));
  await db.query("ALTER ROLE strata_direct_review_service LOGIN"); // trust-authenticated loopback only
  await t.test("real main preflight denies absent binding, accepts exact binding and never serves",async()=>{
    const refusal=run("--preflight");
    assert.equal(refusal.status,1);assert.equal(JSON.parse(refusal.output).reason,"direct_review_scope_unavailable");
    const managed=run('--service-preflight',{RAILWAY_GIT_BRANCH:'main'});
    assert.equal(managed.status,0,managed.output);assert.equal(JSON.parse(managed.output).ownerReviewReady,false);
    assert.equal(JSON.parse(managed.output).executionAuthority,'NONE');
    assert.equal(run('--service-preflight',{RAILWAY_GIT_BRANCH:'feature'}).status,1);
    assert.equal(run('--serve-managed',{RAILWAY_GIT_BRANCH:'main',STRATA_DIRECT_OWNER_REVIEW_ENABLED:'true'}).status,1,'preflight-only bundle cannot become a server');
    await db.query(fixture(binding));
    const before=(await db.query("SELECT xmin::text,configured_at,valid_until FROM private.strata_direct_review_custody_v1")).rows;
    await db.query(fixture(binding));await db.query(install);
    assert.deepEqual((await db.query("SELECT xmin::text,configured_at,valid_until FROM private.strata_direct_review_custody_v1")).rows,before);
    const ok=run("--preflight");assert.equal(ok.status,0,ok.output);
    const managedBound=run('--service-preflight',{RAILWAY_GIT_BRANCH:'main'});assert.equal(managedBound.status,0,managedBound.output);
    assert.equal(JSON.parse(managedBound.output).ownerReviewReady,true);
    assert.deepEqual(JSON.parse(ok.output),{ok:true,reason:"issuer_preflight_only",reviewRecorded:false,executionAuthority:"NONE"});
    assert.equal(run("--serve",{STRATA_DIRECT_OWNER_REVIEW_ENABLED:"true"}).status,1);
    assert.equal(run("--preflight",{RAILWAY_GIT_COMMIT_SHA:"b".repeat(40)}).status,1);
    assert.equal(run("--preflight",{RAILWAY_PROJECT_ID:randomUUID()}).status,1);
    await none();
  });
  await t.test("binding drift, SET membership and withdrawn service eligibility fail shut",async()=>{
    await deny(fixture(binding).replace(deadline,new Date(Date.now()+7200000).toISOString()),/owner_binding_drift/);
    await db.query("GRANT strata_direct_review_writer TO postgres WITH SET TRUE, INHERIT FALSE");
    try{
      await deny(install,/owner_review_installation_drift/);
      assert.equal(JSON.parse(run("--preflight").output).reason,"direct_review_role_preflight_refused");
    }finally{await db.query("REVOKE strata_direct_review_writer FROM postgres");}
    if(process.env.STRATA_TEST_CONTROLLED_RUN==="true")return;
    await db.query("UPDATE private.strata_direct_review_custody_v1 SET revoked_at=clock_timestamp()");
    await deny(fixture(binding),/owner_binding_drift/);
    assert.equal(JSON.parse(run("--preflight").output).reason,"direct_review_scope_unavailable");
    await none();
  });
  if(process.env.STRATA_TEST_CONTROLLED_RUN==="true")await t.test("owner-run migration and real issuer preflight require matching pins and a dedicated service",async()=>{
    await db.query(`ALTER TABLE public.v13_production_account ADD COLUMN execution_enabled boolean,
      ADD COLUMN kill_switch boolean, ADD COLUMN blocked_reason text, ADD COLUMN policy_id uuid,
      ADD COLUMN fee_artifact_digest text`);
    await db.query(readFileSync("../../supabase/migrations/20261125205247_owner_arm_preparation.sql","utf8"));
    const pin={STRATA_DIRECT_OWNER_RUN_SHA:revision};
    assert.equal(run("--preflight",pin).status,1);
    await db.query(sql("direct-review-controlled-run"));
    assert.equal(run("--preflight").status,1);
    assert.equal(run("--preflight",{STRATA_DIRECT_OWNER_RUN_SHA:"f".repeat(40)}).status,1);
    const ready=run("--preflight",pin);
    assert.equal(ready.status,0,ready.output);
    assert.deepEqual(JSON.parse(ready.output),{ok:true,reason:"issuer_preflight_only",reviewRecorded:false,executionAuthority:"NONE"});
    assert.deepEqual((await db.query(`SELECT pg_has_role(current_user,'strata_direct_review_writer','SET') AS can_set,
      has_schema_privilege('strata_direct_review_writer','private','CREATE') AS ddl,
      has_function_privilege('strata_api_runtime','private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)','EXECUTE') AS issue
      `)).rows,[{can_set:false,ddl:false,issue:false}]);
    await db.query("UPDATE private.strata_direct_review_custody_v1 SET revoked_at=clock_timestamp()");
    assert.equal(run("--preflight",pin).status,1);
    await none();
  });
});
