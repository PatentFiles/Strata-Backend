import {serviceReadiness,mountPrivateReadiness,standbyApp,waitingForCustody,awaitOwnerScope} from './readiness';
import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import type {AddressInfo} from "node:net";
import {randomUUID} from "node:crypto";
import {createLocalJWKSet,exportJWK,generateKeyPair,SignJWT} from "jose";
import {account,owner,actor,admin,service,runtime,setup,bind,scope,origin,execution,verification,provider,gateSql} from "./ownerDatabase.fixture";
import {OWNER_APPROVE_DIRECT,OWNER_REVOKE_DIRECT} from "./decision";
import {preflight,reviewApp} from "./service";
import {createDirectRoundingRegistry,DIRECT_ROUNDING_AUTHORITY_SQL} from "../lib/strata/directRoundingRegistry";
import {previewDirectReview} from "../lib/strata/directRoundingReview";
import {retainedDiagnostic,policyDigest,sha256} from "../lib/strata/directRoundingReviewEvidence";

test("commissioned owner's AAL2 decision through the restricted worker read",async t=>{
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
  assert.equal(retainedDiagnostic.deploymentId,"10000000-0000-4000-8000-000000000001");
  t.after(async()=>{await Promise.all([admin.end(),service.end(),runtime.end()]);});
  await setup(true);
  // Mirror only the existing worker reads and row-lock permissions in this
  // small cluster. No direct writes or role membership in the issuer.
  await admin.query(`
    GRANT SELECT ON private.strata_runtime_auth_user_v1 TO strata_api_runtime;
    GRANT SELECT ON public.v13_production_account TO strata_api_runtime;
    CREATE POLICY worker_account ON public.v13_production_account FOR SELECT TO strata_api_runtime USING(true);
    GRANT SELECT,UPDATE(id) ON private.kalshi_connection_credentials TO strata_api_runtime;
    CREATE POLICY worker_pair ON private.kalshi_connection_credentials TO strata_api_runtime USING(true) WITH CHECK(false)`);
  await bind();
  const counts=async()=> (await admin.query(`SELECT
    (SELECT count(*)::int FROM private.strata_direct_rounding_authority) AS records,
    (SELECT count(*)::int FROM private.strata_direct_rounding_review_audit) AS audits`)).rows[0];
  const zero=async()=>assert.deepEqual(await counts(),{records:0,audits:0});
  assert.equal((await preflight(service,scope)).ok,true);
  await t.test('managed readiness never invents missing or changed custody and cannot write authority',async()=>{
    const before=await counts();const unknown={...scope,custodyId:randomUUID()};
    const status=await serviceReadiness(service,unknown);
    assert.equal(status.ok,true);assert.equal(status.ownerReviewReady,false);assert.equal(status.tradingAuthorized,false);
    assert.equal((await preflight(service,unknown)).ok,false);
    assert.ok(waitingForCustody(status));
    assert.equal(waitingForCustody(await serviceReadiness(runtime,scope)),false);
    assert.equal(waitingForCustody(await serviceReadiness(service,scope)),false);
    const standby=standbyApp(service,unknown).listen(0,'127.0.0.1');
    await once(standby,'listening');
    try{
      const base='http://127.0.0.1:'+(standby.address() as AddressInfo).port;
      const response=await fetch(base+'/healthz');
      const health=await response.json() as Record<string,unknown>;
      assert.equal(response.status,200);
      assert.equal(health.standby,true);
      for(const key of ['ownerReviewReady','heldEditorReady','portalReady','reviewRecorded','tradingAuthorized'])
        assert.equal(health[key],false);
      assert.equal((await fetch(base+'/healthz',{headers:{forwarded:'for=127.0.0.1'}})).status,403);
      for(const route of ['confirm','preview','revoke','held-stake/confirm','policy/confirm'])
        assert.equal((await fetch(base+'/rounding/direct/owner/'+route,{method:'POST'})).status,404);
    }finally{standby.close();await once(standby,'close');}
    const controller=new AbortController();
    const wait=awaitOwnerScope(service,unknown,0,status,controller.signal);
    const cancel=setTimeout(()=>controller.abort(),500);
    try{await assert.rejects(wait,{name:'AbortError'});}finally{clearTimeout(cancel);}
    const drift={...scope,binding:{...scope.binding,issuerRevision:'e'.repeat(40)}};
    assert.equal((await serviceReadiness(service,drift)).ownerReviewReady,false);
    assert.equal((await preflight(service,drift)).ok,false);assert.deepEqual(await counts(),before);
    assert.equal((await serviceReadiness(runtime,scope)).ok,false,'worker DB role cannot pass issuer readiness');
  });
  const pair=await generateKeyPair("RS256");
  const keys=createLocalJWKSet({keys:[{...await exportJWK(pair.publicKey),alg:"RS256",use:"sig"}]});
  const sign=(sub:string,aal="aal2",exp="60s")=>new SignJWT({aal,role:"authenticated"})
    .setProtectedHeader({alg:"RS256"}).setIssuer(origin+"/auth/v1").setAudience("authenticated")
    .setSubject(sub).setIssuedAt().setExpirationTime(exp).sign(pair.privateKey);
  const token=await sign(owner),other=await sign(actor);
  const app=reviewApp(service,scope,keys);mountPrivateReadiness(app,service,scope);
  const server=app.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{server.close();await once(server,"close");});
  const url="http://127.0.0.1:"+(server.address() as AddressInfo).port+"/rounding/direct/owner/";
  const call=async(path:string,body:object,status:number,bearer=token)=>{
    const r=await fetch(url+path,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+bearer},
      body:JSON.stringify(body)});
    const value=await r.text();
    for(const hidden of [scope.custodyId,execution,verification,provider,bearer])assert.ok(!value.includes(hidden));
    const result=JSON.parse(value);
    assert.equal(r.status,status,result.reason);assert.equal(result.releaseAuthorized,false);assert.equal(result.tradingAuthorized,false);
    if(status!==200)assert.equal(result.reviewRecorded,false);
    return result;
  };
  await t.test('private health exposes no identity and proxy headers cannot authorize a read',async()=>{
   const health=new URL('/healthz',url);const before=await counts();const response=await fetch(health);
   assert.equal(response.status,200);const status=await response.json() as Record<string,unknown>;assert.equal(status.ok,true);assert.equal(status.ownerReviewReady,true);
   assert.equal(status.tradingAuthorized,false);assert.equal(status.reviewRecorded,false);
   const raw=JSON.stringify(status);for(const secret of [scope.custodyId,owner,account,execution,verification,provider])assert.ok(!raw.includes(secret));
   for(const headers of [{'x-forwarded-for':'127.0.0.1'},{forwarded:'for=127.0.0.1'}])assert.equal((await fetch(health,{headers})).status,403);
   assert.equal((await fetch(health+'?owner=foreign')).status,403);assert.deepEqual(await counts(),before);
  });
  const lookup={accountId:account};
  const preview=async()=>{
    let view=await call("preview",lookup,200);
    if(view.previewUntilMs-Date.now()<2000){
      await new Promise(resolve=>setTimeout(resolve,Math.max(0,view.previewUntilMs-Date.now()+20)));
      view=await call("preview",lookup,200);
    }
    assert.equal(view.reason,"owner_decision_required");assert.equal(view.owner,owner);assert.equal(view.reviewRecorded,false);
    assert.equal(view.diagnosticDigest,retainedDiagnostic.receiptDigest);assert.equal(view.documentationPolicyDigest,policyDigest);
    return {accountId:account,previewDigest:view.previewDigest,documentationPolicyDigest:policyDigest,
      diagnosticDigest:view.diagnosticDigest,confirmation:OWNER_APPROVE_DIRECT,expiresAtMs:Date.now()+60000};
  };
  const read=createDirectRoundingRegistry(runtime,owner);
  await t.test("the only ADMIN is a different user and cannot preview or decide for this account",async()=>{
    assert.equal((await admin.query("SELECT count(*) FROM private.role_assignments")).rows[0].count,"1");
    const ordinary=await previewDirectReview(runtime,owner,lookup);
    assert.equal(ordinary.reason,"owner_decision_required");
    assert.equal((await previewDirectReview(runtime,actor,lookup)).ok,false);
    for(const invalid of ["fake",await sign(owner,"aal1"),await sign(owner,"aal2","-10s")])await call("preview",lookup,401,invalid);
    await call("preview",lookup,403,other);
    await call("preview",{accountId:"strata-account-"+"d".repeat(24)},403);
    const request=await preview();
    await call("confirm",request,403,other);
    await call("confirm",{...request,accountId:"strata-account-"+"d".repeat(24)},403);
    await assert.rejects(runtime.query(gateSql,[scope.custodyId,scope.binding,owner,account,null]),{code:"42501"});
    await zero();
  });
  await t.test("forged fields, independent confirmation, stale digest and expiry are rejected",async()=>{
    const request=await preview();
    for(const change of [{owner},{reviewer:actor},{provenance:"OWNER_APPROVED"},{receipt:retainedDiagnostic},
      {confirmation:"I_INDEPENDENTLY_APPROVE_DIRECT_ACCOUNT_ROUNDING_UNDER_REVIEWED_DOCUMENTATION_V1"},{confirmation:""},{releaseSha:"d".repeat(40)},
      {diagnosticDigest:sha256("untrusted")},{documentationPolicyDigest:sha256("stale")},
      {previewDigest:sha256("stale")},{expiresAtMs:Date.now()-1},{expiresAtMs:Date.now()+7200001}]){
      await call("confirm",{...request,...change},403);
    }
    await zero();
  });
  await t.test("uncommissioning, expired binding, revoked or changed signers and new build deny confirmation",async()=>{
    const request=await preview();
    for(const [change,restore] of [
      ["UPDATE public.v13_production_account SET commissioned=false","UPDATE public.v13_production_account SET commissioned=true"],
      ["UPDATE private.kalshi_connection_credentials SET verified_at=now()+interval '1 hour'","UPDATE private.kalshi_connection_credentials SET verified_at=now()"],
      ["UPDATE private.kalshi_connection_credentials SET revoked_at=now()","UPDATE private.kalshi_connection_credentials SET revoked_at=null"],
      ["UPDATE private.kalshi_connection_credentials SET provider_connection_id=gen_random_uuid()","UPDATE private.kalshi_connection_credentials SET provider_connection_id='"+provider+"'"],
      ["UPDATE private.kalshi_connection_credentials SET key_fingerprint=repeat('f',64) WHERE role='verification'",
        "UPDATE private.kalshi_connection_credentials SET key_fingerprint='"+verification+"' WHERE role='verification'"],
      ["UPDATE private.strata_direct_review_custody_v1 SET configured_at=now()-interval '1 hour',valid_until=now()-interval '1 second'",
        "UPDATE private.strata_direct_review_custody_v1 SET configured_at=now(),valid_until=now()+interval '1 hour'"],
    ]){
      await admin.query(change!);
      try{await call("confirm",request,403);
        if(change!.includes('strata_direct_review_custody_v1')){
         const status=await serviceReadiness(service,scope);assert.equal(status.ok,true);assert.equal(status.ownerReviewReady,false);
         assert.equal((await preflight(service,scope)).ok,false);await zero();
        }
      }finally{await admin.query(restore!);}
    }
    // Even restoring the original keys does not revalidate a preview from before reverification.
    await call("confirm",request,403);
    assert.equal((await preflight(service,{...scope,binding:{...scope.binding,issuerRevision:"d".repeat(40)}})).ok,false);
    await zero();
  });
  await t.test("failed registry publication rolls back the audit insert",async()=>{
    const request=await preview();
    await admin.query("ALTER POLICY registry_insert ON private.strata_direct_rounding_authority WITH CHECK (false)");
    try{await call("confirm",request,403);}finally{
      await admin.query(`ALTER POLICY registry_insert ON private.strata_direct_rounding_authority WITH CHECK (
        (state='APPROVED' AND review_provenance='OWNER_APPROVED') OR (state='REVOKED' AND review_provenance='OWNER_REVOKED'))`);
    }
    await zero();
  });
  await t.test("one explicit approval is auditable, expires, resists replay and is read only by the owner scope",async()=>{
    assert.equal(await read(account),null);
    const request=await preview();
    const result=await call("confirm",request,200);
    assert.equal(result.provenance,"OWNER_APPROVED");assert.equal(result.generation,1);assert.equal(result.reviewRecorded,true);
    await call("confirm",request,403);
    const row=(await admin.query(`SELECT a.reviewed_by_user_id,a.review_provenance,a.review_record_digest,b.review_bytes
      FROM private.strata_direct_rounding_authority a JOIN private.strata_direct_rounding_review_audit b
      USING(account_id,scope_generation,review_record_digest)`)).rows[0];
    assert.equal(row.reviewed_by_user_id,owner);assert.equal(row.review_provenance,"OWNER_APPROVED");
    assert.equal(sha256(row.review_bytes),result.reviewDigest);
    const audit=JSON.parse(row.review_bytes);
    assert.equal(audit.provenance,"OWNER_APPROVED");assert.equal(audit.evidence.owner,owner);
    assert.equal(audit.evidence.reviewer,undefined);assert.equal(audit.evidence.serviceBinding.diagnostic.receiptDigest,request.diagnosticDigest);
    assert.equal((await read(account))?.scopeGeneration,1);
    assert.equal(await createDirectRoundingRegistry(runtime,actor)(account),null);
    assert.equal(await createDirectRoundingRegistry(runtime,owner,()=>request.expiresAtMs)(account),null);
    const actual=(await runtime.query(DIRECT_ROUNDING_AUTHORITY_SQL,[account,owner])).rows[0];
    for(const change of [{independent_review:true},{review_provenance:null},{provider:randomUUID()},
      {documentation_policy_digest:sha256("changed")},{verification_fingerprint:sha256("untrusted")}]){
      assert.equal(await createDirectRoundingRegistry({query:async()=>({rows:[{...actual,...change}]})},owner)(account),null);
    }
    await assert.rejects(runtime.query("UPDATE private.strata_direct_rounding_authority SET state='REVOKED'"),{code:"42501"});
    assert.deepEqual(await counts(),{records:1,audits:1});
  });
  await t.test("owner revocation writes a second immutable audit and suppresses the approval",async()=>{
    const {expiresAtMs:_,...request}=await preview();
    const revoke={...request,confirmation:OWNER_REVOKE_DIRECT};
    await call("revoke",revoke,403,other);
    assert.ok(await read(account));
    const result=await call("revoke",revoke,200);
    assert.equal(result.provenance,"OWNER_REVOKED");assert.equal(result.generation,2);
    assert.equal(await read(account),null);
    await call("revoke",revoke,403);
    const states=await admin.query("SELECT state,review_provenance FROM private.strata_direct_rounding_authority ORDER BY scope_generation");
    assert.deepEqual(states.rows,[{state:"REVOKED",review_provenance:"OWNER_APPROVED"},{state:"REVOKED",review_provenance:"OWNER_REVOKED"}]);
    assert.deepEqual(await counts(),{records:2,audits:2});
  });
});
