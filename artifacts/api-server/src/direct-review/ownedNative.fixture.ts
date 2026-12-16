import assert from "node:assert/strict";
import {Pool} from "pg";
import {once} from "node:events";
import {request} from "node:http";
import type {AddressInfo} from "node:net";
import {randomUUID} from "node:crypto";
import {createLocalJWKSet,exportJWK,generateKeyPair,SignJWT} from "jose";
import {stagedService} from "./stagedService";
import {configuration} from "./config";
import {preflight,reviewApp} from "./service";
import {checkIssuerRoles} from "./preflight";
import {OWNER_APPROVE_DIRECT,OWNER_REVOKE_DIRECT} from "./decision";
import {createDirectRoundingRegistry} from "../lib/strata/directRoundingRegistry";
import {retainedDiagnostic,sha256} from "../lib/strata/directRoundingReviewEvidence";

// No mock registry, issuer identity override or direct approval INSERT.
// This client may talk only to a throwaway private HTTP listener on loopback.
export async function primeDisposableOwner(setup:Pool,worker:Pool,owner:string,account:string,revision:string){
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
  const url=process.env.V13_DISPOSABLE_DATABASE_URL!;
  assert.ok(url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
  assert.equal(retainedDiagnostic.deploymentId,"10000000-0000-4000-8000-000000000001");
  assert.equal(process.env.STRATA_COMBINED_FIXTURE_SHA,revision);
  const slot=randomUUID(),source=process.env.STRATA_FIXTURE_ISSUER_DIGEST??sha256("fixture source");
  const {scope}=configuration({NODE_ENV:"production",RAILWAY_PROJECT_ID:stagedService.projectId,
    RAILWAY_GIT_COMMIT_SHA:revision,RAILWAY_ENVIRONMENT_ID:stagedService.environmentId,
    RAILWAY_SERVICE_ID:stagedService.serviceId,STRATA_DIRECT_REVIEW_CUSTODY_ID:slot,
    STRATA_DIRECT_REVIEW_SUPABASE_ORIGIN:stagedService.authIssuer.replace("/auth/v1",""),
    STRATA_DIRECT_REVIEW_DB_PASSWORD:"no-credential"},{revision,dirty:false,sourceSha256:source},"--preflight");
  // This suite qualifies the worker handoff. The exact managed role DDL
  // and binding plan run separately under the non-superuser PG17 creator.
  await setup.query(`INSERT INTO private.strata_direct_review_custody_v1
    SELECT $1,$2,a.id,a.owner_user_id,a.kalshi_connection_id,e.provider_connection_id,
      e.key_fingerprint,v.key_fingerprint,clock_timestamp(),clock_timestamp()+interval '1 hour',null
    FROM public.v13_production_account a JOIN private.kalshi_connection_credentials e
      ON e.financial_account_id=a.kalshi_connection_id AND e.owner_user_id=a.owner_user_id AND e.role='restricted_execution'
    JOIN private.kalshi_connection_credentials v ON v.provider_connection_id=e.provider_connection_id
      AND v.owner_user_id=e.owner_user_id AND v.role='verification'
    WHERE a.id=$3 AND a.owner_user_id=$4 AND a.commissioned`,[slot,scope.binding,account,owner]);
  const dsn=new URL(url);dsn.username="strata_direct_review_service";
  const db=new Pool({connectionString:dsn.href,max:1});
  const kp=await generateKeyPair("RS256");
  const keys=createLocalJWKSet({keys:[{...await exportJWK(kp.publicKey),use:"sig",alg:"RS256"}]});
  const token=await new SignJWT({aal:"aal2",role:"authenticated"}).setProtectedHeader({alg:"RS256"})
    .setSubject(owner).setIssuer(scope.binding.authIssuer).setAudience("authenticated")
    .setIssuedAt().setExpirationTime("60s").sign(kp.privateKey);
  const server=reviewApp(db,scope,keys).listen(0,"127.0.0.1");
  await once(server,"listening");
  try{
    const probe=await db.connect();
    try{
      await probe.query("BEGIN READ ONLY");
      assert.equal(await checkIssuerRoles(probe),true,"owner_fixture_privilege_mismatch");
      const preview=await probe.query("SELECT private.strata_direct_review_gate_v1($1,$2,NULL,NULL,NULL) IS NOT NULL AS matched",
        [slot,scope.binding]);
      assert.equal(preview.rows[0].matched,true,"owner_fixture_binding_mismatch");
    }finally{await probe.query("ROLLBACK");probe.release();}
    const check=await preflight(db,scope);assert.ok(check.ok,check.reason);
    const post=(action:string,body:object)=>new Promise<Record<string,any>>((resolve,reject)=>{
      const req=request({host:"127.0.0.1",port:(server.address() as AddressInfo).port,method:"POST",
        path:"/rounding/direct/owner/"+action,headers:{authorization:"Bearer "+token,"content-type":"application/json"}},
      res=>{let content="";res.setEncoding("utf8");res.on("data",s=>content+=s);
        res.on("end",()=>{if(res.statusCode!==200)return reject(Error("fixture_owner_"+action+"_denied"));
          resolve(JSON.parse(content));});});
      req.on("error",reject);req.end(JSON.stringify(body));
    });
    let v=await post("preview",{accountId:account});
    if(v.previewUntilMs<Date.now()+1000){
      await new Promise(r=>setTimeout(r,1050));v=await post("preview",{accountId:account});
    }
    assert.equal(v.reviewRecorded,false);
    assert.equal(await createDirectRoundingRegistry(worker,owner)(account),null);
    const result=await post("confirm",{accountId:account,confirmation:OWNER_APPROVE_DIRECT,
      previewDigest:v.previewDigest,documentationPolicyDigest:v.documentationPolicyDigest,
      diagnosticDigest:v.diagnosticDigest,expiresAtMs:Date.now()+60000});
    assert.equal(result.provenance,"OWNER_APPROVED");assert.equal(result.releaseAuthorized,false);
    assert.equal(result.tradingAuthorized,false);
    if(process.env.STRATA_FIXTURE_POLICY_SUCCESSOR==="true"){
      // Preserve real historical and revoked synthetic receipts. A live
      // legacy grant must never be carried into a successor rehearsal.
      assert.equal(process.env.STRATA_FIXTURE_FEE_WINDOW,"5000");
      const revoke=await post("preview",{accountId:account});
      const closed=await post("revoke",{accountId:account,confirmation:OWNER_REVOKE_DIRECT,
        previewDigest:revoke.previewDigest,documentationPolicyDigest:revoke.documentationPolicyDigest,
        diagnosticDigest:revoke.diagnosticDigest});
      assert.equal(closed.provenance,"OWNER_REVOKED");assert.equal(closed.tradingAuthorized,false);
      assert.equal(await createDirectRoundingRegistry(worker,owner)(account),null);
    }
  }finally{server.close();await once(server,"close");await db.end();}
  return scope;
}
export async function issueDisposableOwnerDecision(setup:Pool,worker:Pool,owner:string,account:string,revision:string){
  const scope=await primeDisposableOwner(setup,worker,owner,account,revision);
  if(process.env.STRATA_TEST_CONTROLLED_RUN==="true"){
    const {qualifyOwnerRun}=await import("./controlledNative.fixture");
    return qualifyOwnerRun(setup,worker,owner,account,scope);
  }
  return async()=>{
    assert.equal((await createDirectRoundingRegistry(worker,owner)(account))?.scopeGeneration,1);
    const rows=await setup.query(`SELECT a.review_provenance AS origin,a.owner_user_id=a.reviewed_by_user_id AS own,
        b.review_bytes::jsonb#>>'{evidence,serviceBinding,issuerRevision}' AS revision
      FROM private.strata_direct_rounding_authority a JOIN private.strata_direct_rounding_review_audit b
      USING(account_id,scope_generation,review_record_digest) WHERE a.account_id=$1`,[account]);
    assert.deepEqual(rows.rows,[{origin:"OWNER_APPROVED",own:true,revision}]);
  };
}
