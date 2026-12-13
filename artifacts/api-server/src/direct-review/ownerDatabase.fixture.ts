import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import {Pool} from "pg";
import {configuration,login,writer} from "./config";
import {sha256,retainedDiagnostic} from "../lib/strata/directRoundingReviewEvidence";
const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(process.env.NODE_ENV==="test" && url && url===process.env.DATABASE_URL &&
  /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
const target=new URL(url);
const build={revision:"a".repeat(40),sourceSha256:sha256("isolated test"),dirty:false};
const env={
  NODE_ENV:"production",RAILWAY_GIT_COMMIT_SHA:build.revision,RAILWAY_PROJECT_ID:randomUUID(),
  RAILWAY_ENVIRONMENT_ID:randomUUID(),RAILWAY_SERVICE_ID:randomUUID(),
  STRATA_DIRECT_REVIEW_CUSTODY_ID:randomUUID(),
  STRATA_DIRECT_REVIEW_SUPABASE_ORIGIN:"https://abcdefghijklmnopqrst.supabase.co",
  STRATA_DIRECT_REVIEW_DB_PASSWORD:"unusable-fixture",
};
const {scope,origin}=configuration(env,build,"--preflight");
const actor=randomUUID(),owner=randomUUID(),connection=randomUUID(),provider="12345678-1111-4111-8123-123456789abc";
const account="strata-account-"+sha256("strata:v13:"+provider+":1:2").slice(0,24);
const execution=sha256("test execution"), verification=sha256("test verification");
const gateName="private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)";
const gateSql="SELECT private.strata_direct_review_gate_v1($1,$2,$3,$4,$5) AS result";
const fixtureDb=(user:string)=>new Pool({host:"127.0.0.1",database:target.pathname.slice(1),
  port:Number(target.port),user,max:3,options:"-c search_path=pg_catalog"});
const admin=fixtureDb("v13_test"),service=fixtureDb(login),runtime=fixtureDb("strata_runtime_fixture");

async function setup(testPin=false) {
  const id=await admin.query(`SELECT current_user AS usr,current_database() AS db,
     host(inet_server_addr()) AS host,inet_server_port() AS port`);
  assert.deepEqual(id.rows,[{usr:"v13_test",db:target.pathname.slice(1),host:"127.0.0.1",port:Number(target.port)}]);
  await admin.query(`CREATE SCHEMA private; CREATE SCHEMA auth; CREATE SCHEMA vault;
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE ROLE strata_api_runtime; CREATE ROLE strata_runtime_fixture LOGIN;
    GRANT strata_api_runtime TO strata_runtime_fixture;
    CREATE ROLE strata_direct_review_service LOGIN NOINHERIT;
    CREATE ROLE strata_direct_review_writer NOLOGIN NOINHERIT;
    CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,banned_until timestamptz);
    CREATE TABLE private.role_assignments(email text,role text);
    CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid,commissioned boolean,
      subaccount bigint,exchange_index bigint,key_fingerprint text,kalshi_connection_id uuid);
    CREATE TABLE private.kalshi_connection_credentials(id uuid DEFAULT gen_random_uuid(),
      owner_user_id uuid,financial_account_id uuid,provider_connection_id uuid,key_fingerprint text,
      role text,revoked_at timestamptz,verified_at timestamptz,verification_reason text,vault_secret_id uuid);
    CREATE TABLE vault.decrypted_secrets(id uuid, decrypted_secret text);
    CREATE TABLE public.v13_production_intent(id text);`);
  const migration=readFileSync("../../supabase/migrations/20261125183143_audit_runtime_least_privilege.sql","utf8").replaceAll("\r\n","\n");
  await admin.query(migration.slice(migration.indexOf("CREATE VIEW private.strata_runtime_auth_user_v1"),
    migration.indexOf("-- Preserve the inspected invoker-rights guard")));
  for (const file of ["direct-rounding-authority","direct-rounding-review-audit","direct-rounding-custody"]){
    let sql=readFileSync("../../docs/qualification/"+file+".sql","utf8").replaceAll("\r\n","\n");
    if(testPin&&file==="direct-rounding-custody"){
      assert.equal(retainedDiagnostic.deploymentId,"10000000-0000-4000-8000-000000000001");
      sql=sql.replace(/\{"deploymentId":"[^']+\}/,JSON.stringify(retainedDiagnostic));
    }
    await admin.query(sql);
  }

  // This setup is never a migration. Only the database identity checked above
  // can receive these synthetic logins, test privileges and test principal data.
  await admin.query(`
    GRANT USAGE ON SCHEMA private TO strata_api_runtime,${login},${writer};
    GRANT EXECUTE ON FUNCTION ${gateName} TO ${login};
    GRANT SELECT ON private.strata_direct_rounding_authority TO strata_api_runtime;
    GRANT SELECT(id,email_confirmed_at,banned_until),UPDATE(id) ON private.strata_runtime_auth_user_v1 TO ${writer};
    GRANT SELECT(owner_user_id,financial_account_id,provider_connection_id,key_fingerprint,role,revoked_at,verified_at,verification_reason),
      UPDATE(id) ON private.kalshi_connection_credentials TO ${writer};
    GRANT SELECT,UPDATE(id) ON public.v13_production_account,private.strata_direct_review_custody_v1 TO ${writer};
    GRANT SELECT,UPDATE(state,revoked_at),INSERT(account_id,scope_generation,owner_user_id,documentation_policy_digest,
      execution_fingerprint,verification_fingerprint,state,review_record_digest,reviewed_by_user_id,issued_at,expires_at,review_provenance,revoked_at)
      ON private.strata_direct_rounding_authority TO ${writer};
    GRANT INSERT ON private.strata_direct_rounding_review_audit TO ${writer};
    CREATE POLICY audit_insert ON private.strata_direct_rounding_review_audit FOR INSERT TO ${writer} WITH CHECK(true);
    CREATE POLICY registry_read ON private.strata_direct_rounding_authority FOR SELECT TO ${writer},strata_api_runtime USING(true);
    CREATE POLICY registry_insert ON private.strata_direct_rounding_authority FOR INSERT TO ${writer} WITH CHECK((state='APPROVED' AND review_provenance='OWNER_APPROVED') OR (state='REVOKED' AND review_provenance='OWNER_REVOKED'));
    CREATE POLICY registry_revoke ON private.strata_direct_rounding_authority FOR UPDATE TO ${writer}
      USING(state='APPROVED') WITH CHECK(state='REVOKED');`);
  for (const name of ["private.kalshi_connection_credentials","public.v13_production_account",
    "private.strata_direct_review_custody_v1"]) {
    await admin.query(`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;
      CREATE POLICY lock_access ON ${name} TO ${writer} USING(true) WITH CHECK(true);
      CREATE POLICY deny_mutation ON ${name} AS RESTRICTIVE FOR UPDATE TO ${writer} USING(true) WITH CHECK(false)`);
  }
  await admin.query("INSERT INTO auth.users VALUES ($1,$2,now(),NULL)",[owner,owner+"@example.invalid"]);
  await admin.query("INSERT INTO auth.users VALUES ($1,$2,now(),NULL)",[actor,actor+"@example.invalid"]);
  await admin.query("INSERT INTO private.role_assignments VALUES ($1,'ADMIN')",[actor+"@example.invalid"]);
  await admin.query("INSERT INTO public.v13_production_account VALUES ($1,$2,true,1,2,$3,$4)",[account,owner,execution,connection]);
  await admin.query(`INSERT INTO private.kalshi_connection_credentials
    (owner_user_id,financial_account_id,provider_connection_id,key_fingerprint,role,verified_at,verification_reason)
    VALUES($1,$2,$3,$4,'restricted_execution',now(),'credential_verified'),($1,$2,$3,$5,'verification',now(),'credential_verified')`,
    [owner,connection,provider,execution,verification]);
}

async function bind(){
  await admin.query(`INSERT INTO private.strata_direct_review_custody_v1
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp(),clock_timestamp()+interval '1 hour',NULL)`,
    [scope.custodyId,scope.binding,account,owner,connection,provider,execution,verification]);
}
export {scope,origin,env,build,admin,service,runtime,gateName,gateSql,actor,owner,account,connection,
  provider,execution,verification,setup,bind};
