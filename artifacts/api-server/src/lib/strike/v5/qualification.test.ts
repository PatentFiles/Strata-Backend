import assert from "node:assert/strict";
import test from "node:test";
import { assessV5ReleaseQualification, type V5ExecutedMarketOutcome } from "./qualification";
import { WARREN_V5_BOT_ID, WARREN_V5_PARAMETER_HASH } from "./spec";
import type { CalibrationArtifact } from "./probability";
const at=Date.parse("2026-12-23T12:00:00.000Z");
const digest="a".repeat(64);
function model(n=500):CalibrationArtifact {
 const score={markets:100,brier:0.08,logLoss:0.2,expectedCalibrationError:0.022};
 return {version:"WARREN_V5_CALIBRATION_1",method:"PLATT_LOGISTIC",
  inputDigest:digest,trainedThroughMs:at-60*24*900000,evaluatedThroughMs:at-900000,
  sampleCounts:{train:Math.floor(n*0.6),validation:Math.floor(n*0.2),
    test:n-Math.floor(n*0.6)-Math.floor(n*0.2)},
  intercept:0,slope:1,validation:{raw:score,calibrated:score},
  holdout:{raw:score,calibrated:score},admittedForOpportunityScreening:true,refusal:null};
}
function finished(n=120,rate=0.65):V5ExecutedMarketOutcome[]{
 return Array.from({length:n},(_,i)=>({
  ticker:"KXBTC15M-TEST-"+String(i).padStart(6,"0"),
  observedAtMs:at-(n-i)*900_000-30_000,
  closeMs:at-(n-i)*900_000,
  filledContracts:2,closedWin:i<n*rate,realizedNetMicros:i<n*rate?"150000":"-100000",
  actualTotalFeesMicros:"4000",cashLedgerDigest:digest,settlementReceiptDigest:digest,
  source:"SIGNED_KALSHI_FILL_AND_SETTLEMENT_V1" as const
 }));
}
test("V5 is independently versioned; cannot silently inherit V4/Champion authority",()=>{
 assert.equal(WARREN_V5_BOT_ID,"strike-quantitative-v5");
 assert.match(WARREN_V5_PARAMETER_HASH,/^[a-f0-9]{64}$/);
});
test("17-market observed directional win rate cannot qualify as profitable executed evidence",()=>{
 const result=assessV5ReleaseQualification({calibration:model(17),
  completedTrades:[],evidenceObservedAtMs:at});
 assert.equal(result.admitted,false);
 assert.equal(result.reason,"V5_MODEL_NOT_INDEPENDENTLY_QUALIFIED");
 assert.equal(result.actualWinRate,null);
});
test("model with no verified fills cannot qualify even if theoretical calibration passes",()=>{
 const result=assessV5ReleaseQualification({calibration:model(),
  completedTrades:[],evidenceObservedAtMs:at});
 assert.equal(result.admitted,false);
 assert.equal(result.reason,"V5_INSUFFICIENT_ACTUAL_CLOSED_FILLED_MARKETS");
});
test("positive gross win rate with negative net receipts still fails",()=>{
 const rows=finished(120,0.65).map(x=>({...x,realizedNetMicros:"-10000"}));
 const result=assessV5ReleaseQualification({calibration:model(),
  completedTrades:rows,evidenceObservedAtMs:at});
 assert.equal(result.admitted,false);
 assert.equal(result.reason,"V5_REALIZED_NET_PROFIT_NOT_ESTABLISHED");
});
test("synthetic qualified fixture requires positive real-outcome net, never claims 85% guarantee",()=>{
 const result=assessV5ReleaseQualification({calibration:model(),completedTrades:finished(),
  evidenceObservedAtMs:at});
 assert.equal(result.admitted,true);
 assert.equal(result.exceeds85PercentWith95PercentConfidence,false);
 assert.ok(result.lower95WinRate! > 0.5 && result.lower95WinRate! < 0.65);
});
test("duplicated markets, changed signed scope and fake timestamps fail qualification",()=>{
 const rows=finished();
 const duplicate=[...rows,rows[0]!];
 const bad=assessV5ReleaseQualification({calibration:model(),
  completedTrades:duplicate,evidenceObservedAtMs:at});
 assert.equal(bad.admitted,false);
 assert.equal(bad.reason,"V5_AUTHENTIC_COMPLETED_MARKET_EVIDENCE_INVALID");
 const foreign=assessV5ReleaseQualification({calibration:model(),
  completedTrades:rows.map((r,i)=>i? r:{...r,source:"SYNTHETIC" as any}),evidenceObservedAtMs:at});
 assert.equal(foreign.admitted,false);
 const future=assessV5ReleaseQualification({calibration:model(),
  completedTrades:rows.map((r,i)=>i? r:{...r,closeMs:at+1}),evidenceObservedAtMs:at});
 assert.equal(future.admitted,false);
});
test("underfilled sample or poor calibration cannot be substituted by 85% raw accuracy",()=>{
 const samples=finished(99,0.9);
 assert.equal(assessV5ReleaseQualification({calibration:model(),completedTrades:samples,evidenceObservedAtMs:at}).admitted,false);
 const m=model();m.holdout.calibrated.expectedCalibrationError=0.4;
 assert.equal(assessV5ReleaseQualification({calibration:m,completedTrades:finished(),evidenceObservedAtMs:at}).admitted,false);
});

import {generateKeyPairSync,sign,createHash} from "node:crypto";
import {buildRelease,publishReviewedRelease,type Review} from "./releasePublisher";
import {verifiedRelease,manifestBytes,type ReleaseRow} from "./modelRelease";
import {REBOUND} from "./confirmedRebound";

function reviewFixture():Review {
 const h=(i:number)=>createHash("sha256").update(String(i)).digest("hex");
 const scope={ownerId:"11223344-1122-4111-8111-111111111111",accountId:"fixture",
   policyHash:h(-5),releaseSha:"a".repeat(40)};
 const window=(i:number)=>({ticker:"KXBTC15M-EXAMPLE-"+i,closeMs:at-(500-i)*900000,
   observedAtMs:at-(500-i)*900000-58_900});
 return {...scope,feeScheduleDigest:digest,issuedMs:at,evidenceMs:at-1000,expiresMs:at+3600000,
   samples:Array.from({length:400},(_,i)=>({...window(i),actualYes:i%2===0,
     rawYesProbability:0.5,observationDigest:h(4*i),outcomeReceiptDigest:h(4*i+1)})),
   trades:finished(100,.7).map((r,i)=>({...r,...window(400+i),accountId:scope.accountId,
     ownerId:scope.ownerId,rule:REBOUND.id,cashLedgerDigest:h(4*i+2),settlementReceiptDigest:h(4*i+3)})),
   taker:{verified:true,observedAtMs:at-1500,fillProbabilityPpm:850000,
     adverseMicrosPerContract:5000,latencyMicrosPerContract:1000,nonFillCostMicrosPerOrder:0}};
}
test("independent signed review binds policy, deployment, weights, fees, expiry and account",async()=>{
 const input=reviewFixture();
 const {manifest:m,calibration:c,report:r}=buildRelease(input);
 const pair=generateKeyPairSync("ed25519");
 const prior=process.env.STRATA_V5_REVIEW_PUBLIC_KEY;
 try {
  process.env.STRATA_V5_REVIEW_PUBLIC_KEY=pair.publicKey.export({type:"spki",format:"der"}).toString("base64");
  const row:ReleaseRow={execution_account_id:m.accountId,owner_user_id:m.ownerId,release_sha:m.releaseSha,
    bot_parameter_hash:m.parameterHash,calibration_artifact:c,calibration_input_digest:c.inputDigest,
    qualification_report:r,qualification_digest:r.evidenceDigest,signed_manifest:m,
    reviewer_signature:sign(null,manifestBytes(m),pair.privateKey).toString("base64"),admitted:true,
    authorized_at:new Date(m.issuedMs),expires_at:new Date(m.expiresMs),model_evidence_observed_at:new Date(m.evidenceMs)};
  assert.ok(verifiedRelease(row,input,at));
  for(const patch of [{accountId:"other"},{ownerId:"other"},{policyHash:"b".repeat(64)},{releaseSha:"c".repeat(40)}])
    assert.equal(verifiedRelease(row,{...input,...patch},at),null);
  assert.equal(verifiedRelease(row,input,m.expiresMs),null);
  assert.equal(verifiedRelease(row,input,at-1),null);
  assert.equal(verifiedRelease({...row,calibration_artifact:{...c,slope:c.slope+1}},input,at),null);
  assert.equal(verifiedRelease({...row,qualification_report:{...r,actualTotalFeesMicros:"0"}},input,at),null);
  assert.equal(verifiedRelease({...row,reviewer_signature:""},input,at),null);
  await assert.rejects(publishReviewedRelease({query:()=>assert.fail("must not write")} as never,input,"invalid"),/signature/);
 }finally{
  if(prior===undefined)delete process.env.STRATA_V5_REVIEW_PUBLIC_KEY;else process.env.STRATA_V5_REVIEW_PUBLIC_KEY=prior;
 }
});
test("training rejects duplicate sources, overlap, missing fills and historical substitutes",()=>{
 const x=reviewFixture();
 assert.throws(()=>buildRelease({...x,trades:[]}),/INSUFFICIENT/);
 assert.throws(()=>buildRelease({...x,samples:[...x.samples,x.samples[0]!]}),/duplicate/);
 for(const patch of [{accountId:"elsewhere"},{rule:"other"},{closedWin:false},
   {observedAtMs:x.trades[0]!.closeMs-57000},{ticker:x.samples[0]!.ticker}])
   assert.throws(()=>buildRelease({...x,trades:[{...x.trades[0]!,...patch},...x.trades.slice(1)]}),/v5_release/);
});

test("reviewed trial needs calibration but no previous orders and can never pass full admission",async()=>{
 const {V5_TRIAL_HASH}=await import("./spec");
 const input:Review={...reviewFixture(),mode:"LIVE_TRIAL",trades:[]};
 const {manifest:m,calibration:c,report:r}=buildRelease(input);
 assert.equal(m.parameterHash,V5_TRIAL_HASH);
 assert.equal(r.admitted,false);
 assert.equal(r.reconciledCompletedMarkets,0);
 assert.throws(()=>buildRelease({...input,samples:input.samples.slice(1)}),/calibration/);
 assert.throws(()=>buildRelease({...input,trades:reviewFixture().trades}),/calibration/);
 assert.throws(()=>buildRelease({...input,mode:undefined}),/INSUFFICIENT/);
 const pair=generateKeyPairSync("ed25519"),prior=process.env.STRATA_V5_REVIEW_PUBLIC_KEY;
 try{
  process.env.STRATA_V5_REVIEW_PUBLIC_KEY=pair.publicKey.export({type:"spki",format:"der"}).toString("base64");
  const row:ReleaseRow={execution_account_id:m.accountId,owner_user_id:m.ownerId,release_sha:m.releaseSha,
    bot_parameter_hash:m.parameterHash,calibration_artifact:c,calibration_input_digest:c.inputDigest,
    qualification_report:r,qualification_digest:r.evidenceDigest,signed_manifest:m,
    reviewer_signature:sign(null,manifestBytes(m),pair.privateKey).toString("base64"),admitted:true,
    authorized_at:new Date(m.issuedMs),expires_at:new Date(m.expiresMs),model_evidence_observed_at:new Date(m.evidenceMs)};
  assert.ok(verifiedRelease(row,input,at,true)?.trial);
  assert.equal(verifiedRelease(row,input,at),null);
  assert.equal(verifiedRelease({...row,admitted:false},input,at,true),null);
  assert.equal(verifiedRelease(row,{...input,ownerId:"another"},at,true),null);
  assert.equal(verifiedRelease(row,input,m.expiresMs,true),null);
 }finally{
  if(prior===undefined)delete process.env.STRATA_V5_REVIEW_PUBLIC_KEY;else process.env.STRATA_V5_REVIEW_PUBLIC_KEY=prior;
 }
});

test("trial stops at either 100 settled entries or the last microdollar, independently",async()=>{
 const {trialRisk}=await import("./trialRisk");
 const read=(completed:number,losses:string,exposure:string)=>trialRisk({query:async()=>({
  rows:[{completed,losses,exposure,missing:0}]
 })},"account","owner");
 assert.equal((await read(99,"9000000","5999999")).remainingMicros,"1");
 assert.equal((await read(99,"9000000","6000000")).remainingMicros,"0");
 assert.equal((await read(100,"0","0")).remainingMicros,"0");
 await assert.rejects(read(1,"-100","0"));
 const fixed=(losses:string,exposure:string)=>trialRisk({query:async()=>({
   rows:[{completed:101,losses,exposure,missing:0}]
 })},"account","owner",true);
 assert.equal((await fixed("0","0")).remainingMicros,"15000000");
 assert.equal((await fixed("9000000","6000000")).remainingMicros,"0");
});
