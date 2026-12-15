import {verifyReviewedProtectiveExitFee,verifyReviewedProtectiveExitFeeAuthority} from "./reviewedProtectiveExitFee";
import {V13_CHAMPION_PARAMETER_SET,V13_CHAMPION_PARAMETER_HASH} from "@workspace/v13-strategy";
import test from "node:test";
import {generateKeyPairSync,createPublicKey,verify,constants,Sign} from "node:crypto";
import assert from "node:assert/strict";
import {dispatchReviewedProtectiveExitOnce,isDurableProtectiveExitNoSend} from "./ownerFeeEmergencyExitSignedDispatch";
import {readAuthenticatedProtectiveExitOutcome} from "./ownerFeeEmergencyExitAuthenticatedRecovery";
import type {IocRecoveryObservation} from "./ownerFeeEmergencyExitReconcile";

const OWNER="11111111-1111-4111-8111-111111111111";
const RES="22222222-2222-4222-8222-222222222222";
const CID="v13p-33333333-3333-4333-8333-333333333333";
const MARKET="KXBTC15M-26OCT161945-45";
const o={
 ticker:MARKET,client_order_id:CID,side:"ask",count:"2.00",price:"0.5500",
 time_in_force:"immediate_or_cancel",self_trade_prevention_type:"taker_at_cross",
 post_only:false,reduce_only:true,subaccount:1,exchange_index:2,
};
const signingKey=generateKeyPairSync("rsa",{modulusLength:2048}).privateKey.export({format:"pem",type:"pkcs8"}).toString();
const identity={ownerId:OWNER,accountId:"owner-execution-2",
 reservationId:RES,material:{keyId:"ephemeral-regression-only",privateKey:signingKey},
 order:o,lease:{holderId:"worker-1",fencingToken:8}};
function harness(input:{fill?:string;receipt?:boolean;denyLock?:boolean;fee?:boolean;
 marker?:boolean;reject?:boolean;badHistory?:boolean;rawSigned?:boolean;postReadRefusal?:"typed"|"raw";
 finalRows?: "wrong_identity"|"duplicate"|"query_error";
 resampleAgeMs?:number;lockedReadDelayMs?:number;
 invalidFinalSetup?:boolean;finalCommitRolledBack?:boolean;failPersist?:boolean;missingPersistenceProof?:boolean;failCommit?:boolean;commitDelayMs?:number;reservationAgeMs?:number;heartbeatAgeMs?:number;finalize?:boolean;leaseChanged?:boolean;finalizeFail?:string;secondFeeRejected?:boolean;secondFeeThrows?:boolean;clientOrderId?:string;reservationId?:string;initialPosition?:string;sourceAgeMs?:number;sourceProviderAgeMs?:number;directCustody?:"valid"|"invalid"|"expired";directCustodyDelayMs?:number;releaseRemainingMs?:unknown;standing?:boolean;revokedStanding?:boolean;realFee?:boolean;count?:string;side?:"ask"|"bid"}={}){
 const clientId=input.clientOrderId??CID,reservationId=input.reservationId??RES,count=input.count??"2.00",side=input.side??"ask";
 const calls:{fee:number;mark:number;post:number;read:number;releases:number;sql:string[]}={
   fee:0,mark:0,post:0,read:0,releases:0,sql:[],
 };
 let consumed=false;let monotonic=0;
 const receipt={httpStatus:201,order_id:"order-1",client_order_id:clientId,
  fill_count:input.fill??"1.00",remaining_count:
    (Number(count)-Number(input.fill??"1.00")).toFixed(2),
  ts_ms:1792200000000};
 const db={connect:async()=>({query:async (sql:string)=>{
  calls.sql.push(sql);
  if(sql==="BEGIN; SET LOCAL lock_timeout='750ms'; SET LOCAL statement_timeout='12000ms'")
   return (input.invalidFinalSetup?[{command:"BEGIN"},{command:"SET"}]:
    [{command:"BEGIN"},{command:"SET"},{command:"SET"}]) as never;
  if(sql.startsWith("SELECT release_id FROM private.strata_standing_execution_reviews"))return {rows:input.standing?[{release_id:"standing"}]:[]};
  if(sql.startsWith("SELECT r.release_id"))return {rows:input.standing&&!input.revokedStanding?[{release_id:"standing"}]:[]};
  if(sql.includes("AS intent_id"))return {rows:input.finalize?[{reservation_id:reservationId,intent_id:"exit-intent"}]:[]};
  if(sql.startsWith("SELECT id FROM public.v13_production_account"))return {rows:input.finalize?[{id:identity.accountId}]:[]};
  if(sql.startsWith("SELECT execution_account_id FROM private.kalshi_account_worker_lease"))return {rows:input.finalize&&!input.leaseChanged?[{execution_account_id:identity.accountId}]:[]};
  if(sql.startsWith("INSERT INTO private.strata_protective_exit_local_no_send")){
   if(input.finalizeFail==="insert")throw Error("audit unavailable");return {rows:[{reservation_id:reservationId}]};
  }
  if(sql.startsWith("UPDATE public.v13_production_intent SET state='BLOCKED'")){
   if(input.finalizeFail==="intent")return {rows:[]};return {rows:[{id:"exit-intent"}]};
  }
  if(sql.startsWith("UPDATE private.strata_emergency_exit_reservations SET state='VOID'")){
   if(input.finalizeFail==="reservation")return {rows:[]};return {rows:[{reservation_id:reservationId}]};
  }
  if(sql==="COMMIT"&&input.finalizeFail==="commit"&&calls.sql.some(x=>x.startsWith("INSERT INTO private.strata_protective_exit_local_no_send")))throw Error("finalize acknowledgement lost");
  if(sql==="COMMIT")monotonic+=input.commitDelayMs??0;
  if(sql==="COMMIT"&&input.failCommit)throw Error("commit_acknowledgement_lost");
  if(sql==="COMMIT")return {rows:[],command:input.finalCommitRolledBack||
   (input.finalizeFail==="rollback_tag"&&calls.sql.some(x=>x.startsWith("INSERT INTO private.strata_protective_exit_local_no_send")))?"ROLLBACK":"COMMIT"};
  const resample=sql.startsWith("/* protective_final_clock_resample */ ");
  if(sql.startsWith("SELECT r.reservation_id")||resample){
   if(!resample)monotonic+=input.lockedReadDelayMs??0;
   assert.doesNotMatch(sql,/private\.strata_owner_sha_approvals oa/);
   assert.match(sql,/private\.strata_protective_exit_release v/);
   assert.match(sql,/v\.independent_reviewer_id<>a\.owner_user_id/);
   assert.match(sql,/v\.operator_approver_id<>v\.independent_reviewer_id/);
   assert.match(sql,/r\.state='UNKNOWN'/);
   assert.match(sql,/a\.minimum_exit_micros <= \$11::bigint/);
   assert.match(sql,/FOR SHARE OF r,a,g,w,pos/);
   assert.match(sql,/r\.order_digest=\$12::text/);
   assert.ok(sql.includes('private.strata_exit_request_quantity_hundredths(i.request)=$8::bigint'));
   assert.ok(sql.includes("i.request->>'side'=$7"));
   assert.ok(sql.includes("i.request->>'limitMicros'=$11::text"));
   assert.ok(sql.includes('FOR SHARE OF r,a,g,w,pos,i,p'));

   assert.match(sql,/w\.credential_fingerprint=\$13::text/);
   if(input.finalRows==="query_error")throw Object.assign(Error("synthetic lock timeout"),{code:"55P03"});
   if(input.denyLock)return {rows:[]};
   const row={reservation_id:input.finalRows==="wrong_identity"?"different-reservation":reservationId,reservation_age_ms:input.reservationAgeMs??0,heartbeat_age_ms:input.heartbeatAgeMs??0,
    max_quote_age_ms:5000,source_age_ms:(resample?input.resampleAgeMs:input.sourceAgeMs)??0,
    release_remaining_ms:'releaseRemainingMs' in input?input.releaseRemainingMs:60000,
    parent_id:'held-parent',owned_evaluation:{...(input.directCustody?{sourceDirectHeldId:'direct-source'}:{sourcePaperEvaluationId:'source'}),source:{id:input.directCustody?'direct-source':'source',market_ticker:MARKET,account_id:identity.accountId,owner_user_id:OWNER,
     ...(input.directCustody?{evaluation_source:"direct_held_live_v1",execution_environment:"LIVE_OBSERVATION",
      original_oldest_ms:Date.parse('2026-11-03T00:00:00.000Z')-(input.sourceProviderAgeMs??0),
      market_close_ms:Date.parse('2026-11-03T00:15:00.000Z')}:{}),
     strategy_parameter_set_id:V13_CHAMPION_PARAMETER_SET.id,strategy_parameter_hash:V13_CHAMPION_PARAMETER_HASH,
     evaluated_at:'2026-11-03T00:00:00.000Z',feed_freshness:'current',btc_provider_age_ms:input.sourceProviderAgeMs??0,btc_receive_age_ms:0,market_age_ms:0}}};
   return {rows:input.finalRows==="duplicate"?[row,row]:[row]};
  }
  return {rows:[]};
 },release:()=>{calls.releases++}})};
 const authorityDb={query:async(sql:string)=>({rows:sql.includes('AS standing_history')?[{standing_history:false}]:[{grant_id:RES,legacy_valid:true,valid_for_ms:60000}]})};
 const run=()=>dispatchReviewedProtectiveExitOnce({...identity,reservationId,order:{...o,count,side,client_order_id:clientId},
   ...(input.resampleAgeMs!==undefined?{advisoryAttempt:{}}:{}),
   ...(input.directCustody?{directHeldSource:{assertExecutorBinding:()=>{},verifyHeldForFinalFence:async()=>{monotonic+=input.directCustodyDelayMs??0;return input.directCustody==='expired'?'brti_expired':input.directCustody==='valid';}} as never}:{})},{
   db,monotonicNow:()=>monotonic,verifyFee:(async()=>{
     calls.fee++;
     if(input.realFee)return verifyReviewedProtectiveExitFee(OWNER,identity.accountId,MARKET,{
      sha:()=>"a".repeat(40),db:authorityDb,readFee:async()=>({ok:true,marketTicker:MARKET,marketOpen:true,observedAtMs:Date.now(),fingerprint:'c'.repeat(64)}) as never});
     if(input.secondFeeThrows&&calls.fee===2)throw Error("SECRET read-only provider failure");
     const feeOk=input.fee!==false&&!(input.secondFeeRejected&&calls.fee===2);
     return {ok:feeOk,monetaryFeeAuthorized:feeOk,
      marketTicker:MARKET,reason:"verified"};
   }) as never,
   verifyFeeAuthority:input.realFee?async(owner,account,sha)=>verifyReviewedProtectiveExitFeeAuthority(owner,account,sha,authorityDb):undefined,
   mark:(async()=>{calls.mark++;
     if(input.marker===false||consumed)return {unknownRecorded:false};
     consumed=true;
     return {unknownRecorded:true,clientOrderId:clientId,
       mayRetry:false,transportAuthorized:false};
   }) as never,
   post:input.rawSigned?undefined:async()=>{
     // Kills/revocations must never wait on row locks across network I/O.
     assert.ok(calls.sql.includes("COMMIT"),"SQL commit must precede POST");
     assert.equal(calls.releases,1,"release account/kill/lease locks before POST");
     calls.post++;if(input.reject)throw Error("timed out");
     return input.receipt===false?null:receipt;
   },
   persistReconciled:async()=>({committed:input.failPersist!==true,commitState:input.missingPersistenceProof?undefined as never:input.failPersist?"UNKNOWN":"COMMITTED",freshnessVerified:input.missingPersistenceProof?undefined as never:input.failPersist!==true,mayRetry:false,tradingAuthorized:false,reason:"test"}),
   readAuthenticatedOutcome:async(selected,observed)=>{
    calls.read++;
    if(input.postReadRefusal==="raw")throw new Error("private upstream response");
    if(input.postReadRefusal==="typed")return readAuthenticatedProtectiveExitOutcome(selected,observed,
      {db:{query:async()=>({rows:[]})}});
    const filled=input.fill??"1.00";
    const initial=input.initialPosition??(side==="ask"?"3.00":"-3.00"),position=(Number(initial)+(side==="ask"?-1:1)*Number(filled)).toFixed(2);
    return {clientOrderId:clientId,marketTicker:MARKET,requestedCountFp:count,
     initialPositionFp:initial,observedPositionFp:position,
     positionMarketTicker:MARKET,reducingBookSide:side,
     completeExchangeHistory:true,exactMarketAndAccountMatched:true,
     orderAndFillHistoryMatched:input.badHistory!==true,isolatedPositionDelta:true,
     response:observed} satisfies IocRecoveryObservation;
   }
 });
 return {run,calls,elapsed:()=>monotonic,advance:(ms:number)=>{monotonic+=ms;}};
}
test("one committed UNKNOWN marker produces at most one signed IOC, even across repeated calls",async()=>{
 const h=harness();
 const first=await h.run();
 assert.equal(first.state,"RECONCILED");assert.equal(first.postAttempted,true);
 assert.equal(first.filledHundredths,"100");
 const again=await h.run();
 assert.equal(again.state,"BLOCKED");
 assert.equal(again.postAttempted,false);
 assert.equal(h.calls.post,1);assert.equal(h.calls.mark,2);
 assert.equal(h.calls.read,1);
 assert.equal(first.mayRetry,false);
 assert.equal(first.tradingAuthorized,false);
});
test("exact 0/partial/full IOC observations reconcile only after independent read",async()=>{
 for(const [fill,expected] of [["0.00","0"],["1.00","100"],["2.00","200"]] as const){
  const h=harness({fill}),r=await h.run();
  assert.equal(r.state,"RECONCILED");
  assert.equal(r.filledHundredths,expected);
  assert.equal(h.calls.post,1);
  assert.equal(h.calls.read,1);
  assert.equal(r.mayRetry,false);
 }
});
test("fail-closed before POST for missing fee evidence, durable marker, or final account/lease lock",async()=>{
 for(const options of [{fee:false},{marker:false},{denyLock:true}]){
   const h=harness(options),r=await h.run();
   assert.equal(r.postAttempted,false);
   assert.equal(h.calls.post,0);
   assert.equal(r.tradingAuthorized,false);
 }
});
test("uncertain network responses and unproven history remain UNKNOWN, never retryable",async()=>{
 for(const options of [{reject:true},{receipt:false},{badHistory:true}]){
   const h=harness(options),r=await h.run();
   assert.equal(r.state,"UNKNOWN");
   assert.equal(r.mayRetry,false);
   assert.equal(h.calls.post,1);
   await h.run(); assert.equal(h.calls.post,1);
 }
});
test("post-IOC read diagnostics preserve UNKNOWN and redact arbitrary failures",async()=>{
 for(const [postReadRefusal,stage] of [["typed","exit_recovery_baseline_not_unique"],["raw",undefined]] as const){
  const h=harness({postReadRefusal}),r=await h.run();
  assert.equal(r.postReadDiagnosticStage,stage);
  assert.equal(r.state,"UNKNOWN");assert.equal(r.postAttempted,true);
  assert.equal(r.mayRetry,false);assert.equal(r.tradingAuthorized,false);
  assert.equal(r.reason,"protective_exit_exchange_reconciliation_unavailable");
  assert(!JSON.stringify(r).includes("private upstream response"));
  await h.run();assert.equal(h.calls.post,1);
 }
});
test("unverified monetary fees deny before consuming an emergency reservation",async()=>{
 let n=0;
 const r=await dispatchReviewedProtectiveExitOnce(identity,{
  mark:(async()=>{n++;throw Error("unexpected");}) as never,
  verifyFee:(async()=>({ok:false,monetaryFeeAuthorized:false,reason:"fee_unavailable"})) as never
 });
 assert.equal(r.state,"BLOCKED");
 assert.equal(r.reason,"protective_exit_monetary_fees_unverified");
 assert.equal(n,0);
});
test("owner, scope and order identity are checked before all external side effects",async()=>{
 for(const order of [
  {...o,reduce_only:false},
  {...o,time_in_force:"good_till_canceled"},
  {...o,subaccount:0},
  {...o,side:"buy"},
  {...o,price:"bad"},
  {...o,ticker:"OTHER"},
 ]){
   let called=0;
   const result=await dispatchReviewedProtectiveExitOnce({...identity,order},{
     verifyFee:(async()=>{called++;throw Error("unexpected");}) as never,
     readAuthenticatedOutcome:async()=>{called++;throw Error("unexpected")}
   });
   assert.equal(result.state,"BLOCKED");
   assert.equal(called,0);
 }
});

test("signed V2 POST uses exact canonical path, RSA-PSS and strict reduce-only IOC body",async()=>{
 const oldFetch=globalThis.fetch;
 let captured=0;
 globalThis.fetch=(async(url:unknown,init?:RequestInit)=>{
   captured++;
   assert.equal(url,"https://external-api.kalshi.com/trade-api/v2/portfolio/events/orders");
   assert.equal(init?.method,"POST");assert.equal(init?.redirect,"error");
   const headers=init!.headers as Record<string,string>;
   const ts=headers["KALSHI-ACCESS-TIMESTAMP"];
   const sig=headers["KALSHI-ACCESS-SIGNATURE"];
   assert.ok(verify("sha256",Buffer.from(ts+"POST"+"/trade-api/v2/portfolio/events/orders"),
      {key:createPublicKey(signingKey),padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},
      Buffer.from(sig,"base64")));
   const body=JSON.parse(String(init!.body)) as Record<string,unknown>;
   assert.deepEqual(Object.keys(body).sort(),[
    "ticker","client_order_id","side","count","price","time_in_force",
    "self_trade_prevention_type","post_only","cancel_order_on_pause",
    "reduce_only","subaccount","exchange_index"].sort());
   assert.equal(body.reduce_only,true);
   assert.equal(body.time_in_force,"immediate_or_cancel");
   assert.equal(body.cancel_order_on_pause,true);
   assert.equal(body.subaccount,1);assert.equal(body.exchange_index,2);
   return new Response(JSON.stringify({order_id:"order-1",client_order_id:CID,
    fill_count:"1.00",remaining_count:"1.00",ts_ms:1792200000000}),{status:201});
 }) as typeof fetch;
 try{
   const h=harness({rawSigned:true}),result=await h.run();
   assert.equal(result.state,"RECONCILED");
   assert.equal(captured,1);
 }finally{globalThis.fetch=oldFetch;}
});

test("a valid exchange fill without durable audited terminal commit remains UNKNOWN",async()=>{
 const h=harness({failPersist:true});
 const result=await h.run();
 assert.equal(result.state,"UNKNOWN");
 assert.equal(result.mayRetry,false);
 assert.equal(result.tradingAuthorized,false);
 assert.equal(result.postAttempted,true);
 assert.equal(h.calls.post,1);
 await h.run();
 assert.equal(h.calls.post,1);
});

test("failed or ambiguous final fence COMMIT never posts and is never retryable",async()=>{
 const h=harness({failCommit:true});
 const result=await h.run();
 assert.equal(result.state,"UNKNOWN");
 assert.equal(result.postAttempted,false);
 assert.equal(h.calls.post,0);
 assert.equal(h.calls.releases,1);
 assert.ok(h.calls.sql.includes("ROLLBACK"));
 const repeat=await h.run();
 assert.equal(repeat.postAttempted,false);
 assert.equal(h.calls.post,0);
});

test("kill/lease/review database row locks are released before network transport",async()=>{
 const h=harness({receipt:false});
 const r=await h.run();
 assert.equal(r.state,"UNKNOWN");
 assert.equal(r.postAttempted,true);
 assert.equal(h.calls.post,1);
 assert.equal(h.calls.releases,1);
 assert.ok(h.calls.sql.indexOf("COMMIT")>=0);
 assert.ok(h.calls.sql.indexOf("COMMIT")>h.calls.sql.findIndex(q=>q.startsWith("SELECT r.reservation_id")));
});

test("final outbound fence demands a matching DISPATCHED V13 financial EXIT intent",async()=>{
 const h=harness({receipt:false});
 await h.run();
 const fence=h.calls.sql.find(q=>q.includes("FROM private.strata_emergency_exit_reservations r"));
 assert.ok(fence,"expected account-scoped signed release fence");
 assert.match(fence!,/i\.client_order_id=r\.client_order_id/);
 assert.match(fence!,/i\.kind='EXIT'/);
 assert.match(fence!,/i\.state='DISPATCHED'/);
 assert.match(fence!,/i\.terminal=false/);
 assert.match(fence!,/i\.client_order_id<>r\.client_order_id/);
});

// Production must never treat an absent opt-in as authorization, even when
// a caller supplies valid order/owner data. This test performs ZERO network I/O.
test("hosted signed dispatcher rejects absent, malformed and false release switch before DB or POST",async()=>{
 const prior={
  mode:process.env.NODE_ENV,
  hosted:process.env.RAILWAY_SERVICE_ID,
  flag:process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE,
 };
 try{
  process.env.NODE_ENV="production";
  process.env.RAILWAY_SERVICE_ID="ci-hosted-guard-test";
  for(const value of [undefined,"","1","TRUE","false"]){
   if(value===undefined)delete process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE;
   else process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE=value;
   let called=0;
   const result=await dispatchReviewedProtectiveExitOnce(identity,{
    verifyFee:(async()=>{called++;throw Error("must not probe");}) as never,
    post:async()=>{called++;throw Error("must not POST");},
   });
   assert.equal(result.state,"BLOCKED",String(value));
   assert.equal(result.reason,"protective_exit_release_disabled",String(value));
   assert.equal(result.postAttempted,false);
   assert.equal(called,0);
  }
 }finally{
  if(prior.mode===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=prior.mode;
  if(prior.hosted===undefined)delete process.env.RAILWAY_SERVICE_ID;
  else process.env.RAILWAY_SERVICE_ID=prior.hosted;
  if(prior.flag===undefined)delete process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE;
  else process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE=prior.flag;
 }
});

test("owned exit rechecks DB-relative reservation/heartbeat lifetimes after delayed COMMIT",async()=>{
 for(const options of [{commitDelayMs:9000},{commitDelayMs:5000},{commitDelayMs:1,heartbeatAgeMs:4999},{commitDelayMs:1,reservationAgeMs:7999}]){
  const h=harness(options),r=await h.run();
  assert.equal(h.calls.post,0);assert.equal(r.state,"UNKNOWN");assert.equal(r.postAttempted,false);
  assert.equal(r.mayRetry,false);await h.run();assert.equal(h.calls.post,0);
 }
 const fresh=harness({commitDelayMs:4999}),r=await fresh.run();
 assert.equal(r.state,"RECONCILED");assert.equal(fresh.calls.post,1);
});
test("owned exit fails closed for missing, future and invalid DB age evidence",async()=>{
 for(const age of [NaN,Infinity,-1,8000]){
  const h=harness({reservationAgeMs:age}),r=await h.run();
  assert.equal(r.postAttempted,false);assert.equal(h.calls.post,0);
 }
 const h=harness({heartbeatAgeMs:5000});assert.equal((await h.run()).postAttempted,false);
});

test("owned exit rejects invalid or regressed monotonic time and preserves UNKNOWN without retry",async()=>{
 for(const commitDelayMs of [NaN,Infinity,-1]){
  const h=harness({commitDelayMs}),r=await h.run();
  assert.equal(r.state,"UNKNOWN");assert.equal(r.postAttempted,false);assert.equal(h.calls.post,0);
  await h.run();assert.equal(h.calls.post,0);
 }
});
test("real signing path refuses aged evidence before raw fetch",async()=>{
 const oldFetch=globalThis.fetch;let sends=0;
 globalThis.fetch=(async()=>{sends++;throw Error("unexpected send");}) as typeof fetch;
 try{
  const h=harness({rawSigned:true,commitDelayMs:5000}),r=await h.run();
  assert.equal(r.state,"UNKNOWN");assert.equal(r.postAttempted,false);assert.equal(sends,0);
 }finally{globalThis.fetch=oldFetch;}
});

test("proven no-send is durably VOID/BLOCKED, never RECONCILED or replayed",async()=>{
 for(const options of [{commitDelayMs:5000},{secondFeeRejected:true},{secondFeeThrows:true}]){
  const h=harness({...options,finalize:true}),r=await h.run();
  assert.equal(r.state,"BLOCKED");assert.equal(r.reason,"protective_exit_proven_not_posted_refresh_required");
  assert.equal(r.postAttempted,false);assert.equal(r.mayRetry,false);assert.equal(h.calls.post,0);
  assert.ok(h.calls.sql.some(x=>x.startsWith("INSERT INTO private.strata_protective_exit_local_no_send")));
  assert.ok(h.calls.sql.some(x=>x.includes("SET state='VOID'")));
  assert.ok(!h.calls.sql.some(x=>x.includes("SET state='RECONCILED'")));
  await h.run();assert.equal(h.calls.post,0);
 }
});
test("takeover or partial/ambiguous local finalization retains UNKNOWN without retry",async()=>{
 for(const options of [{leaseChanged:true},...['insert','intent','reservation','commit'].map(finalizeFail=>({finalizeFail}))]){
  const h=harness({commitDelayMs:5000,finalize:true,...options}),r=await h.run();
  assert.equal(r.state,"UNKNOWN");assert.equal(r.postAttempted,false);assert.equal(h.calls.post,0);
  assert.ok(h.calls.sql.includes("ROLLBACK"));await h.run();assert.equal(h.calls.post,0);
 }
});
test("actual transport ambiguity never mints a local no-send audit",async()=>{
 const h=harness({reject:true,finalize:true}),r=await h.run();
 assert.equal(r.state,"UNKNOWN");assert.equal(r.postAttempted,true);assert.equal(h.calls.post,1);
 assert.ok(!h.calls.sql.some(x=>x.startsWith("INSERT INTO private.strata_protective_exit_local_no_send")));
});

test("second fee reader exception cannot be mistaken for an ambiguous order transport",async()=>{
 const h=harness({secondFeeThrows:true,finalize:true}),r=await h.run();
 assert.equal(r.state,"BLOCKED");assert.equal(r.postAttempted,false);assert.equal(h.calls.post,0);
 assert.equal(h.calls.mark,1);assert.equal(h.calls.fee,2);assert.ok(!JSON.stringify(r).includes("SECRET"));
 const transport=harness({reject:true,finalize:true}),unknown=await transport.run();
 assert.equal(unknown.state,"UNKNOWN");assert.equal(unknown.postAttempted,true);
});

test("durable local result is exact-object/scope branded; forged or ambiguous results cannot bypass sticky hold",async()=>{
 const h=harness({commitDelayMs:5000,finalize:true}),r=await h.run();
 const scope={ownerId:OWNER,accountId:identity.accountId,reservationId:RES};
 assert.equal(isDurableProtectiveExitNoSend(r,scope),true);assert.ok(Object.isFrozen(r));
 for(const forged of [{...r},JSON.parse(JSON.stringify(r)),{state:"BLOCKED",reason:r.reason},null])
  assert.equal(isDurableProtectiveExitNoSend(forged,scope),false);
 for(const change of [{ownerId:"other"},{accountId:"other"},{reservationId:"other"}])
  assert.equal(isDurableProtectiveExitNoSend(r,{...scope,...change}),false);
 const unknown=await harness({commitDelayMs:5000,finalize:true,finalizeFail:"commit"}).run();
 assert.equal(isDurableProtectiveExitNoSend(unknown,scope),false);
});

import {reconcileOwnedProtectiveExitOutcome} from "./ownedProtectiveExitOutcome";
import {TechnicalReleaseEntryGate} from "./technicalReleaseEntryGate";
import {reconciledFlatEntryEvidence} from "./reconciledFlatEntryEvidence";
import type {Snapshot} from "../v13-production/types";
test("composed main-owned flow retains reconciliation hold, exits with fresh ID and resumes only from signed flat valid gates",async()=>{
 const technical=new TechnicalReleaseEntryGate();const state={entriesAuthorized:true};
 const source:Snapshot={identity:{subaccount:1,exchangeIndex:2,keyFingerprint:"test"},observedAtMs:1000,
  authenticated:true,complete:true,cashExact:true,historyFromMs:0,cashMicros:"25000000",orders:[],fills:[],settlements:[],positions:[],unexplainedCashActivity:false};
 const reconcile=async(flat:boolean,approved=true,failed=false)=>{
  if(failed)throw Error("signed reconciliation unavailable");
  const snapshot={...source,positions:flat?[]:[{market:MARKET,side:"YES" as const,quantityHundredths:"200"}]};
  const valid=await reconciledFlatEntryEvidence({query:async()=>({rows:[{reserved_micros:flat?"0":"30000",cash_micros:source.cashMicros,
   blocked_reason:null,kill_switch:false,execution_enabled:true,unresolved:"0",exits:"0",positions:flat?"0":"1"}]})},
   {ownerId:OWNER,accountId:identity.accountId,snapshot,nowMs:1000});
  technical.completeReconciliation(approved&&valid);
 };
 const accept=(r:Awaited<ReturnType<typeof dispatchReviewedProtectiveExitOnce>>,rid:string,read:()=>Promise<void>)=>
  reconcileOwnedProtectiveExitOutcome({outcome:r,ownerId:OWNER,accountId:identity.accountId,reservationId:rid,
   technicalRelease:technical,state,reconcile:read});
 technical.beginReconciliation();
 const expired=harness({heartbeatAgeMs:5716,reservationAgeMs:1145,sourceAgeMs:4519,sourceProviderAgeMs:1414,
  directCustody:"valid",finalize:true,side:"ask"}),blocked=await expired.run();
 await accept(blocked,RES,()=>reconcile(false));assert.equal(expired.calls.post,0);assert.equal(state.entriesAuthorized,true);
 assert.equal(technical.mayEnter(state.entriesAuthorized,false),false,"owned exposure keeps entry held");
 // Next worker iteration creates a distinct identity, never replays the old one.
 const nextId="v13p-44444444-4444-4444-8444-444444444444",nextReservation="55555555-5555-4555-8555-555555555555";
 technical.beginReconciliation();const fresh=harness({clientOrderId:nextId,reservationId:nextReservation,fill:"2.00",initialPosition:"2.00"});
 const closed=await fresh.run();assert.equal(closed.state,"RECONCILED");assert.equal(fresh.calls.post,1);
 await accept(closed,nextReservation,()=>reconcile(true));assert.equal(technical.mayEnter(state.entriesAuthorized,false),true);
 await expired.run();assert.equal(expired.calls.post,0,"old ID permanently non-replayable");
 await reconcile(true,false);assert.equal(technical.mayEnter(state.entriesAuthorized,false),false,"revoked release never reopens");
 technical.beginReconciliation();await assert.rejects(accept(blocked,RES,()=>reconcile(true,true,true)));
 await reconcile(true);assert.equal(technical.mayEnter(state.entriesAuthorized,false),false,"reconciliation failure remains sticky");
});

test("production outcome helper rejects forged/uncertain results and never enables an entry",async()=>{
 const r=await harness({commitDelayMs:5000,finalize:true}).run();
 for(const outcome of [{...r},await harness({reject:true}).run(),await harness({commitDelayMs:5000,finalize:true,finalizeFail:"commit"}).run()]){
  const gate=new TechnicalReleaseEntryGate(),state={entriesAuthorized:true};let reads=0;gate.completeReconciliation(true);
  await assert.rejects(reconcileOwnedProtectiveExitOutcome({outcome,ownerId:OWNER,accountId:identity.accountId,reservationId:RES,
   technicalRelease:gate,state,reconcile:async()=>{reads++;}}));
  assert.equal(reads,0);assert.equal(state.entriesAuthorized,false);assert.equal(gate.mayEnter(true,false),false);
 }
});

test('hosted process cannot inject the monetary authority port even with release opt-in',async()=>{
 const keys=['NODE_ENV','RAILWAY_SERVICE_ID','STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE'];
 const prior=keys.map(k=>process.env[k]);let called=0;
 try{
  process.env.NODE_ENV='test';process.env.RAILWAY_SERVICE_ID='hosted-fixture';process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE='true';
  let result=await dispatchReviewedProtectiveExitOnce(identity,{verifyFeeAuthority:async()=>{called++;throw Error('forbidden');}});
  assert.equal(result.reason,'protective_exit_release_disabled');
  process.env.NODE_ENV='production';
  result=await dispatchReviewedProtectiveExitOnce(identity,{verifyFeeAuthority:async()=>{called++;throw Error('forbidden');}});
  assert.equal(result.reason,'protective_exit_injection_forbidden');assert.equal(called,0);assert.equal(result.postAttempted,false);
 }finally{keys.forEach((k,i)=>{if(prior[i]===undefined)delete process.env[k];else process.env[k]=prior[i];});}
});

test("pinned EXIT source expiry is checked before and after COMMIT, with inclusive 5000ms boundary",async()=>{
 for(const [age,delay,posted] of [[4999,0,true],[5000,0,true],[5001,0,false],[6001,0,false],[4999,2,false],[4000,2001,false]] as const){
  const h=harness({sourceAgeMs:age,commitDelayMs:delay,finalize:true}),r=await h.run();
  assert.equal(h.calls.post,posted?1:0);assert.equal(r.postAttempted,posted);
  assert.equal(r.diagnosticStage,posted?undefined:age>5000?'held_source_expired_before_commit':'wire_held_source_expired');
  if(!posted)assert.equal(r.state,'BLOCKED');
  assert.equal(r.mayRetry,false);
 }
});
test("already-expired intact source gets scoped audited no-send only after cleanup commits",async()=>{
 const h=harness({sourceAgeMs:6001,finalize:true,realFee:true}),r=await h.run();
 assert.equal(r.state,'BLOCKED');assert.equal(r.reason,'protective_exit_proven_not_posted_refresh_required');
 assert.equal(r.postAttempted,false);assert.equal(h.calls.post,0);assert.equal(r.mayRetry,false);
 assert.equal(isDurableProtectiveExitNoSend(r,{ownerId:OWNER,accountId:identity.accountId,reservationId:RES}),true);
 const rollback=h.calls.sql.indexOf('ROLLBACK');
 const audit=h.calls.sql.findIndex(sql=>sql.startsWith('INSERT INTO private.strata_protective_exit_local_no_send'));
 assert.ok(rollback>=0&&audit>rollback,'release read-fence locks before audited cleanup');
 await h.run();assert.equal(h.calls.post,0,'expired identity is never replayed');
});
test("expired-source cleanup failure or invalid evidence retains UNKNOWN without false no-send proof",async()=>{
 for(const change of [{leaseChanged:true},...['insert','intent','reservation','commit'].map(finalizeFail=>({finalizeFail}))]){
  const h=harness({sourceAgeMs:6001,finalize:true,...change}),r=await h.run();
  assert.equal(r.state,'UNKNOWN');assert.equal(r.postAttempted,false);assert.equal(h.calls.post,0);
  assert.equal(isDurableProtectiveExitNoSend(r,{ownerId:OWNER,accountId:identity.accountId,reservationId:RES}),false);
  await h.run();assert.equal(h.calls.post,0);
 }
 for(const sourceAgeMs of [-1,NaN,Infinity]){
  const h=harness({sourceAgeMs,finalize:true}),r=await h.run();
  assert.equal(r.state,'UNKNOWN');assert.equal(r.postAttempted,false);
  assert.ok(!h.calls.sql.some(sql=>sql.startsWith('INSERT INTO private.strata_protective_exit_local_no_send')));
 }
 for(const change of [{denyLock:true,leaseChanged:true},{standing:true,revokedStanding:true},
  ...[0,-1,null,NaN,Infinity,'60000'].map(releaseRemainingMs=>({releaseRemainingMs}))]){
  const h=harness({sourceAgeMs:6001,finalize:true,...change}),r=await h.run();
  assert.equal(r.state,'UNKNOWN');assert.equal(r.postAttempted,false);assert.equal(h.calls.post,0);
  assert.equal(isDurableProtectiveExitNoSend(r,{ownerId:OWNER,accountId:identity.accountId,reservationId:RES}),false);
  assert.ok(!h.calls.sql.some(sql=>sql.startsWith('INSERT INTO private.strata_protective_exit_local_no_send')),
   'no-send cleanup cannot bypass changed lease or missing/revoked release authority');
 }
});
test("finite technical release expires at the final send boundary without borrowing owner authority",async()=>{
 for(const lifetime of [0,-84,null,undefined,NaN,Infinity]){
  const h=harness({releaseRemainingMs:lifetime}),r=await h.run();assert.equal(h.calls.post,0);assert.equal(r.state,'UNKNOWN');
 }
 for(const delay of [99,100,184]){
  const h=harness({releaseRemainingMs:100,commitDelayMs:delay,finalize:true}),r=await h.run();
  assert.equal(h.calls.post,delay<100?1:0);assert.equal(r.state,delay<100?'RECONCILED':'BLOCKED');
  assert.equal(r.diagnosticStage,delay<100?undefined:'wire_reservation_heartbeat_or_release_expired');
  assert.equal(r.mayRetry,false);
 }
});
test("standing technical review remains without TTL, but revoked standing history cannot fall back",async()=>{
 const good=harness({standing:true,releaseRemainingMs:null});assert.equal((await good.run()).postAttempted,true);
 const revoked=harness({standing:true,revokedStanding:true,releaseRemainingMs:60000});
 assert.equal((await revoked.run()).postAttempted,false);assert.equal(revoked.calls.post,0);
});

test("real fee freshness and authority proof cannot hide EXIT source or finite release expiry during signing",async t=>{
 for(const options of [{sourceAgeMs:6001},{sourceAgeMs:4500},{releaseRemainingMs:100},{standing:true,releaseRemainingMs:null}]){
  const h=harness({...options,rawSigned:true,realFee:true,finalize:true});
  t.mock.method(performance,'now',()=>h.elapsed());
  const original=Sign.prototype.sign;
  t.mock.method(Sign.prototype,'sign',function(this:Sign,...args:unknown[]){
   const result=(original as Function).apply(this,args);h.advance(501);return result;
  });
  let posts=0;t.mock.method(globalThis,'fetch',async()=>{posts++;throw Error('synthetic_uncertain_transport');});
  const r=await h.run();
  const expected='standing' in options;
  assert.equal(posts,expected?1:0);assert.equal(r.postAttempted,expected);
  assert.equal(h.calls.fee,2);assert.equal(r.mayRetry,false);
  assert.equal(r.state,expected?'UNKNOWN':'BLOCKED');
  await h.run();assert.equal(posts,expected?1:0,'no replay after either outcome');
  t.mock.restoreAll();
 }
});

test("fresh genuine fractional YES and NO reductions preserve zero, partial and full reconciliation",async()=>{
 for(const side of ['ask','bid'] as const)for(const fill of ['0.00','0.10','0.25']){
  const h=harness({side,count:'0.25',fill,realFee:true,sourceAgeMs:1000});
  const r=await h.run();assert.equal(r.state,'RECONCILED');assert.equal(r.postAttempted,true);
  assert.equal(r.filledHundredths,String(Math.round(Number(fill)*100)));assert.equal(h.calls.read,1);
  await h.run();assert.equal(h.calls.post,1);assert.equal(r.tradingAuthorized,false);
 }
});

 test("missing persistence freshness/commit provenance remains UNKNOWN after witnessed POST",async()=>{
 const h=harness({missingPersistenceProof:true}),result=await h.run();
 assert.equal(result.state,"UNKNOWN");assert.equal(result.postAttempted,true);
 assert.equal(result.mayRetry,false);assert.equal(h.calls.post,1);
 });


test("explicit empty locked fence records local no-send, not a fabricated exchange result",async()=>{
 const h=harness({denyLock:true,finalize:true});
 const r=await h.run();
 assert.equal(r.state,"BLOCKED");assert.equal(r.reason,"protective_exit_proven_not_posted_refresh_required");
 assert.equal(r.diagnosticStage,"locked_fence_no_exact_row");
 const scope={ownerId:OWNER,accountId:identity.accountId,reservationId:RES};
 assert.equal(isDurableProtectiveExitNoSend(r,scope),true);
 assert.equal(Object.isFrozen(r),true);
 assert.equal(isDurableProtectiveExitNoSend({...r},scope),false,"a copy cannot retain the original object's brand");
 assert.equal(r.postAttempted,false);assert.equal(r.mayRetry,false);assert.equal(h.calls.post,0);assert.equal(h.calls.read,0);
 assert.equal(h.calls.sql.filter(q=>q==="COMMIT").length,1,"only no-send audit COMMIT");
 assert.ok(h.calls.sql.some(q=>q.startsWith("INSERT INTO private.strata_protective_exit_local_no_send")));
 await h.run();assert.equal(h.calls.post,0);
});
test("unverified on an explicit no-row cleanup failure; no retry or wire",async()=>{
 for(const finalizeFail of ["insert","commit"]){
  const h=harness({denyLock:true,finalize:true,finalizeFail}),r=await h.run();
  assert.equal(r.state,"UNKNOWN");assert.equal(r.reason,"protective_exit_local_abort_persistence_unverified");
  assert.equal(r.diagnosticStage,"locked_fence_no_exact_row");
  assert.equal(isDurableProtectiveExitNoSend(r,{ownerId:OWNER,accountId:identity.accountId,reservationId:RES}),false);
  assert.equal(r.postAttempted,false);assert.equal(r.mayRetry,false);assert.equal(h.calls.post,0);
  assert.equal(h.calls.sql.filter(q=>q==="COMMIT").length,finalizeFail==="commit"?1:0);
 }
});

test("final fence diagnostics cannot mint proof for wrong rows, lock errors, or an unacknowledged COMMIT",async()=>{
 for(const [options,diagnosticStage] of [
  [{finalRows:"wrong_identity"},"locked_fence_no_exact_row"],
  [{finalRows:"duplicate"},"locked_fence_no_exact_row"],
  [{finalRows:"query_error"},"db_or_reader_exception"],
  [{failCommit:true},"commit_unacknowledged"]
 ] as const){
  const h=harness({...options,finalize:true}),r=await h.run();
  assert.equal(r.state,"UNKNOWN");assert.equal(r.reason,"protective_exit_final_fence_closed");
  assert.equal(r.diagnosticStage,diagnosticStage);assert.equal(r.mayRetry,false);assert.equal(r.postAttempted,false);
  if(diagnosticStage==="db_or_reader_exception")
   assert.deepEqual(r.diagnosticFault,{operation:"locked_intent_read",sqlState:"55P03"});
  else if(diagnosticStage==="commit_unacknowledged")
   assert.deepEqual(r.diagnosticFault,{operation:"commit"});
  else assert.equal(r.diagnosticFault,undefined);
  assert.equal(isDurableProtectiveExitNoSend(r,{ownerId:OWNER,accountId:identity.accountId,reservationId:RES}),false);
  assert.equal(h.calls.post,0);assert.equal(h.calls.read,0);
  assert.ok(!h.calls.sql.some(q=>q.startsWith("INSERT INTO private.strata_protective_exit_local_no_send")));
 }
});


test("incident-shaped YES exit with heartbeat and provider-aged original held proof records pre-COMMIT no-send",async()=>{
 const h=harness({heartbeatAgeMs:5716,reservationAgeMs:1145,sourceAgeMs:4519,sourceProviderAgeMs:1414,
  directCustody:"valid",finalize:true,side:"ask"}),r=await h.run();
 assert.equal(r.state,"BLOCKED");assert.equal(r.reason,"protective_exit_proven_not_posted_refresh_required");
 assert.equal(r.diagnosticStage,"held_source_expired_before_commit");
 assert.equal(isDurableProtectiveExitNoSend(r,{ownerId:OWNER,accountId:identity.accountId,reservationId:RES}),true);
 assert.equal(r.postAttempted,false);assert.equal(r.mayRetry,false);assert.equal(h.calls.post,0);assert.equal(h.calls.read,0);
 const rollback=h.calls.sql.indexOf("ROLLBACK"),audit=h.calls.sql.findIndex(q=>q.startsWith("INSERT INTO private.strata_protective_exit_local_no_send"));
 assert.ok(rollback>=0 && audit>rollback);assert.equal(h.calls.sql.filter(q=>q==="COMMIT").length,1,"only cleanup commits");
 await h.run();assert.equal(h.calls.post,0,"the expired client id is never replayed");
});

test("exact expired reservation or heartbeat may only close via the fenced durable no-send finalizer",async()=>{
 for(const [options,stage] of [
  [{heartbeatAgeMs:5000},"heartbeat_expired_before_commit"],
  [{reservationAgeMs:8000},"reservation_expired_before_commit"]
 ] as const){
  const h=harness({...options,finalize:true,directCustody:"valid"}),r=await h.run();
  assert.equal(r.state,"BLOCKED");assert.equal(r.diagnosticStage,stage);assert.equal(h.calls.post,0);assert.equal(r.mayRetry,false);
  assert.equal(isDurableProtectiveExitNoSend(r,{ownerId:OWNER,accountId:identity.accountId,reservationId:RES}),true);
 }
});

test("expired DB ages do not clear uncertain custody, malformed ages, changed leases or ambiguous cleanup",async()=>{
 for(const options of [{directCustody:"invalid" as const},{reservationAgeMs:NaN},{reservationAgeMs:Infinity},
  {reservationAgeMs:-1},{leaseChanged:true},{finalizeFail:"commit"}]){
  const h=harness({heartbeatAgeMs:5716,reservationAgeMs:1145,sourceAgeMs:4519,sourceProviderAgeMs:1414,
   finalize:true,directCustody:"valid",...options}),r=await h.run();
  assert.equal(r.state,"UNKNOWN");assert.equal(h.calls.post,0);assert.equal(r.mayRetry,false);
  assert.equal(isDurableProtectiveExitNoSend(r,{ownerId:OWNER,accountId:identity.accountId,reservationId:RES}),false);
 }
});

test("authentic held custody finishing after the sampled heartbeat expires never posts and durably closes only that unsent exit",async()=>{
 const h=harness({heartbeatAgeMs:4750,directCustody:"valid",directCustodyDelayMs:320,finalize:true});
 const result=await h.run();
 assert.equal(result.diagnosticStage,"wire_reservation_heartbeat_or_release_expired");
 assert.equal(result.state,"BLOCKED");
 assert.equal(result.postAttempted,false);
 assert.equal(result.mayRetry,false);
 assert.equal(h.calls.post,0);
 assert.equal(h.calls.sql.filter(x=>x.startsWith("INSERT INTO private.strata_protective_exit_local_no_send")).length,1);
 assert.equal((await h.run()).postAttempted,false);
 assert.equal(h.calls.post,0);
 const invalid=harness({heartbeatAgeMs:4750,directCustody:"invalid",directCustodyDelayMs:320,finalize:true});
 const unresolved=await invalid.run();
 assert.equal(unresolved.diagnosticStage,"held_source_custody");
 assert.equal(unresolved.state,"UNKNOWN");
 assert.equal(invalid.calls.post,0);
 assert.equal(invalid.calls.sql.filter(x=>x.startsWith("INSERT INTO private.strata_protective_exit_local_no_send")).length,0);
});

test("final fence batches both local timeout settings and refuses an incomplete acknowledgement",async()=>{
 const batched="BEGIN; SET LOCAL lock_timeout='750ms'; SET LOCAL statement_timeout='12000ms'";
 const good=harness(),result=await good.run();
 assert.equal(result.postAttempted,true);
 assert.equal(good.calls.sql.filter(q=>q===batched).length,1);
 assert.ok(good.calls.sql.indexOf(batched)<good.calls.sql.findIndex(q=>q.startsWith("SELECT r.reservation_id")));
 const bad=harness({invalidFinalSetup:true}),refused=await bad.run();
 assert.equal(refused.postAttempted,false);assert.equal(refused.mayRetry,false);
 assert.equal(refused.diagnosticFault?.operation,"transaction_setup");
 assert.ok(bad.calls.sql.includes("ROLLBACK"));
 assert.ok(!bad.calls.sql.includes("COMMIT"));
 assert.ok(!bad.calls.sql.some(q=>q.startsWith("SELECT r.reservation_id")));
});

test("a resolved ROLLBACK command after final COMMIT request never reaches the wire",async()=>{
 const h=harness({finalCommitRolledBack:true});
 const r=await h.run();
 assert.equal(r.state,"UNKNOWN");
 assert.equal(r.diagnosticStage,"commit_unacknowledged");
 assert.equal(r.postAttempted,false);
 assert.equal(r.mayRetry,false);
 assert.equal(h.calls.post,0);
 assert.equal(h.calls.read,0);
});

test("resolved ROLLBACK of a no-send audit preserves UNKNOWN without retry permission",async()=>{
 const h=harness({sourceAgeMs:5001,directCustody:"valid",finalize:true,finalizeFail:"rollback_tag"});
 const r=await h.run();
 assert.equal(r.state,"UNKNOWN");assert.equal(r.postAttempted,false);assert.equal(r.mayRetry,false);
 assert.equal(isDurableProtectiveExitNoSend(r,{ownerId:OWNER,accountId:identity.accountId,reservationId:RES}),false);
 assert.equal(h.calls.post,0);
});

test("near the original cutoff, one exact locked resample avoids charging the old read twice without widening send authority",async()=>{
 const h=harness({directCustody:"valid",sourceAgeMs:4300,lockedReadDelayMs:520,resampleAgeMs:4400,commitDelayMs:220});
 const r=await h.run();
 assert.equal(r.state,"RECONCILED");assert.equal(h.calls.post,1);
 assert.equal(h.calls.sql.filter(q=>q.startsWith("/* protective_final_clock_resample */ ")).length,1);
 await h.run();assert.equal(h.calls.post,1,"one-use order ID must not send again");
});
test("the bounded final resample never renews truly expired or regressed source evidence",async()=>{
 for(const [resampleAgeMs, stage] of [[5001,"held_source_expired_before_commit"],[4299,"release_or_source_invalid"]] as const){
  const h=harness({directCustody:"valid",sourceAgeMs:4300,lockedReadDelayMs:520,resampleAgeMs,commitDelayMs:220,finalize:true});
  const r=await h.run();assert.equal(r.diagnosticStage,stage);assert.equal(h.calls.post,0);
  assert.equal(h.calls.sql.filter(q=>q.startsWith("/* protective_final_clock_resample */ ")).length,1);
 }
});

test("authentic expired BRTI custody is durably no-send; invalid custody and lost cleanup remain UNKNOWN",async()=>{
 for(const options of [
  {directCustody:"expired" as const,expected:"BLOCKED"},
  {directCustody:"invalid" as const,expected:"UNKNOWN"},
  {directCustody:"expired" as const,finalizeFail:"commit",expected:"UNKNOWN"},
  {directCustody:"expired" as const,leaseChanged:true,expected:"UNKNOWN"}
 ]){
  const h=harness({...options,sourceAgeMs:3200,sourceProviderAgeMs:120,finalize:true,side:"bid"});
  const r=await h.run();
  assert.equal(r.state,options.expected);assert.equal(r.postAttempted,false);
  assert.equal(h.calls.post,0);assert.equal(h.calls.read,0);assert.equal(r.mayRetry,false);
  assert.equal(isDurableProtectiveExitNoSend(r,{ownerId:OWNER,accountId:identity.accountId,reservationId:RES}),options.expected==="BLOCKED");
  await h.run();assert.equal(h.calls.post,0);
 }
});
import {startWarrenProtectiveRead,refreshWarrenProtectiveProgress,WARREN_PROTECTIVE_PROGRESS_SQL} from './warrenProtectiveReadPipeline';
import {WARREN_BOT} from '../strategies/warrenBotIdentity';
import {readFileSync,existsSync} from 'node:fs';
test('Warren final fee verification overlaps only independent read work and preserves original evidence',async()=>{
 let start=0,finish!:()=>void;
 const gate=new Promise<void>(r=>{finish=r;}),proof=Object.freeze({observedAtMs:1000,authorized:false});
 const read=async()=>{start++;await gate;return proof;};
 assert.equal(startWarrenProtectiveRead(V13_CHAMPION_PARAMETER_SET.id,true,read),undefined);
 assert.equal(startWarrenProtectiveRead(undefined,true,read),undefined);
 assert.equal(startWarrenProtectiveRead(WARREN_BOT,false,read),undefined);
 assert.equal(start,0);
 const pending=startWarrenProtectiveRead(WARREN_BOT,true,read)!;
 await Promise.resolve();assert.equal(start,1);
 // MARK can progress while the independent provider read is outstanding.
 let marked=false;await Promise.resolve().then(()=>{marked=true;});assert.equal(marked,true);
 finish();const result=await pending;assert.ok(result.ok);assert.equal(result.value,proof);
 assert.equal(result.value.observedAtMs,1000);assert.equal(result.value.authorized,false);
 const failure=new Error('synthetic unavailable');
 assert.deepEqual(await startWarrenProtectiveRead(WARREN_BOT,true,async()=>{throw failure;}),{ok:false,error:failure});
 const local='src/lib/strata/personalExecutionSupervisor.ts';
 const supervisor=readFileSync(existsSync(local)?local:'artifacts/api-server/'+local,'utf8');
 assert.match(supervisor,/if\(directSource\?\.strategyId===WARREN_BOT\)\{[\s\S]*?refreshWarrenProtectiveProgress/);
 assert.match(WARREN_PROTECTIVE_PROGRESS_SQL,/heartbeat_at>clock_timestamp\(\)-interval '5 seconds'/);
 assert.doesNotMatch(WARREN_PROTECTIVE_PROGRESS_SQL,/SET\s+(?:arm_requested|fencing_token|execution_enabled)/i);
});
test('Warren progress heartbeat refuses malformed or missing receipts and preserves STOP',async()=>{
 const scope={accountId:'a',ownerId:OWNER,holderId:'h',fencingToken:8,fingerprint:'f'};
 for(const rows of [[],[{arm_requested:true},{arm_requested:true}],[{}],[{arm_requested:'true'}]])
  assert.deepEqual(await refreshWarrenProtectiveProgress({query:async()=>({rows})},scope),{ok:false});
 assert.deepEqual(await refreshWarrenProtectiveProgress({query:async(sql,args)=>{
  assert.equal(sql,WARREN_PROTECTIVE_PROGRESS_SQL);assert.deepEqual(args,['a',OWNER,'h',8,'f']);
  return {rows:[{arm_requested:false}]};}},scope),{ok:true,armRequested:false});
 assert.deepEqual(await refreshWarrenProtectiveProgress({query:async()=>{throw Error('db down');}},scope),{ok:false});
});
import {recordWarrenExitRefusal} from './warrenProtectiveReadPipeline';
test('Warren refusal diagnostics persist only allowlisted text and never mutate financial state',async()=>{
 const calls:Array<{sql:string;args:unknown[]}>=[],db={query:async(sql:string,args:unknown[])=>{calls.push({sql,args});}};
 const scope={ownerId:OWNER,accountId:'owner-account',intentId:'prepared-exit'};
 await recordWarrenExitRefusal(db,scope,'upstream private payload');assert.equal(calls.length,0);
 await recordWarrenExitRefusal(db,scope,'protective_exit_unknown_marker_unverified');
 assert.equal(calls.length,1);assert.match(calls[0]!.sql,/INSERT INTO public.v13_production_observation/);
 assert.match(calls[0]!.sql,/a.owner_user_id=\$3::uuid/);
 assert.match(calls[0]!.sql,/i.kind='EXIT'/);assert.match(calls[0]!.sql,/diagnosticOnly/);
 assert.doesNotMatch(calls[0]!.sql,/UPDATE|DELETE|PROVEN_NOT_POSTED/);
 assert.deepEqual(calls[0]!.args,['prepared-exit','owner-account',OWNER,'protective_exit_unknown_marker_unverified']);
 await recordWarrenExitRefusal({query:async()=>{throw Error('test connection unavailable');}},scope,'protective_exit_unknown_marker_unverified');
});