import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import {once} from "node:events";
import type {AddressInfo} from "node:net";
import type {Pool} from "pg";
import {createLocalJWKSet,generateKeyPair,exportJWK,SignJWT} from "jose";
import {configuration,login,writer} from "./config";
import {checkIssuerRoles} from "./preflight";
import {preflight,reviewApp} from "./service";
import {OWNER_APPROVE_DIRECT,ownerDecision} from "./decision";
import {sha256,retainedDiagnostic,policyDigest} from "../lib/strata/directRoundingReviewEvidence";

import {scope,origin,env,build,admin,service,runtime,gateName,gateSql,actor,owner,account,
  provider,execution,verification,setup,bind} from "./ownerDatabase.fixture";

test("Direct issuer is disabled unless its own build, service and custody are configured",()=>{
  assert.throws(()=>configuration(env,build,"--serve"));
  assert.throws(()=>configuration({...env,STRATA_DIRECT_OWNER_REVIEW_ENABLED:"true"},build,undefined));
  for(const change of [{DATABASE_URL:process.env.DATABASE_URL},{PGPASSWORD:"ambient"},{STRATA_DIRECT_REVIEW_DB_PASSWORD:""},
    {LIVE_EXECUTION_ENABLED:"true"},{RAILWAY_GIT_COMMIT_SHA:"b".repeat(40)},
    {STRATA_DIRECT_REVIEW_CUSTODY_ID:""},{STRATA_DIRECT_REVIEW_SUPABASE_ORIGIN:origin+"@example.invalid"}])
    assert.throws(()=>configuration({...env,...change},build,"--preflight"));
  assert.throws(()=>configuration(env,{...build,dirty:true},"--preflight"));
  const cfg=configuration({...env,STRATA_DIRECT_OWNER_REVIEW_ENABLED:"true"},build,"--serve");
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
  await t.test("execute-only login passes role checks, missing service binding still refuses",async()=>{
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
      ["ALTER POLICY deny_mutation ON private.kalshi_connection_credentials WITH CHECK (true)",
        "ALTER POLICY deny_mutation ON private.kalshi_connection_credentials WITH CHECK (false)"],
    ]) {
      await admin.query(grant);
      try {assert.equal(await check(),false,grant);} finally {await admin.query(revoke);}
    }
    const sql=readFileSync("../../docs/qualification/direct-rounding-custody.sql","utf8");
    const body=sql.slice(sql.indexOf("CREATE FUNCTION private.strata_direct_review_gate_v1"),sql.indexOf("REVOKE ALL ON FUNCTION private.strata_direct_review_gate_v1"));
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
  const read=async (candidate:object=binding,subject:string=owner,request:string|null=null)=>
    (await service.query(gateSql,[scope.custodyId,candidate,subject,account,request])).rows[0].result;
  await t.test("a provisioned scope cannot substitute the retained evidence or trusted service identity",async()=>{
    await bind();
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
    assert.equal(await read(binding,actor),null);
    assert.equal((await preflight(service,{...scope,binding})).ok,false,"no synthetic evidence override");
    await empty();
  });

  await t.test("revocation, banned identity, credential substitution and expired custody cannot reach confirmation",async()=>{
    for (const [change,restore] of [
      ["UPDATE private.strata_direct_review_custody_v1 SET revoked_at=now()","UPDATE private.strata_direct_review_custody_v1 SET revoked_at=null"],
      ["UPDATE auth.users SET banned_until=now()+interval '1 hour'","UPDATE auth.users SET banned_until=null"],
      ["UPDATE private.kalshi_connection_credentials SET provider_connection_id=gen_random_uuid()",
        "UPDATE private.kalshi_connection_credentials SET provider_connection_id='"+provider+"'"],
      ["UPDATE private.strata_direct_review_custody_v1 SET configured_at=now()-interval '1 hour',valid_until=now()-interval '1 second'",
        "UPDATE private.strata_direct_review_custody_v1 SET configured_at=now(),valid_until=now()+interval '1 hour'"],
    ]) {
      await admin.query(change);
      try {assert.equal(await read(),null);} finally {await admin.query(restore);}
    }
    assert.ok((await read()).evidence);
    await empty();
  });

  await t.test("custody revocation during the account lock wait prevents publication",async()=>{
    const view=await read();
    const request=ownerDecision(view.evidence,view.previewDigest,1,
      view.ms,view.ms+60000,view.evidence.evidenceValidUntilMs,false)!;
    const c=await admin.connect();
    await c.query("BEGIN");
    await c.query("SELECT id FROM public.v13_production_account FOR UPDATE");
    const pending=read(binding,owner,request.record);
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
    const stale={...view.evidence,owner:actor};
    const mismatched=ownerDecision(stale,sha256(JSON.stringify(stale)),1,view.ms,view.ms+60000,view.evidence.evidenceValidUntilMs,false)!;
    assert.equal(await read(binding,owner,mismatched.record),null);
    await empty();
  });
  await t.test("the guarded writer verifies the digest and reads back only inside an aborted transaction",async()=>{
    // Test ONLY the database boundary with a throwaway V1 pair. The actual
    // service refuses that pair. Never commit or export a fixture decision.
    const c=await service.connect();
    try {
      await c.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      const query=async(request:string|null)=>
        (await c.query(gateSql,[scope.custodyId,binding,owner,account,request])).rows[0].result;
      const view=await query(null);
      const make=(digest:string)=>ownerDecision(view.evidence,digest,1,
        view.ms,view.ms+60000,view.evidence.evidenceValidUntilMs,false)!;
      assert.equal(await query(make(sha256("other preview")).record),null);
      const request=make(view.previewDigest);
      assert.equal(await query(request.record.replace(OWNER_APPROVE_DIRECT,"I_REVIEWED_THE_DIRECT_ACCOUNT_AND_ROUNDING_DOCUMENTATION_V1")),null);
      assert.deepEqual(await query(request.record),{
        accountId:account,generation:1,provenance:"OWNER_APPROVED",reviewDigest:request.digest,expiresAtMs:view.ms+60000,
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
      const url="http://127.0.0.1:"+(server.address() as AddressInfo).port+"/rounding/direct/owner/";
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
      const confirmation={accountId:account,confirmation:OWNER_APPROVE_DIRECT,documentationPolicyDigest:policyDigest,
        diagnosticDigest:retainedDiagnostic.receiptDigest,previewDigest:sha256("not-a-real-preview"),expiresAtMs:Date.now()+60000};
      for(const extra of [{},{reviewer:actor},{receipt:synthetic},{diagnosticDigest:binding.diagnostic.receiptDigest},
        {documentationPolicyDigest:sha256("other")},{releaseSha:build.revision},{confirmation:""},{confirmation:"I_REVIEWED_THE_DIRECT_ACCOUNT_AND_ROUNDING_DOCUMENTATION_V1"}])
        await call("confirm",jwt,{...confirmation,...extra},403);
      await call("confirm?reviewer=override",jwt,confirmation,400);
    }finally{server.close();await once(server,"close");}
    await empty();
  });
});
