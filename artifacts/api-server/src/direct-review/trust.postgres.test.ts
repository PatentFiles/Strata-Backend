import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import {once} from "node:events";
import type {AddressInfo} from "node:net";
import {Pool} from "pg";
import {createLocalJWKSet,generateKeyPair,exportJWK,SignJWT} from "jose";
import {configuration,login,writer} from "./config";
import {checkIssuerRoles} from "./preflight";
import {preflight,reviewApp} from "./service";
import {APPROVE_DIRECT,CONFIRM_DIRECT,directDecision} from "./decision";
import {sha256,retainedDiagnostic,policyDigest} from "../lib/strata/directRoundingReviewEvidence";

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
const actor=randomUUID(),owner=randomUUID(),connection=randomUUID(),provider=randomUUID();
const account="strata-account-"+sha256(provider).slice(0,24);
const execution=sha256("test execution"), verification=sha256("test verification");
const gateName="private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)";
const gateSql="SELECT private.strata_direct_review_gate_v1($1,$2,$3,$4,$5) AS result";
const fixtureDb=(user:string)=>new Pool({host:"127.0.0.1",database:target.pathname.slice(1),
  port:Number(target.port),user,max:3,options:"-c search_path=pg_catalog"});
const admin=fixtureDb("v13_test"),service=fixtureDb(login),runtime=fixtureDb("strata_runtime_fixture");

async function setup() {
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
  const migration=readFileSync("../../supabase/migrations/20261125183143_audit_runtime_least_privilege.sql","utf8");
  await admin.query(migration.slice(migration.indexOf("CREATE VIEW private.strata_runtime_auth_user_v1"),
    migration.indexOf("-- Preserve the inspected invoker-rights guard")));
  for (const file of ["direct-rounding-authority","direct-rounding-review-audit","direct-rounding-custody"])
    await admin.query(readFileSync("../../docs/qualification/"+file+".sql","utf8"));

  // This setup is never a migration. Only the database identity checked above
  // can receive these synthetic logins, test privileges and test principal data.
  await admin.query(`
    GRANT USAGE ON SCHEMA private TO strata_api_runtime,${login},${writer};
    GRANT EXECUTE ON FUNCTION ${gateName} TO ${login};
    GRANT SELECT ON private.strata_direct_rounding_authority TO strata_api_runtime;
    GRANT SELECT,UPDATE(id) ON private.strata_runtime_auth_user_v1 TO ${writer};
    GRANT SELECT(owner_user_id,financial_account_id,provider_connection_id,key_fingerprint,role,revoked_at,verified_at,verification_reason),
      UPDATE(id) ON private.kalshi_connection_credentials TO ${writer};
    GRANT SELECT,UPDATE(id) ON public.v13_production_account,private.strata_direct_review_custody_v1 TO ${writer};
    GRANT SELECT,UPDATE(email) ON private.role_assignments TO ${writer};
    GRANT SELECT,UPDATE(state,revoked_at),INSERT(account_id,scope_generation,owner_user_id,documentation_policy_digest,
      execution_fingerprint,verification_fingerprint,state,review_record_digest,reviewed_by_user_id,issued_at,expires_at)
      ON private.strata_direct_rounding_authority TO ${writer};
    GRANT INSERT ON private.strata_direct_rounding_review_audit TO ${writer};
    CREATE POLICY audit_insert ON private.strata_direct_rounding_review_audit FOR INSERT TO ${writer} WITH CHECK(true);
    CREATE POLICY registry_read ON private.strata_direct_rounding_authority FOR SELECT TO ${writer},strata_api_runtime USING(true);
    CREATE POLICY registry_insert ON private.strata_direct_rounding_authority FOR INSERT TO ${writer} WITH CHECK(state='APPROVED');
    CREATE POLICY registry_revoke ON private.strata_direct_rounding_authority FOR UPDATE TO ${writer}
      USING(state='APPROVED') WITH CHECK(state='REVOKED');`);
  for (const name of ["private.role_assignments","private.kalshi_connection_credentials","public.v13_production_account",
    "private.strata_direct_review_custody_v1"]) {
    await admin.query(`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;
      CREATE POLICY lock_access ON ${name} TO ${writer} USING(true) WITH CHECK(true);
      CREATE POLICY deny_mutation ON ${name} AS RESTRICTIVE FOR UPDATE TO ${writer} USING(true) WITH CHECK(false)`);
  }
  await admin.query("INSERT INTO auth.users VALUES ($1,$2,now(),NULL)",[actor,actor+"@example.invalid"]);
  await admin.query("INSERT INTO private.role_assignments VALUES ($1,'ADMIN')",[actor+"@example.invalid"]);
  await admin.query("INSERT INTO public.v13_production_account VALUES ($1,$2,true,1,2,$3,$4)",[account,owner,execution,connection]);
  await admin.query(`INSERT INTO private.kalshi_connection_credentials
    (owner_user_id,financial_account_id,provider_connection_id,key_fingerprint,role,verified_at,verification_reason)
    VALUES($1,$2,$3,$4,'restricted_execution',now(),'credential_verified'),($1,$2,$3,$5,'verification',now(),'credential_verified')`,
    [owner,connection,provider,execution,verification]);
}

test("Direct issuer is disabled unless its own build, service and custody are configured",()=>{
  assert.throws(()=>configuration(env,build,"--serve"));
  assert.throws(()=>configuration({...env,STRATA_DIRECT_REVIEW_ENABLED:"true"},build,undefined));
  for(const change of [{DATABASE_URL:url},{PGPASSWORD:"ambient"},{STRATA_DIRECT_REVIEW_DB_PASSWORD:""},
    {LIVE_EXECUTION_ENABLED:"true"},{RAILWAY_GIT_COMMIT_SHA:"b".repeat(40)},
    {STRATA_DIRECT_REVIEW_CUSTODY_ID:""},{STRATA_DIRECT_REVIEW_SUPABASE_ORIGIN:origin+"@example.invalid"}])
    assert.throws(()=>configuration({...env,...change},build,"--preflight"));
  assert.throws(()=>configuration(env,{...build,dirty:true},"--preflight"));
  const cfg=configuration({...env,STRATA_DIRECT_REVIEW_ENABLED:"true"},build,"--serve");
  assert.equal(cfg.db.user,login); assert.equal(cfg.db.host,"db.abcdefghijklmnopqrst.supabase.co");
  assert.deepEqual(cfg.db.ssl,{rejectUnauthorized:true,servername:cfg.db.host});
  assert.equal(cfg.scope.binding.diagnostic,retainedDiagnostic);
});

test("isolated confirmation trust boundary",async t=>{
  t.after(async()=>{await Promise.all([service.end(),admin.end(),runtime.end()]);});
  await setup();
  const check=async(pool:Pool=service)=>{
    const c=await pool.connect();
    try {return await checkIssuerRoles(c);} finally {c.release();}
  };
  const empty=async()=>{
    const rows=await admin.query(`SELECT
      (SELECT count(*)::int FROM private.strata_direct_rounding_review_audit) AS audits,
      (SELECT count(*)::int FROM private.strata_direct_rounding_authority) AS grants`);
    assert.deepEqual(rows.rows,[{audits:0,grants:0}]);
  };
  await t.test("execute-only login passes role checks, missing organization record still refuses",async()=>{
    assert.equal(await check(),true);
    assert.equal(await check(runtime),false);
    assert.equal((await preflight(service,scope)).ok,false);
    await empty();
  });
  await t.test("neither service nor runtime can directly write, read vault or assume the writer",async()=>{
    for(const db of [runtime,service]) {
      for(const query of [
        "INSERT INTO private.strata_direct_review_custody_v1 DEFAULT VALUES",
        "INSERT INTO private.strata_direct_rounding_review_audit DEFAULT VALUES",
        "INSERT INTO private.strata_direct_rounding_authority DEFAULT VALUES",
        "UPDATE private.strata_direct_rounding_authority SET state='REVOKED'",
        "SELECT * FROM vault.decrypted_secrets",
        "SET ROLE strata_direct_review_writer",
      ])await assert.rejects(db.query(query),{code:"42501"});
    }
    await assert.rejects(runtime.query(gateSql,[scope.custodyId,scope.binding,actor,account,null]),{code:"42501"});
    await empty();
  });
  await t.test("grant drift, inherited rights, lost lock protection and runtime execute all fail preflight",async()=>{
    for(const [grant,revoke] of [
      ["GRANT EXECUTE ON FUNCTION "+gateName+" TO authenticated","REVOKE EXECUTE ON FUNCTION "+gateName+" FROM authenticated"],
      ["ALTER FUNCTION "+gateName+" SET statement_timeout='1s'","ALTER FUNCTION "+gateName+" RESET statement_timeout"],
      ["GRANT SELECT ON public.v13_production_intent TO "+login,"REVOKE SELECT ON public.v13_production_intent FROM "+login],
      ["GRANT SELECT(vault_secret_id) ON private.kalshi_connection_credentials TO "+writer,
        "REVOKE SELECT(vault_secret_id) ON private.kalshi_connection_credentials FROM "+writer],
      ["GRANT strata_api_runtime TO "+login,"REVOKE strata_api_runtime FROM "+login],
      ["GRANT EXECUTE ON FUNCTION "+gateName+" TO strata_api_runtime","REVOKE EXECUTE ON FUNCTION "+gateName+" FROM strata_api_runtime"],
      ["GRANT INSERT ON private.strata_direct_rounding_authority TO strata_api_runtime",
        "REVOKE INSERT ON private.strata_direct_rounding_authority FROM strata_api_runtime"],
      ["ALTER POLICY deny_mutation ON private.role_assignments WITH CHECK (true)",
        "ALTER POLICY deny_mutation ON private.role_assignments WITH CHECK (false)"],
    ]) {
      await admin.query(grant);
      try {assert.equal(await check(),false,grant);} finally {await admin.query(revoke);}
    }
    const sql=readFileSync("../../docs/qualification/direct-rounding-custody.sql","utf8");
    const body=sql.slice(sql.indexOf("CREATE FUNCTION"),sql.indexOf("REVOKE ALL ON FUNCTION"));
    const replace=(part:string)=>admin.query(body.replace("CREATE FUNCTION","CREATE OR REPLACE FUNCTION")
      .replace("  original_receipt text;",part+"  original_receipt text;"));
    await replace("  -- drift\n");
    try {assert.equal(await check(),false);} finally {await replace("");}
    assert.equal(await check(),true);
  });

  // Independent, in-memory V1 receipt for a throwaway account. The production
  // service cannot ingest it. No decision or authority row is seeded.
  const synthetic={kind:"DIRECT_SCOPE_REVIEW_ONLY_V1",executionAuthority:"NONE",accountId:account,
    subaccount:1,exchangeIndex:2,executionFingerprint:execution,verificationFingerprint:verification,
    observedAtMs:Date.now()-2000,ok:true,balanceResponseDigest:sha256("bal"),keyMetadataDigest:sha256("keys")};
  const binding={...scope.binding,diagnostic:{...retainedDiagnostic,deploymentId:randomUUID(),
    diagnosticSha:"b".repeat(40),observedAtMs:synthetic.observedAtMs,keyMetadataDigest:synthetic.keyMetadataDigest,
    balanceResponseDigest:synthetic.balanceResponseDigest,receiptDigest:sha256(JSON.stringify(synthetic))}};
  // The guarded throwaway cluster has no real account or signers. To exercise
  // locking and readback only, substitute the exact fixture pin in that table's
  // CHECK. The service's independent catalog preflight must refuse this schema.
  // The SECURITY DEFINER body and all permissions stay byte-for-byte unchanged.
  const testPin=async(useSynthetic:boolean)=>{
    const source=readFileSync("../../docs/qualification/direct-rounding-custody.sql","utf8");
    const constraint=source.slice(source.indexOf("CONSTRAINT direct_review_evidence_v1"),source.indexOf(",\n  account_id text"));
    const active=useSynthetic?binding:scope.binding;
    const pinned=constraint.replace(JSON.stringify(retainedDiagnostic),JSON.stringify(active.diagnostic));
    assert.ok(pinned.includes(active.diagnostic.receiptDigest));
    const c=await admin.connect();
    try {
      await c.query("BEGIN");
      await c.query("ALTER TABLE private.strata_direct_review_custody_v1 DROP CONSTRAINT direct_review_evidence_v1");
      await c.query("UPDATE private.strata_direct_review_custody_v1 SET service_binding=$1",[active]);
      await c.query("ALTER TABLE private.strata_direct_review_custody_v1 ADD "+pinned);
      await c.query("COMMIT");
    } finally {c.release(true);}
    assert.equal(await check(),!useSynthetic);
  };
  const read=async (candidate:object=binding,subject:string=actor,request:string|null=null)=>
    (await service.query(gateSql,[scope.custodyId,candidate,subject,account,request])).rows[0].result;
  await t.test("a provisioned scope cannot substitute the retained evidence or trusted service identity",async()=>{
    await admin.query(`INSERT INTO private.strata_direct_review_custody_v1
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1,clock_timestamp(),clock_timestamp()+interval '1 hour',null)`,
    [scope.custodyId,randomUUID(),scope.binding,account,owner,actor,connection,provider,execution,verification]);
    assert.equal(await read(scope.binding),null,"real diagnostic cannot verify a synthetic pair");
    assert.equal((await preflight(service,scope)).ok,false);
    for (const invalid of [binding,{...scope.binding,documentationPolicyDigest:sha256("other policy")},
      {...scope.binding,diagnostic:{...retainedDiagnostic,observedAtMs:1}}])
      await assert.rejects(admin.query("UPDATE private.strata_direct_review_custody_v1 SET service_binding=$1",[invalid]),
        {code:"23514",constraint:"direct_review_evidence_v1"});
    await testPin(true);
    assert.ok((await read()).evidence);
    assert.equal(await read({...binding,serviceId:randomUUID()}),null);
    assert.equal(await read({...binding,documentationPolicyDigest:sha256("wrong")}),null);
    assert.equal(await read(binding,owner),null);
    assert.equal((await preflight(service,{...scope,binding})).ok,false,"no synthetic evidence override");
    await empty();
  });

  await t.test("revocation, banned identity, credential substitution and expired custody cannot reach confirmation",async()=>{
    for (const [change,restore] of [
      ["UPDATE private.strata_direct_review_custody_v1 SET revoked_at=now()","UPDATE private.strata_direct_review_custody_v1 SET revoked_at=null"],
      ["UPDATE auth.users SET banned_until=now()+interval '1 hour'","UPDATE auth.users SET banned_until=null"],
      ["UPDATE private.kalshi_connection_credentials SET provider_connection_id=gen_random_uuid()",
        "UPDATE private.kalshi_connection_credentials SET provider_connection_id='"+provider+"'"],
      ["UPDATE private.strata_direct_review_custody_v1 SET approved_at=now()-interval '1 hour',valid_until=now()-interval '1 second'",
        "UPDATE private.strata_direct_review_custody_v1 SET approved_at=now(),valid_until=now()+interval '1 hour'"],
    ]) {
      await admin.query(change);
      try {assert.equal(await read(),null);} finally {await admin.query(restore);}
    }
    assert.ok((await read()).evidence);
    await empty();
  });

  await t.test("custody revocation during the account lock wait prevents publication",async()=>{
    const view=await read();
    const request=directDecision(view.evidence,view.previewDigest,1,
      view.ms,view.ms+60000,view.evidence.evidenceValidUntilMs,APPROVE_DIRECT)!;
    const c=await admin.connect();
    await c.query("BEGIN");
    await c.query("SELECT id FROM public.v13_production_account FOR UPDATE");
    const pending=read(binding,actor,request.record);
    try {
      const end=Date.now()+2000;
      let blocked=false;
      while(!blocked && Date.now()<end){
        blocked=(await admin.query("SELECT 1 FROM pg_stat_activity WHERE usename=$1 AND wait_event_type='Lock'",[login])).rows.length===1;
        if(!blocked)await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.ok(blocked);
      await c.query("UPDATE private.strata_direct_review_custody_v1 SET revoked_at=now()");
      await c.query("COMMIT");
    } finally {c.release(true);}
    assert.equal(await pending,null);
    await admin.query("UPDATE private.strata_direct_review_custody_v1 SET revoked_at=null");
    const stale={...view.evidence,approvalReference:randomUUID()};
    const mismatched=directDecision(stale,sha256(JSON.stringify(stale)),1,view.ms,view.ms+60000,view.evidence.evidenceValidUntilMs,APPROVE_DIRECT)!;
    assert.equal(await read(binding,actor,mismatched.record),null);
    await empty();
  });
  await t.test("the guarded writer verifies the digest and reads back only inside an aborted transaction",async()=>{
    // Test ONLY the database boundary with a throwaway V1 pair. The actual
    // service refuses that pair. Never commit or export a fixture decision.
    const c=await service.connect();
    try {
      await c.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      const query=async(request:string|null)=>
        (await c.query(gateSql,[scope.custodyId,binding,actor,account,request])).rows[0].result;
      const view=await query(null);
      const make=(digest:string)=>directDecision(view.evidence,digest,1,
        view.ms,view.ms+60000,view.evidence.evidenceValidUntilMs,APPROVE_DIRECT)!;
      assert.equal(await query(make(sha256("other preview")).record),null);
      const request=make(view.previewDigest);
      assert.equal(await query(request.record.replace(APPROVE_DIRECT,CONFIRM_DIRECT)),null);
      assert.deepEqual(await query(request.record),{
        accountId:account,generation:1,reviewDigest:request.digest,expiresAtMs:view.ms+60000,
      });
      await c.query("SET CONSTRAINTS ALL IMMEDIATE");
      await empty();
    } finally {
      try {await c.query("ROLLBACK");} finally {c.release(true);}
    }
    await empty();
  });
  await t.test("real AAL2 verification, no actor override or supplied receipt and no secret in failures",async()=>{
    await testPin(false);
    const pair=await generateKeyPair("RS256");
    const keys=createLocalJWKSet({keys:[{...await exportJWK(pair.publicKey),alg:"RS256",use:"sig"}]});
    const sign=(aal="aal2",issuer=origin+"/auth/v1",role="authenticated")=>
      new SignJWT({aal,role}).setProtectedHeader({alg:"RS256"}).setIssuer(issuer)
        .setSubject(actor).setAudience("authenticated").setIssuedAt().setExpirationTime("60s").sign(pair.privateKey);
    const app=reviewApp(service,scope,keys);
    const server=app.listen(0,"127.0.0.1");
    await once(server,"listening");
    try{
      const url="http://127.0.0.1:"+(server.address() as AddressInfo).port+"/rounding/direct/";
      const call=async(path:string,jwt:string,body:object,expected:number)=>{
        const r=await fetch(url+path,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+jwt},
          body:JSON.stringify(body)});
        assert.equal(r.status,expected);assert.match(r.headers.get("cache-control")??"",/no-store/);
        const text=await r.text();
        for(const hidden of [actor,owner,execution,verification,scope.custodyId,retainedDiagnostic.receiptDigest,jwt])
          assert.ok(!text.includes(hidden));
        assert.equal(JSON.parse(text).reviewRecorded,false);
      };
      for(const bad of ["invalid",await sign("aal1"),await sign("aal2",origin+"/wrong"),await sign("aal2",undefined,"service_role")])
        await call("preview",bad,{accountId:account},401);
      const jwt=await sign();
      await call("preview",jwt,{accountId:account},403);
      const confirmation={accountId:account,confirmation:APPROVE_DIRECT,documentationPolicyDigest:policyDigest,
        diagnosticDigest:retainedDiagnostic.receiptDigest,previewDigest:sha256("not-a-real-preview"),expiresAtMs:Date.now()+60000};
      for(const extra of [{},{reviewer:actor},{receipt:synthetic},{diagnosticDigest:binding.diagnostic.receiptDigest},
        {documentationPolicyDigest:sha256("other")},{releaseSha:build.revision},{confirmation:""},{confirmation:CONFIRM_DIRECT}])
        await call("confirm",jwt,{...confirmation,...extra},403);
      await call("confirm?reviewer=override",jwt,confirmation,400);
    }finally{server.close();await once(server,"close");}
    await empty();
  });
});
