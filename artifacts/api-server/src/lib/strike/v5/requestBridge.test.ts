import assert from "node:assert/strict";
import test from "node:test";
import { feeTermsDigest } from "../../warren-value/v3/fees";
import { planV5, type V5Input } from "./opportunity";
import { buildV5WireCandidate } from "./requestBridge";

const NOW=Date.parse("2026-12-23T12:14:01.200Z");
const MARKET="KXBTC15M-26DEC231215-15";
const hash="a".repeat(64);
function fixture(): V5Input {
  const base={version:"WV3_FEE_EVIDENCE" as const,market:MARKET,accountBinding:hash,
    verifiedAtMs:NOW-100,validUntilMs:NOW+4_000,scheduleDigest:hash,
    marketMetadataDigest:hash,precision:"DIRECT_0_0001" as const,
    makerRatePpm:0,takerRatePpm:70_000,settlementFeeMicrosPerHundredth:"0"};
  const score={markets:100,brier:.05,logLoss:.2,expectedCalibrationError:.01};
  return {market:MARKET,nowMs:NOW,closeMs:NOW+300_000,
    sourceObservedAtMs:NOW-100,bookObservedAtMs:NOW-100,tickMicros:10_000,
    quoteSequence:10,rawYesProbability:.7,modelUncertainty:.02,
    calibration:{version:"WARREN_V5_CALIBRATION_1",method:"PLATT_LOGISTIC",
      inputDigest:hash,trainedThroughMs:NOW-1_000_000,evaluatedThroughMs:NOW-100_000,
      sampleCounts:{train:300,validation:100,test:100},
      intercept:0,slope:1,validation:{raw:score,calibrated:score},
      holdout:{raw:score,calibrated:score},
      admittedForOpportunityScreening:true,refusal:null},
    fees:{...base,termsDigest:feeTermsDigest(base)},accountBinding:hash,
    yes:{bidMicros:400000,askMicros:420000,bidDepthContracts:5,askDepthContracts:5},
    no:{bidMicros:580000,askMicros:600000,bidDepthContracts:5,askDepthContracts:5},
    cashMicros:"50000000",reservedMicros:"0",stakeLimitMicros:"20000000",
    allocationRemainingMicros:"20000000",exchangeRemainingContracts:100,
    tradesInMarket:0,lastSubmittedAtMs:null,held:null,activeMaker:null,unresolvedOrder:false,
    kill:false,stop:false,taker:{
      verified:true,observedAtMs:NOW-50,fillProbabilityPpm:900000,
      adverseMicrosPerContract:1000,latencyMicrosPerContract:1000,nonFillCostMicrosPerOrder:0},
    maker:{
      verified:false,observedAtMs:NOW-50,fillProbabilityPpm:600000,
      adverseMicrosPerContract:1000,latencyMicrosPerContract:1000,nonFillCostMicrosPerOrder:0},
  };
}
test("V5 IOC opportunity maps to canonical Kalshi V2 request without live authority",()=>{
  const x=fixture(),plan=planV5(x);
  assert.equal(plan.action,"BUY_IOC");
  const candidate=buildV5WireCandidate(x,plan);
  assert.equal(candidate.executionAuthority,"NONE");
  assert.equal(candidate.request.action,"BUY");
  assert.equal(candidate.request.mode,"IOC");
  assert.equal(candidate.orderBody.time_in_force,"immediate_or_cancel");
  assert.equal(candidate.orderBody.post_only,false);
  assert.ok(candidate.expectedNetMicros!==null && candidate.expectedNetMicros>0);
  assert.match(candidate.implementationDigest,/^[a-f0-9]{64}$/);
  assert.deepEqual(buildV5WireCandidate(x,plan),candidate);
});
test("maker quote maps to expiring noncrossing post-only V2 request",()=>{
  const x=fixture();x.taker.verified=false;x.maker.verified=true;
  const plan=planV5(x);
  assert.equal(plan.action,"QUOTE_MAKER");
  const candidate=buildV5WireCandidate(x,plan);
  assert.equal(candidate.request.mode,"POST_ONLY_GTC");
  assert.equal(candidate.orderBody.post_only,true);
  assert.equal(candidate.orderBody.expiration_time,Math.floor((x.closeMs-10_000)/1000));
});
test("changed model, changed quote, disarmed risk or unresolved order refuses stale plan",()=>{
  const x=fixture(),plan=planV5(x);
  assert.equal(plan.action,"BUY_IOC");
  x.rawYesProbability=.51;
  assert.throws(()=>buildV5WireCandidate(x,plan),/decision_drift_before_wire/);
  x.rawYesProbability=.7;
  x.unresolvedOrder=true;
  assert.throws(()=>buildV5WireCandidate(x,plan),/decision_drift_before_wire/);
  x.unresolvedOrder=false;
  x.bookObservedAtMs-=10_000;
  assert.throws(()=>buildV5WireCandidate(x,plan),/decision_drift_before_wire/);
});
test("stop, unqualified calibration and empty economics never emit V5 order body",()=>{
  const x=fixture();x.kill=true;
  assert.throws(()=>buildV5WireCandidate(x,planV5(x)),/no_orderable_decision/);
  x.kill=false;x.calibration.admittedForOpportunityScreening=false;
  assert.throws(()=>buildV5WireCandidate(x,planV5(x)),/no_orderable_decision/);
});

import { cashReservation } from "../v4/cashReservation";
import { REBOUND } from "./confirmedRebound";

function reversal():V5Input {
  const x=fixture();
  const end=NOW-1200;
  const bar={endMs:end,closeAsk:60_000,lowAsk:15_000,lowTrade:14_000,volumeHundredths:4500};
  return {...x,closeMs:end+60_000,tickMicros:1000,
    yes:{bidMicros:54000,askMicros:62000,bidDepthContracts:10,askDepthContracts:80},
    no:{bidMicros:938000,askMicros:946000,bidDepthContracts:80,askDepthContracts:10},
    maker:{...x.maker,verified:true},
    reversal:{publishedMs:end+900,bars:{ticker:MARKET,closeMs:end+60_000,
      previous:{...bar,endMs:end-60000,closeAsk:80000},recovery:bar},
      book:{ticker:MARKET,requestedMs:end+1000,receivedMs:NOW-100,yesBidMicros:54000,
        yesAskMicros:62000,yesAskDepthHundredths:8050}}};
}
test("reversal allows a single YES IOC inside the one-second window and all-in ceiling",()=>{
  assert.equal(REBOUND.entryDelayMs,1000);
  const x=reversal();
  const candidate=buildV5WireCandidate(x,planV5(x));
  assert.equal(candidate.request.mode,"IOC");
  assert.equal(candidate.request.side,"YES");
  assert.equal(candidate.request.priceMicros,62000);
  assert.equal(candidate.request.quantityHundredths,5000);
  const budget=cashReservation(x.fees,"IOC",62000,300).allInMicros;
  for(const field of ["allocationRemainingMicros","stakeLimitMicros","cashMicros"] as const){
    const reduced=planV5({...x,[field]:budget});
    assert.ok(reduced.action==="BUY_IOC");
    assert.equal(reduced.quantityContracts,3);
  }
  assert.equal(planV5({...x,nowMs:NOW+800}).action,"ABSTAIN");
  for(const patch of [{kill:true},{tradesInMarket:1},{rawYesProbability:.31},
    {taker:{...x.taker,verified:false}},{modelUncertainty:.3},
    {yes:{...x.yes,askDepthContracts:81}},{stakeLimitMicros:"1"}])
    assert.equal(planV5({...x,...patch}).action,"ABSTAIN");
});
test("reversal rejects late publication, book substitutions, lookahead and stale evidence",()=>{
  const x=reversal(),r=x.reversal!,b=r.book;
  for(const patch of [{publishedMs:NOW-200},{publishedMs:NOW-1201},
    {book:{...b,ticker:MARKET+"A"}},{book:{...b,requestedMs:NOW-201}},
    {book:{...b,yesAskMicros:66000}},{bars:{...r.bars,closeMs:x.closeMs+900000}},
    {bars:{...r.bars,recovery:{...r.bars.recovery,endMs:x.closeMs}}}])
    assert.equal(planV5({...x,reversal:{...r,...patch}}).action,"ABSTAIN");
});
