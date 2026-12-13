import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createLocalJWKSet,exportJWK,generateKeyPair,SignJWT} from "jose";
import {verifySupabaseAccessToken} from "./supabaseAuth";
import {pool,type Pool} from "@workspace/db";
import {signStandingFeeModel,consentStandingFeeDelegation,inspectStandingFeeReadiness,
  revokeStandingFeeDelegation,revokeStandingFeeModel,STANDING_OWNER_CONFIRM} from "./apiFeeStandingDelegation";
import {MODEL_UNTIL_REVOKED,OWNER_UNTIL_REVOKED} from "./reviewedApiStandingTerms";
import {PDF_FREE_API_RATE_REVIEW_DECISION_SHA256 as digest} from "./apiFeeRateReference";
import {verifyReviewedApiFeeSourceStage} from "./apiFeeSourceStage";
import {verifyReviewedProtectiveExitFeeAuthority} from "./reviewedProtectiveExitFee";

type Scope={owner:string;reviewer:string;grant:string;account:string;policyHash:string;sha:string};
const ticker="KXBTC15M-26OCT25T2000";
const probe=async(age=0)=>({
  ok:true,reason:"live_series_event_fee_metadata_verified_read_only",
  series:"KXBTC15M",exchangeIndex:2,feeType:"quadratic",feeMultiplier:"1",
  pdfProvenanceApproved:false,ownerPolicyApproved:false,commissioningApproved:false,tradingEnabled:false,
  marketTicker:ticker,eventTicker:ticker,metadataDigest:"b".repeat(64),liveVerifiedAt:new Date(Date.now()-age).toISOString(),
} as never);

export async function seedScopedReviewedTerms(setup:Pool,s:Scope) {
 const url=process.env.DATABASE_URL;
 assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
 assert.equal(process.env.STRATA_TEST_REVIEWED_SCOPE,"true");
 assert.ok(url&&url===process.env.V13_DISPOSABLE_DATABASE_URL&&
  /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
 await setup.query(readFileSync("../../docs/qualification/reviewed-api-fee-standing-v2.sql","utf8"));
 await setup.query("CREATE ROLE strata_fee_scope_test LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION; GRANT strata_api_runtime TO strata_fee_scope_test");
 const dsn=new URL(url);dsn.username="strata_fee_scope_test";
 const NativePool=pool.constructor as new(config:{connectionString:string;max:number})=>Pool;
 const runtime=new NativePool({connectionString:dsn.toString(),max:2});
 const deps={db:runtime as never,sha:()=>s.sha,probe:async()=>probe()};
 const pair=await generateKeyPair("RS256");
 const keys=createLocalJWKSet({keys:[{...await exportJWK(pair.publicKey),alg:"RS256",use:"sig"}]});
 const supabaseUrl="https://fixture.invalid";
 const actor=async(id:string,aal="aal2")=>verifySupabaseAccessToken(await new SignJWT({aal})
   .setProtectedHeader({alg:"RS256"}).setSubject(id).setIssuer(supabaseUrl+"/auth/v1")
   .setAudience("authenticated").setExpirationTime("1m").sign(pair.privateKey),{keys,supabaseUrl});
 await assert.rejects(actor(s.owner,"aal1"),/aal/);
 const reviewer=await actor(s.reviewer),owner=await actor(s.owner);
 const sign={confirmation:MODEL_UNTIL_REVOKED,expectedSha:s.sha,rateDecisionDigest:digest,
  evidenceUrl:"https://kalshi.com/docs/kalshi-fee-schedule.pdf",evidenceSha256:"c".repeat(64),
  note:"SYNTHETIC DISPOSABLE TEST ONLY. This is not a human attestation or production evidence. ".repeat(2)};
 try{
   assert.equal((await signStandingFeeModel(s.reviewer,sign,deps)).ok,false);
   process.env.STRATA_REVIEWED_API_STANDING_SHA=s.sha;
   assert.equal((await signStandingFeeModel(s.owner,sign,deps)).ok,false);
   assert.equal((await signStandingFeeModel(s.reviewer,{...sign,expectedSha:"bad"},deps)).ok,false);
   assert.equal((await signStandingFeeModel(s.reviewer,sign,{...deps,probe:async()=>probe(60000)})).ok,false);
   const signed=await signStandingFeeModel(reviewer.subject,sign,deps);
   assert.ok(signed.ok,signed.reason);assert.equal(signed.tradingAuthorized,false);assert.equal(signed.untilRevoked,true);
   const model=String(signed.modelId);
   assert.equal((await signStandingFeeModel(s.reviewer,sign,deps)).ok,false);
   const consent={confirmation:OWNER_UNTIL_REVOKED,expectedSha:s.sha,expectedPolicyHash:s.policyHash,
     grantId:s.grant,modelId:model,rateDecisionDigest:digest};
   const ready=await inspectStandingFeeReadiness(s.owner,deps);
   assert.ok(ready.ok,ready.reason);assert.equal(ready.modelId,model);assert.equal(ready.modelUntilRevoked,true);
   assert.equal(ready.policyHash,s.policyHash);assert.equal(ready.bootstrapGrantId,s.grant);
   assert.equal((await consentStandingFeeDelegation(s.reviewer,consent,deps)).ok,false);
   for(const invalid of [{confirmation:STANDING_OWNER_CONFIRM},{expectedPolicyHash:"b".repeat(64)},
     {expectedSha:"wrong"},{rateDecisionDigest:"a".repeat(64)}]){
    assert.equal((await consentStandingFeeDelegation(s.owner,{...consent,...invalid},deps)).ok,false);
   }
   const chosen=await consentStandingFeeDelegation(owner.subject,consent,deps);
   assert.ok(chosen.ok,chosen.reason);assert.equal(chosen.tradingAuthorized,false);assert.equal(chosen.untilRevoked,true);
   const delegation=String(chosen.delegationId);
   assert.equal((await consentStandingFeeDelegation(s.owner,consent,deps)).ok,false);
   await assert.rejects(setup.query("UPDATE private.strata_api_fee_standing_delegations SET valid_until=now()+interval '1 day' WHERE delegation_id=$1",[delegation]),/standing_decision_immutable/);
   await assert.rejects(setup.query("UPDATE private.strata_api_fee_standing_models SET evidence_note=repeat('X',155) WHERE model_id=$1",[model]),/standing_decision_immutable/);
   await assert.rejects(setup.query("UPDATE private.strata_api_fee_standing_delegations SET lease_expires_at=now()+interval '1 hour' WHERE delegation_id=$1",[delegation]),/standing_observation_out_of_bounds/);
   const current=await setup.query("SELECT expires_at>now() AS current FROM private.strata_api_fee_source_grants WHERE grant_id=$1",[s.grant]);
   assert.equal(current.rows[0].current,true);
   delete process.env.STRATA_REVIEWED_API_STANDING_SHA;
   const latched=await verifyReviewedApiFeeSourceStage(owner.subject,"ORDER_ENTRY","strata-api-reviewed://kxbtc15m/"+s.grant,ticker,deps);
   assert.equal(latched.ok,false,"no bootstrap fallback after enrolment");
   process.env.STRATA_REVIEWED_API_STANDING_SHA=s.sha;
   return {model,delegation};
 }finally{await runtime.end();}
}

export async function verifyScopedReviewedStop(runtime:Pool,owner:string,reviewer:string,account:string,
 grant:string,sha:string){
 assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
 const source="strata-api-reviewed://kxbtc15m/"+grant;
 const deps={db:runtime as never,sha:()=>sha,probe:async()=>probe()};
 const check=(age=0,release=sha)=>verifyReviewedApiFeeSourceStage(owner,"ORDER_ENTRY",source,ticker,
    {...deps,probe:async()=>probe(age),sha:()=>release});
 const status=await inspectStandingFeeReadiness(owner,deps);
 assert.ok(status.ok,status.reason);
 assert.equal(status.delegationUntilRevoked,true);assert.equal(status.modelUntilRevoked,true);
 const close={delegationId:status.delegationId,confirmation:"REVOKE_MY_STANDING_FEE_DELEGATION",reason:"Disposable review only"};
 const withdraw={modelId:status.modelId,confirmation:"REVOKE_REVIEWED_STANDING_FEE_MODEL",reason:"Disposable review only"};
 assert.equal((await check(60000)).ok,false);
 assert.equal((await check(0,"c".repeat(40))).ok,false);
 delete process.env.STRATA_REVIEWED_API_STANDING_SHA;
 assert.equal((await check()).ok,false);
 process.env.STRATA_REVIEWED_API_STANDING_SHA=sha;
 const current=await check();assert.ok(current.ok,current.reason);
 const protectedFee=await verifyReviewedProtectiveExitFeeAuthority(owner,account,sha,runtime);
 assert.ok(protectedFee.ok,protectedFee.reason);assert.ok(Number.isFinite(protectedFee.validForMs));
 assert.equal((await revokeStandingFeeDelegation(reviewer,close,deps)).ok,false);
 assert.equal((await revokeStandingFeeModel(owner,withdraw,deps)).ok,false);
 // The wire transaction holds both decisions until it releases its locks.
 const holder=await runtime.connect();
 try{
  await holder.query("BEGIN");
  const checked=await verifyReviewedApiFeeSourceStage(owner,"ORDER_ENTRY",source,ticker,{...deps,db:holder});
  assert.ok(checked.ok,checked.reason);
  const competing=await runtime.connect();
  try{
   await competing.query("BEGIN");await competing.query("SET LOCAL lock_timeout='100ms'");
   await assert.rejects(competing.query("UPDATE private.strata_api_fee_standing_models SET revoked_at=now() WHERE model_id=$1",[status.modelId]),{code:"55P03"});
   await competing.query("ROLLBACK");await competing.query("BEGIN");await competing.query("SET LOCAL lock_timeout='100ms'");
   await assert.rejects(competing.query("UPDATE private.strata_api_fee_standing_delegations SET revoked_at=now() WHERE delegation_id=$1",[status.delegationId]),{code:"55P03"});
  }finally{await competing.query("ROLLBACK");competing.release();}
 }finally{await holder.query("ROLLBACK");holder.release();}
 const revoked=await revokeStandingFeeDelegation(owner,close,deps);assert.ok(revoked.ok,revoked.reason);
 assert.equal((await check()).ok,false);
 assert.equal((await verifyReviewedProtectiveExitFeeAuthority(owner,account,sha,runtime)).ok,false);
 const retired=await revokeStandingFeeModel(reviewer,withdraw,deps);assert.ok(retired.ok,retired.reason);
 assert.equal((await check()).ok,false);
 console.log("STRATA_REVIEWED_SCOPE_PASS",JSON.stringify({owner:true,reviewer:true,staleClosed:true,pinClosed:true,
   revokedClosed:true,immutable:true,dispatchLocks:true,aal1Rejected:true,bootstrapClosed:true,unchangedScopeDays:31,orders:0}));
}
